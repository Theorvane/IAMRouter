import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createEncryptedProviderSecretResolver } from '../src/gateway/encrypted-provider-secret-resolver.ts';
import { runGatewayService } from '../src/gateway/gateway-service.ts';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
} from '../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import {
  invokeOpenRouterChatTransport,
  OpenRouterChatFailure,
} from '../src/providers/openrouter-chat.ts';
import { createHealthCollector } from '../src/routing/automatic-health.ts';
import { createRoutingTraceStore } from '../src/routing/routing-trace.ts';
import { createRoutingTargetStateStore } from '../src/routing/target-state.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './helpers/migration-test-database.ts';

async function setupEncryptedOwnedFixture(options: {
  readonly enableEncryptedStorage: boolean;
  readonly applyEnvelopeTable?: boolean;
  readonly tamperEnvelope?: boolean;
  readonly badWrappingKeyFile?: boolean;
  readonly secretValue?: string;
}) {
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-enc-infer-'));
  const db = await openMigrationTestDatabase();
  const client = {
    transaction: db.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => tx.query(sql, params)),
  };
  let now = 10_000;
  let reqCounter = 0;
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);
  if (options.applyEnvelopeTable !== false) {
    const sql = await readFile(
      new URL('../contracts/sql/encrypted-provider-storage.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sql);
  }
  const wrappingKeyHex = randomBytes(32).toString('hex');
  const keyFile = join(dir, 'wrapping-keys.json');
  await writeFile(
    keyFile,
    JSON.stringify({ version: 1, activeKeyId: 'wk-prod-1', keys: { 'wk-prod-1': wrappingKeyHex } }),
    { encoding: 'utf8', mode: 0o600 },
  );
  await chmod(keyFile, 0o600);

  const secretValue = options.secretValue ?? 'sk-test-super-secret-provider-key-99999';
  if (options.applyEnvelopeTable !== false) {
    const store = createEncryptedProviderStore(client, async (keyId) =>
      keyId === 'wk-prod-1' ? Buffer.from(wrappingKeyHex, 'hex') : undefined,
    );
    await store.put('db:openai-main', 'wk-prod-1', secretValue);
    await store.put('db:anthropic-backup', 'wk-prod-1', 'sk-ant-backup-key-88888');
    if (options.tamperEnvelope) {
      await client.query(
        "UPDATE provider_credential_envelopes SET envelope = jsonb_set(envelope, '{payload,tag}', to_jsonb(repeat('0', 32))) WHERE credential_ref = 'db:openai-main'",
        [],
      );
    }
  }

  await db.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
    INSERT INTO iam_policies VALUES ('invoke','v1','[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]');
    INSERT INTO iam_principal_policies VALUES ('person','invoke');
    INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);

  const providers = [
    {
      id: 'openai',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'db:openai-main',
    },
    {
      id: 'anthropic',
      kind: 'anthropic' as const,
      origin: 'https://api.anthropic.com',
      credentialRef: 'db:anthropic-backup',
    },
  ];
  const candidates = [
    {
      id: 'stage1-openai',
      transportProviderId: 'openai',
      providerId: 'openai',
      upstreamModelId: 'gpt-4o-mini',
      providerSlug: null,
      priority: 1,
    },
    {
      id: 'stage2-anthropic',
      transportProviderId: 'anthropic',
      providerId: 'anthropic',
      upstreamModelId: 'claude-3-5-haiku',
      providerSlug: null,
      priority: 2,
    },
  ];
  const configuration = {
    schemaVersion: 1,
    providers,
    routes: [
      {
        id: 'auto-chat',
        alias: 'auto',
        strategy: 'priority',
        policy: { maxAttempts: 2, totalTimeoutMs: 15_000 },
        candidates,
      },
    ],
  };
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
     VALUES(1,$1::jsonb,'registry-v1',10000,'administrator','[]')`,
    [JSON.stringify(configuration)],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );

  const healthPolicy = {
    version: 'health-v1',
    mode: 'passive' as const,
    windowMs: 10_000,
    freshnessMs: 8_000,
    minimumSamples: 1,
    maxSamples: 10,
    maxFailurePermille: 0,
    pollIntervalMs: 1_000,
    timeoutMs: 1_000,
    backoffBaseMs: 1_000,
    backoffMaxMs: 4_000,
  };
  const healthDestinations = candidates.map((c) =>
    ownedHealthDestination(
      'auto',
      c,
      providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
    ),
  );
  const health = createHealthCollector({
    policy: healthPolicy,
    destinations: healthDestinations,
    now: () => now,
  });
  for (const dest of healthDestinations) {
    health.ingest(dest.id, { id: 'ok', observedAt: now, outcome: 'success' });
  }
  const approval = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 9_000,
    validUntil: 100_000,
    registry: {
      version: 'registry-v1',
      providers,
      mappings: candidates.map((c) => ({
        alias: 'auto',
        transportProviderId: c.transportProviderId,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
        providerSlug: c.providerSlug,
        verified: true,
      })),
    },
    healthPolicy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 20_000,
    providerTimeoutMs: 5_000,
    entries: candidates.map((c) => ({
      candidateId: c.id,
      alias: 'auto',
      transportProviderId: c.transportProviderId,
      providerId: c.providerId,
      upstreamModelId: c.upstreamModelId,
      providerSlug: c.providerSlug,
      origin: providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
      registryVersion: 'registry-v1',
      capability: 'nonstream-text-v1',
      maxInputBytes: 65_536,
      maxMessages: 32,
      defaultOutputTokens: 128,
      maxOutputTokens: 1024,
      liability: '1.00',
      currency: 'USD',
      attestationId: `attest-${c.id}`,
      validUntil: 100_000,
    })),
  };

  const issued = await createProxyTokenService({
    store: createPostgresProxyCredentialStore(client),
    now: () => now,
  }).issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue-1',
    expiresAt: now + 60_000,
  });

  const targetStateStore = createRoutingTargetStateStore({ failureThreshold: 2 });
  const traceStore = createRoutingTraceStore();
  const seenAuthHeaders: string[] = [];

  let fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seenAuthHeaders.push(headers.get('authorization') ?? headers.get('x-api-key') ?? '');
    if (url.includes('anthropic.com')) {
      return Response.json({
        id: 'msg-backup',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-5-haiku',
        content: [{ type: 'text', text: 'hello from anthropic fallback' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 4, output_tokens: 5 },
      });
    }
    return Response.json({
      id: 'chatcmpl-1',
      object: 'chat.completion',
      created: 1,
      model: 'gpt-4o-mini',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'hello from openai' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
    });
  };

  const handler = createPostgresOwnedChatHandler({
    connection: client,
    now: () => (now += 10),
    newRequestId: () => `enc-req-${++reqCounter}`,
    loadRuntimeApproval: async () => approval,
    readHealth: (destination) => health.evidence(destination.id),
    bindingKey: { id: 'bind-1', key: Buffer.alloc(32, 9) },
    resolveSecret: async () => undefined,
    resolveEvidence: async () => undefined,
    targetStateStore,
    traceStore,
    ...(options.enableEncryptedStorage
      ? {
          encryptedProviderStorage: {
            enabled: true,
            wrappingKeyFile: options.badWrappingKeyFile ? join(dir, 'missing.json') : keyFile,
          },
        }
      : {}),
    fetcher: (url, init) => fetchImpl(url, init),
  });

  return {
    db,
    client,
    handler,
    issued,
    secretValue,
    seenAuthHeaders,
    targetStateStore,
    traceStore,
    setFetch(next: typeof fetch) {
      fetchImpl = next;
    },
    async close() {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test('opt-in encrypted PostgreSQL provider key lookup decrypts JIT for inference, fails over on 429, and leaks zero secrets', async () => {
  const f = await setupEncryptedOwnedFixture({ enableEncryptedStorage: true });
  try {
    // 1. Direct success with decrypted key from provider_credential_envelopes
    const res1 = await f.handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${f.issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'ping' }] }),
      }),
    );
    assert.equal(res1.status, 200);
    const body1 = await res1.text();
    assert.equal(body1.includes(f.secretValue), false);
    assert.equal(f.seenAuthHeaders[0], `Bearer ${f.secretValue}`);

    // 2. Primary returns 429 -> automatically fails over to stage 2 Anthropic using its encrypted DB key!
    f.setFetch(async (url, init) => {
      const headers = new Headers(init?.headers);
      f.seenAuthHeaders.push(headers.get('authorization') ?? headers.get('x-api-key') ?? '');
      if (String(url).includes('openai.com')) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '20' } });
      }
      return Response.json({
        id: 'msg-backup',
        type: 'message',
        role: 'assistant',
        model: 'claude-3-5-haiku',
        content: [{ type: 'text', text: 'fallback success' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 4, output_tokens: 5 },
      });
    });
    const res2 = await f.handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${f.issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'ping 2' }] }),
      }),
    );
    assert.equal(res2.status, 200);
    const body2 = await res2.text();
    assert.match(body2, /fallback success/);
    assert.equal(body2.includes('sk-ant-backup-key-88888'), false);
    assert.equal(f.seenAuthHeaders.at(-1), 'sk-ant-backup-key-88888');

    // Verify zero secret leakage across traces, audit events, and usage records
    const tracesJson = JSON.stringify(f.traceStore.list());
    const auditJson = JSON.stringify((await f.db.query('SELECT * FROM gateway_audit_events')).rows);
    const usageJson = JSON.stringify((await f.db.query('SELECT * FROM usage_records')).rows);
    for (const secret of [f.secretValue, 'sk-ant-backup-key-88888']) {
      assert.equal(tracesJson.includes(secret), false);
      assert.equal(auditJson.includes(secret), false);
      assert.equal(usageJson.includes(secret), false);
    }
    const trace2 = f.traceStore.get('enc-req-2');
    assert.ok(trace2);
    assert.equal(trace2.attempts.length, 2);
    assert.equal(trace2.attempts[0]?.httpStatus, 429);
    assert.equal(trace2.attempts[1]?.status, 'succeeded');
  } finally {
    await f.close();
  }
});

test('encrypted provider key resolver fails closed when disabled, missing custody key, or tampered envelope and clears key buffers', async () => {
  // Disabled opt-in -> fails closed (503), never touches DB
  const disabled = await setupEncryptedOwnedFixture({ enableEncryptedStorage: false });
  try {
    const res = await disabled.handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${disabled.issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    assert.equal(res.status, 503);
    assert.equal(disabled.seenAuthHeaders.length, 0);
  } finally {
    await disabled.close();
  }

  // Missing wrapping key file -> fails closed
  const missingKey = await setupEncryptedOwnedFixture({
    enableEncryptedStorage: true,
    badWrappingKeyFile: true,
  });
  try {
    const res = await missingKey.handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${missingKey.issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    assert.equal(res.status, 503);
    assert.equal(missingKey.seenAuthHeaders.length, 0);
  } finally {
    await missingKey.close();
  }

  // Tampered envelope -> fails closed and never falls back to plaintext
  const tampered = await setupEncryptedOwnedFixture({
    enableEncryptedStorage: true,
    tamperEnvelope: true,
  });
  try {
    const res = await tampered.handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tampered.issued.token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    assert.equal(res.status, 503);
    assert.equal(tampered.seenAuthHeaders.length, 0);
  } finally {
    await tampered.close();
  }

  // Direct buffer zeroization check on custom wrapping key resolver
  const db = await openMigrationTestDatabase();
  try {
    const sql = await readFile(
      new URL('../contracts/sql/encrypted-provider-storage.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sql);
    const client = {
      query: (q: string, p: readonly unknown[]) => db.transaction((tx) => tx.query(q, p)),
    };
    const keyBytes = randomBytes(32);
    const store = createEncryptedProviderStore(client, async () => Buffer.from(keyBytes));
    await store.put('ref-zero', 'wk-1', 'sk-zero-check');

    const observedBuffers: Buffer[] = [];
    const resolver = createEncryptedProviderSecretResolver(client, {
      enabled: true,
      resolveWrappingKey: async () => {
        const copy = Buffer.from(keyBytes);
        observedBuffers.push(copy);
        return copy;
      },
      clearReturnedWrappingKey: true,
    });
    const decrypted = await resolver('ref-zero');
    assert.equal(decrypted, 'sk-zero-check');
    assert.equal(observedBuffers.length, 1);
    assert.equal(
      observedBuffers[0]?.every((byte) => byte === 0),
      true,
      'returned wrapping key buffer must be zeroed in finally',
    );
  } finally {
    await db.close();
  }
});

test('review regressions (P1 #2b, P2 #4, P2 #7): half-open failover without 503 usage_unavailable, pre-response network error failover, disabled provider account enforcement, and env conflict fail-closed', async () => {
  // P2 #7a: management_provider_accounts.enabled = false refuses decryption even when envelope exists
  const db = await openMigrationTestDatabase();
  try {
    const encSql = await readFile(
      new URL('../contracts/sql/encrypted-provider-storage.sql', import.meta.url),
      'utf8',
    );
    const acctSql = await readFile(
      new URL('../contracts/sql/management-provider-accounts.sql', import.meta.url),
      'utf8',
    );
    await db.exec(encSql);
    await db.exec(acctSql);
    const client = {
      query: (q: string, p: readonly unknown[]) => db.transaction((tx) => tx.query(q, p)),
    };
    const keyBytes = randomBytes(32);
    const store = createEncryptedProviderStore(client, async () => Buffer.from(keyBytes));
    await store.put('db:disabled-openai', 'wk-1', 'sk-disabled-secret');
    await store.put('db:enabled-openai', 'wk-1', 'sk-enabled-secret');
    await client.query(
      `INSERT INTO management_provider_accounts
       (account_id, provider_kind, label, origin, enabled, credential_ref, credential_configured, credential_key_version, credential_updated_at_ms, updated_at_ms)
       VALUES
       ('acct-disabled','openai','Disabled','https://api.openai.com',false,'db:disabled-openai',true,'wk-1',1000,1000),
       ('acct-enabled','openai','Enabled','https://api.openai.com',true,'db:enabled-openai',true,'wk-1',1000,1000)`,
      [],
    );

    let wrappingKeyCalled = 0;
    let fallbackCalled = 0;
    const resolver = createEncryptedProviderSecretResolver(client, {
      enabled: true,
      resolveWrappingKey: async () => {
        wrappingKeyCalled += 1;
        return Buffer.from(keyBytes);
      },
      fallbackResolver: async () => {
        fallbackCalled += 1;
        return 'sk-should-not-fallback';
      },
    });

    assert.equal(await resolver('db:disabled-openai'), undefined);
    assert.equal(wrappingKeyCalled, 0, 'disabled account must never touch wrapping key');
    assert.equal(fallbackCalled, 0, 'disabled account must never fall back to env resolver');
    assert.equal(await resolver('db:enabled-openai'), 'sk-enabled-secret');
    assert.equal(wrappingKeyCalled, 1);
  } finally {
    await db.close();
  }

  // P2 #7b: IAMROUTER_ENCRYPTED_PROVIDER_STORAGE=false fails closed when bootstrap ports set enabled: true
  const reports: string[] = [];
  const exitCodes: number[] = [];
  let openConnectionCalled = false;
  await runGatewayService({
    env: {
      IAMROUTER_ROUTING_MODE: 'owned',
      IAMROUTER_ENCRYPTED_PROVIDER_STORAGE: 'false',
      IAMROUTER_HOST: '127.0.0.1',
      IAMROUTER_PORT: '0',
      IAMROUTER_BOOTSTRAP_MODULE: '/tmp/unused.mjs',
    },
    signals: new EventEmitter(),
    loadModule: async () => ({
      createOwnedGatewayPorts: async () => ({
        openConnection: async () => {
          openConnectionCalled = true;
          throw new Error('should not open connection when env conflicts with bootstrap');
        },
        loadRuntimeApproval: async () => ({}),
        readHealth: async () => ({}),
        resolveSecret: async () => undefined,
        resolveEvidence: async () => undefined,
        bindingKey: { id: 'bind-1', key: new Uint8Array(32) },
        encryptedProviderStorage: { enabled: true, wrappingKeyFile: '/tmp/wk.json' },
      }),
    }),
    report: (msg) => reports.push(msg),
    exit: (code) => exitCodes.push(code),
  });
  assert.deepEqual(exitCodes, [1]);
  assert.equal(openConnectionCalled, false);
  assert.ok(reports.length > 0);

  // Retired transport must stop before the former pre-response network failure can occur.
  let orNetErr: unknown;
  try {
    await invokeOpenRouterChatTransport(
      {
        credentialRef: 'or-key',
        resolveSecret: async () => assert.fail('retired credential lookup'),
        fetcher: async () => assert.fail('retired provider fetch'),
      },
      { upstreamModelId: 'openai/gpt-4o', authorizedProviderSlugs: ['openai'] },
      { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      false,
    );
  } catch (err) {
    orNetErr = err;
  }
  assert.ok(orNetErr instanceof OpenRouterChatFailure);
  assert.equal(orNetErr.networkError, false);
  assert.equal(orNetErr.category, 'configuration');
  assert.equal(orNetErr.possiblyBilled, false);

  // P1 #2b & P2 #4 against real createPostgresOwnedChatHandler (PGlite):
  // 1) Pre-response network error on stage 1 fails over cleanly to stage 2
  // 2) Concurrent half-open acquireProbe rejection on stage 1 skips cleanly to stage 2 without 503 usage_unavailable
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-p1p2-gw-'));
  const gwDb = await openMigrationTestDatabase();
  const gwClient = {
    transaction: gwDb.transaction,
    query: (sql: string, params: readonly unknown[]) =>
      gwDb.transaction((tx) => tx.query(sql, params)),
  };
  let now = 20_000;
  let reqSeq = 0;
  try {
    await applyPostgresMigrations(gwClient, await loadPostgresMigrationSources(), () => now);
    await gwDb.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
      INSERT INTO iam_policies VALUES ('invoke','v1','[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]');
      INSERT INTO iam_principal_policies VALUES ('person','invoke');
      INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
    const providers = [
      {
        id: 'openai',
        kind: 'openai' as const,
        origin: 'https://api.openai.com',
        credentialRef: 'k-oa',
      },
      {
        id: 'anthropic',
        kind: 'anthropic' as const,
        origin: 'https://api.anthropic.com',
        credentialRef: 'k-an',
      },
    ];
    const candidates = [
      {
        id: 'stage1-oa',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: 'gpt-4o-mini',
        providerSlug: null,
        priority: 1,
      },
      {
        id: 'stage2-an',
        transportProviderId: 'anthropic',
        providerId: 'anthropic',
        upstreamModelId: 'claude-3-5-haiku',
        providerSlug: null,
        priority: 2,
      },
    ];
    await gwClient.query(
      `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
       VALUES(1,$1::jsonb,'reg-v1',20000,'admin','[]')`,
      [
        JSON.stringify({
          schemaVersion: 1,
          providers,
          routes: [
            {
              id: 'auto-route',
              alias: 'auto',
              strategy: 'priority',
              policy: { maxAttempts: 2, totalTimeoutMs: 15_000 },
              candidates,
            },
          ],
        }),
      ],
    );
    await gwDb.exec(
      'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
    );
    const healthPolicy = {
      version: 'health-v1',
      mode: 'passive' as const,
      windowMs: 10_000,
      freshnessMs: 8_000,
      minimumSamples: 1,
      maxSamples: 10,
      maxFailurePermille: 0,
      pollIntervalMs: 1_000,
      timeoutMs: 1_000,
      backoffBaseMs: 1_000,
      backoffMaxMs: 4_000,
    };
    const healthDests = candidates.map((c) =>
      ownedHealthDestination(
        'auto',
        c,
        providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
      ),
    );
    const health = createHealthCollector({
      policy: healthPolicy,
      destinations: healthDests,
      now: () => now,
    });
    for (const d of healthDests)
      health.ingest(d.id, { id: 'ok', observedAt: now, outcome: 'success' });
    const approval = {
      schemaVersion: 1,
      version: 'rt-v1',
      approvedAt: 19_000,
      validUntil: 200_000,
      registry: {
        version: 'reg-v1',
        providers,
        mappings: candidates.map((c) => ({
          alias: 'auto',
          transportProviderId: c.transportProviderId,
          providerId: c.providerId,
          upstreamModelId: c.upstreamModelId,
          providerSlug: c.providerSlug,
          verified: true,
        })),
      },
      healthPolicy,
      limitPolicyVersion: 'limit-v1',
      executionLeaseMs: 20_000,
      providerTimeoutMs: 5_000,
      entries: candidates.map((c) => ({
        candidateId: c.id,
        alias: 'auto',
        transportProviderId: c.transportProviderId,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
        providerSlug: c.providerSlug,
        origin: providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
        registryVersion: 'reg-v1',
        capability: 'nonstream-text-v1',
        maxInputBytes: 65_536,
        maxMessages: 32,
        defaultOutputTokens: 128,
        maxOutputTokens: 1024,
        liability: '1.00',
        currency: 'USD',
        attestationId: `att-${c.id}`,
        validUntil: 200_000,
      })),
    };
    const issued = await createProxyTokenService({
      store: createPostgresProxyCredentialStore(gwClient),
      now: () => now,
    }).issue({
      principalId: 'person',
      actorId: 'administrator',
      requestId: 'issue-reg-1',
      expiresAt: now + 170_000,
    });

    const targetStateStore = createRoutingTargetStateStore({
      failureThreshold: 1,
      backoffScheduleMs: [5_000, 30_000],
    });
    const traceStore = createRoutingTraceStore();
    let mode: 'network-fail' | 'half-open-contention' = 'network-fail';
    const stageCalls: string[] = [];
    let releaseSlowProbe!: () => void;
    let markSlowProbeStarted!: () => void;
    const waitSlowProbeStarted = new Promise<void>((r) => {
      markSlowProbeStarted = r;
    });
    const slowProbeGate = new Promise<void>((r) => {
      releaseSlowProbe = r;
    });

    const handler = createPostgresOwnedChatHandler({
      connection: gwClient,
      loadRuntimeApproval: async () => approval,
      readHealth: (destination) => health.evidence(destination.id),
      bindingKey: { id: 'bind-1', key: Buffer.alloc(32, 9) },
      resolveSecret: async (ref) => (ref === 'k-oa' ? 'sk-oa' : 'sk-an'),
      resolveEvidence: async () => undefined,
      targetStateStore,
      traceStore,
      now: () => now,
      newRequestId: () => `gw-reg-${++reqSeq}`,
      fetcher: async (url) => {
        const u = String(url);
        if (u.includes('api.openai.com')) {
          stageCalls.push('openai');
          if (mode === 'network-fail') {
            throw new TypeError('fetch failed');
          }
          markSlowProbeStarted();
          await slowProbeGate;
          return new Response(
            JSON.stringify({
              id: 'chatcmpl-oa',
              object: 'chat.completion',
              created: 20,
              model: 'gpt-4o-mini',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: 'oa-probe' },
                  finish_reason: 'stop',
                },
              ],
              usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        stageCalls.push('anthropic');
        return new Response(
          JSON.stringify({
            id: 'msg-an',
            type: 'message',
            role: 'assistant',
            model: 'claude-3-5-haiku',
            content: [{ type: 'text', text: 'stage2-an-ok' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 4, output_tokens: 3 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    // (1) P2 #4: Pre-response fetch TypeError fails over cleanly to stage 2 (anthropic)
    const netRes = await handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    assert.equal(netRes.status, 200);
    assert.deepEqual(stageCalls, ['openai', 'anthropic']);
    const netTrace = traceStore.get('gw-reg-1');
    assert.equal(netTrace?.attempts[0]?.errorClass, 'network');
    assert.equal(netTrace?.attempts[0]?.disposition, 'failover');
    assert.equal(netTrace?.attempts[1]?.status, 'succeeded');

    // (2) P1 #2b: Advance clock so stage1-oa enters half-open, run concurrent probe 1 + req 2
    mode = 'half-open-contention';
    now += 6_000;
    for (const d of healthDests)
      health.ingest(d.id, { id: 'ok2', observedAt: now, outcome: 'success' });
    assert.equal(targetStateStore.getState('stage1-oa', now)?.circuit, 'half-open');
    stageCalls.length = 0;

    const p1 = handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'probe1' }] }),
      }),
    );
    await waitSlowProbeStarted;

    const p2Res = await handler(
      new Request('http://127.0.0.1/v1/chat/completions', {
        method: 'POST',
        headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'req2' }] }),
      }),
    );
    assert.equal(
      p2Res.status,
      200,
      'concurrent request losing acquireProbe must fail over to stage 2, not return 503',
    );
    const handoffFailures = await gwClient.query(
      "SELECT COUNT(*)::int AS cnt FROM gateway_audit_events WHERE kind = 'usage-handoff-failed'",
      [],
    );
    assert.equal((handoffFailures.rows[0] as { cnt: number }).cnt, 0);
    assert.equal(targetStateStore.getState('stage1-oa', now)?.probeInFlight, true);
    assert.equal(targetStateStore.getState('stage1-oa', now)?.circuit, 'half-open');

    releaseSlowProbe();
    const p1Res = await p1;
    assert.equal(p1Res.status, 200);
    assert.equal(targetStateStore.getState('stage1-oa', now)?.circuit, 'closed');
  } finally {
    await gwDb.close();
    await rm(dir, { recursive: true, force: true });
  }
});
