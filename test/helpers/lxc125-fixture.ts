import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwnedGatewayPorts } from '../../src/gateway/lxc125-gateway-deployment.ts';
import { migrationBundleDigest } from '../../src/gateway/offline-private-launch.ts';
import { ownedHealthDestination } from '../../src/gateway/owned-runtime-approval.ts';
import { createPostgresProxyCredentialStore } from '../../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../../src/gateway/proxy-tokens.ts';
import { createPostgresIdentitySnapshotStore } from '../../src/identity/postgres-snapshots.ts';
import { createEncryptedProviderStore } from '../../src/storage/encrypted-provider-storage.ts';
import type { PostgresConnection } from '../../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../../src/storage/postgres-migrations.ts';
import { openLxc125TestDatabase } from './lxc125-test-database.ts';

/** Holds every port until all are chosen; a released port can be handed out again at once. */
async function unusedPorts(count: number) {
  const servers = Array.from({ length: count }, () => createServer());
  try {
    const ports: number[] = [];
    for (const server of servers) {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Test listener missing');
      ports.push(address.port);
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  }
}

export async function lxc125Fixture() {
  const db = await openLxc125TestDatabase();
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-1202-'));
  const wrappingKeyFile = join(dir, 'wrapping.json');
  const wrapping = '31'.repeat(32);
  await writeFile(
    wrappingKeyFile,
    JSON.stringify({ version: 1, activeKeyId: 'wk1', keys: { wk1: wrapping } }),
    { mode: 0o600 },
  );
  const admin: PostgresConnection = {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
    close: async () => {},
  };
  const sources = await loadPostgresMigrationSources();
  await applyPostgresMigrations(admin, sources, () => 1000);
  for (const file of [
    'encrypted-provider-storage',
    'management-provider-accounts',
    'management-jev-config',
    'live-gateway-authorities',
  ])
    await db.exec(
      await readFile(new URL(`../../contracts/sql/${file}.sql`, import.meta.url), 'utf8'),
    );
  await db.exec(`INSERT INTO iam_principals VALUES ('person','human',true);
    INSERT INTO iam_policies VALUES ('invoke','v1','[{"effect":"Allow","actions":["llm:*"],"resources":["*"]}]');
    INSERT INTO iam_principal_policies VALUES ('person','invoke');
    INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
  const provider = {
    id: 'openai',
    kind: 'openai',
    origin: 'https://api.openai.com',
    credentialRef: 'provider:openai',
  };
  const candidate = {
    id: 'source-slot',
    transportProviderId: 'openai',
    providerId: 'openai',
    upstreamModelId: 'gpt-fixture',
    providerSlug: null,
    priority: 0,
  };
  const healthPolicy = {
    version: 'health-v1',
    mode: 'status' as const,
    windowMs: 10000,
    freshnessMs: 8000,
    minimumSamples: 1,
    maxSamples: 10,
    maxFailurePermille: 0,
    pollIntervalMs: 1000,
    timeoutMs: 1000,
    backoffBaseMs: 1000,
    backoffMaxMs: 4000,
  };
  const destination = ownedHealthDestination('source', candidate, provider.origin);
  const approval = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 100000,
    registry: {
      version: 'registry-v1',
      providers: [provider],
      mappings: [
        {
          alias: 'source',
          transportProviderId: 'openai',
          providerId: 'openai',
          upstreamModelId: candidate.upstreamModelId,
          providerSlug: null,
          verified: true,
        },
      ],
    },
    healthPolicy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 20000,
    providerTimeoutMs: 5000,
    entries: [
      {
        candidateId: candidate.id,
        alias: 'source',
        transportProviderId: 'openai',
        providerId: 'openai',
        upstreamModelId: candidate.upstreamModelId,
        providerSlug: null,
        origin: provider.origin,
        registryVersion: 'registry-v1',
        capability: 'nonstream-text-v1',
        maxInputBytes: 65536,
        maxMessages: 32,
        defaultOutputTokens: 128,
        maxOutputTokens: 1024,
        liability: '1.00',
        currency: 'USD',
        attestationId: 'fixture',
        validUntil: 100000,
      },
    ],
  };
  const identity = await createPostgresIdentitySnapshotStore(admin).loadSnapshot('person');
  await db.query('INSERT INTO live_gateway_runtime_approvals VALUES ($1,$2,$3,$4)', [
    'person',
    'approved',
    identity,
    approval,
  ]);
  await db.query('INSERT INTO live_gateway_health_status VALUES ($1,$2,$3,$4,$5)', [
    destination.id,
    destination,
    healthPolicy.version,
    1000,
    'operational',
  ]);
  await db.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions) VALUES(1,$1,'registry-v1',1000,'administrator','[]')`,
    [
      {
        schemaVersion: 1,
        providers: [provider],
        routes: [
          {
            id: 'named',
            alias: 'named',
            sourceAlias: 'source',
            strategy: 'administrator-priority',
            candidates: [{ ...candidate, id: 'named-slot' }],
          },
        ],
      },
    ],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );
  const encrypted = createEncryptedProviderStore(admin, async () => Buffer.from(wrapping, 'hex'));
  await encrypted.put('binding:lxc125-v1', 'wk1', '42'.repeat(32));
  await encrypted.put('provider:openai', 'wk1', 'synthetic-provider-token');
  const issued = await createProxyTokenService({
    store: createPostgresProxyCredentialStore(admin),
    now: () => 1000,
  }).issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue',
    expiresAt: 60000,
  });
  // Install exactly the reviewed grant script, then run all runtime I/O as this role.
  await db.exec(
    await readFile(
      new URL('../../contracts/sql/lxc125-inference-grants.sql', import.meta.url),
      'utf8',
    ),
  );
  await db.enableNativeLogin();
  await db.exec(
    await readFile(
      new URL('../../contracts/sql/lxc125-authority-writers.sql', import.meta.url),
      'utf8',
    ),
  );
  // Only this disposable database: production PUBLIC changes need Infra review.
  await db.exec(
    `DO $test$ BEGIN EXECUTE format('REVOKE TEMP ON DATABASE %I FROM PUBLIC', current_database()); END $test$`,
  );
  let closes = 0;
  const restricted: PostgresConnection = {
    query: (sql, params) => restricted.transaction((tx) => tx.query(sql, params)),
    transaction: (callback) =>
      db.restrictedConnection()?.transaction(callback) ??
      db.transaction(async (tx) => {
        await tx.exec('SET LOCAL ROLE iamrouter_lxc125_inference');
        await tx.exec('SET LOCAL search_path=public');
        return callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        });
      }),
    close: async () => {
      closes++;
      await db.restrictedConnection()?.close();
    },
  };
  const [port = 0, freeLlmApiPort = 0, managementPort = 0] = await unusedPorts(3);
  const config = {
    listener: {
      host: '127.0.0.1' as const,
      port,
      freeLlmApiPort,
      managementPort,
    },
    databaseBindings: {
      wrappingKeyFile,
      bindingKey: { id: 'lxc125-v1', credentialRef: 'binding:lxc125-v1' },
      providerCredentialRefs: ['provider:openai'],
    },
    installedMigrationDigest: migrationBundleDigest(sources),
    principalIds: ['person'],
    approvalTtlMs: 100000,
    settlementTtlMs: 100000,
    settlementAuthorities: ['billing:approved'],
    healthPolicy,
    destinations: [destination],
  };
  let now = 1000;
  let calls = 0;
  const fetcher: typeof fetch = async (_url, init) => {
    calls++;
    if (new Headers(init?.headers).get('authorization') !== 'Bearer synthetic-provider-token')
      throw new Error('Unexpected fixture credential');
    const body = JSON.parse(String(init?.body));
    const toolCalls = [
      { id: 'call_fixture', type: 'function', function: { name: 'lookup', arguments: '{}' } },
    ];
    const tool = Boolean(body.tools);
    if (!body.stream)
      return Response.json({
        id: 'fixture',
        object: 'chat.completion',
        created: 1,
        model: candidate.upstreamModelId,
        choices: [
          {
            index: 0,
            message: tool
              ? { role: 'assistant', content: null, tool_calls: toolCalls }
              : { role: 'assistant', content: 'fixture answer' },
            finish_reason: tool ? 'tool_calls' : 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
      });
    const chunk = (choices: unknown[], usage?: unknown) => ({
      id: 'fixture',
      object: 'chat.completion.chunk',
      created: 1,
      model: candidate.upstreamModelId,
      choices,
      ...(usage ? { usage } : {}),
    });
    const chunks = [
      chunk([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]),
      chunk([{ index: 0, delta: { content: 'fixture answer' }, finish_reason: null }]),
      chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]),
      chunk([], { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }),
    ];
    return new Response(
      `${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  const factory = (overrides: Record<string, unknown> = {}) =>
    createDatabaseOwnedGatewayPorts({
      config: { ...config, ...overrides },
      openConnection: () => restricted,
      now: () => now,
      fetcher,
    });
  const setCapability = async (capability: string) => {
    const updated = structuredClone(approval);
    updated.version = `runtime-${capability}`;
    const entry = updated.entries[0];
    if (!entry) throw new Error('Missing fixture entry');
    entry.capability = capability;
    await db.query('UPDATE live_gateway_runtime_approvals SET approval=$1', [updated]);
  };
  return {
    db,
    admin,
    restricted,
    config,
    approval,
    factory,
    setCapability,
    issued,
    now: () => now,
    setNow: (value: number) => {
      now = value;
    },
    calls: () => calls,
    closes: () => closes,
    close: async () => {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
