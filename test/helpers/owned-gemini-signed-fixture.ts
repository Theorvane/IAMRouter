// Derived from the existing owned gateway fixture; isolated to avoid PR1036 overlap.
import assert from 'node:assert/strict';

import { createNodeRequestServer } from '../../src/gateway/node-request-server.ts';
import {
  createPostgresOwnedChatHandler,
  ownedHealthDestination,
} from '../../src/gateway/postgres-owned-chat-handler.ts';
import { createPostgresProxyCredentialStore } from '../../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../../src/gateway/proxy-tokens.ts';
import { createHealthCollector } from '../../src/routing/automatic-health.ts';
import { loadPostgresMigrationSources } from '../../src/storage/postgres-migration-sources.ts';
import type { MigrationTransaction } from '../../src/storage/postgres-migrations.ts';
import { applyPostgresMigrations } from '../../src/storage/postgres-migrations.ts';
import { openMigrationTestDatabase } from './migration-test-database.ts';

export const allow = [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }];
export async function fixture(options: { stream?: boolean; functions?: boolean } = {}) {
  const db = await openMigrationTestDatabase();
  let now = 1000,
    request = 0;
  let failKind: string | undefined, failAction: string | undefined;
  const intercept = async (tx: MigrationTransaction, sql: string, params: readonly unknown[]) => {
    if (failKind === 'usage' && sql.includes('INSERT INTO usage_records'))
      throw new Error('SYNTHETIC USAGE FAILURE');
    if (
      sql.includes('INSERT INTO gateway_audit_events') &&
      (params[1] === failKind ||
        (params[1] === 'reservation' &&
          failAction &&
          JSON.parse(String(params[6])).action === failAction))
    )
      throw new Error('PRIVATE SQL FAILURE');
    return tx.query(sql, params);
  };
  const client = {
    transaction: <T>(callback: (tx: MigrationTransaction) => Promise<T>) =>
      db.transaction((tx) =>
        callback({ exec: tx.exec, query: (sql, params) => intercept(tx, sql, params) }),
      ),
    query: (sql: string, params: readonly unknown[]) =>
      db.transaction((tx) => intercept(tx, sql, params)),
  };
  await applyPostgresMigrations(client, await loadPostgresMigrationSources(), () => now);
  await db.exec(`INSERT INTO iam_principals VALUES ('person','service',true);
    INSERT INTO iam_policies VALUES ('invoke','v1','[]');
    INSERT INTO iam_principal_policies VALUES ('person','invoke');
    INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,100000,false);`);
  await client.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
  const providers = [
    {
      id: 'direct',
      kind: 'google' as const,
      origin: 'https://generativelanguage.googleapis.com',
      credentialRef: 'secret:direct',
    },
    {
      id: 'router',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:router',
    },
  ];
  const candidates = [
    {
      id: 'direct-slot',
      transportProviderId: 'direct',
      providerId: 'direct',
      upstreamModelId: 'gemini-fixture',
      providerSlug: null,
      priority: 0,
    },
    {
      id: 'router-slot',
      transportProviderId: 'router',
      providerId: 'router',
      upstreamModelId: 'openai/gemini-fixture',
      providerSlug: null,
      priority: 1,
    },
  ];
  const configuration = {
    schemaVersion: 1,
    providers,
    routes: [{ id: 'owned-chat', alias: 'chat', strategy: 'administrator-priority', candidates }],
  };
  await client.query(
    `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
    VALUES(1,$1::jsonb,'registry-v1',1000,'administrator','[]')`,
    [JSON.stringify(configuration)],
  );
  await db.exec(
    'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
  );
  const policy = {
    version: 'health-v1',
    mode: 'passive' as const,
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
  const destinations = candidates.map((c) =>
    ownedHealthDestination(
      'chat',
      c,
      providers.find((p) => p.id === c.transportProviderId)?.origin ?? '',
    ),
  );
  const health = createHealthCollector({ policy, destinations, now: () => now });
  for (const destination of destinations)
    assert.equal(
      health.ingest(destination.id, { id: 'initial', observedAt: now, outcome: 'success' }),
      true,
    );
  let approval: unknown = {
    schemaVersion: 1,
    version: 'runtime-v1',
    approvedAt: 900,
    validUntil: 10000,
    registry: {
      version: 'registry-v1',
      providers,
      mappings: candidates.map((c) => ({
        alias: 'chat',
        transportProviderId: c.transportProviderId,
        providerId: c.providerId,
        upstreamModelId: c.upstreamModelId,
        providerSlug: c.providerSlug,
        verified: true,
      })),
    },
    healthPolicy: policy,
    limitPolicyVersion: 'limit-v1',
    executionLeaseMs: 5000,
    providerTimeoutMs: 2000,
    entries: candidates.map((c, index) => ({
      candidateId: c.id,
      alias: 'chat',
      transportProviderId: c.transportProviderId,
      providerId: c.providerId,
      upstreamModelId: c.upstreamModelId,
      providerSlug: c.providerSlug,
      origin: providers.find((p) => p.id === c.transportProviderId)?.origin,
      registryVersion: 'registry-v1',
      capability: options.functions
        ? options.stream
          ? 'function-stream-v1'
          : 'nonstream-function-v1'
        : options.stream
          ? 'text-stream-v1'
          : 'nonstream-text-v1',
      maxInputBytes: 4096,
      maxMessages: 8,
      defaultOutputTokens: 16,
      maxOutputTokens: 32,
      liability: index === 0 ? '2' : '3',
      currency: 'USD',
      attestationId: `bound-${index}`,
      validUntil: 10000,
    })),
  };
  const tokens = createProxyTokenService({
    store: createPostgresProxyCredentialStore(client),
    now: () => now,
    random: (bytes) => Buffer.alloc(bytes, 255),
  });
  const issued = await tokens.issue({
    principalId: 'person',
    actorId: 'administrator',
    requestId: 'issue',
    expiresAt: 100000,
  });
  const contacts: { url: string; body: Record<string, unknown> }[] = [];
  const secrets: string[] = [];
  let secret: (ref: string) => Promise<string | undefined> = async () => 'PRIVATE PROVIDER SECRET';
  let fetcher: typeof fetch = async () => {
    throw new Error('Synthetic upstream fixture not installed');
  };
  let sourceFailure = false;
  let sourceGate: (() => Promise<void>) | undefined;
  const bindingKey = Buffer.alloc(32, 42);
  const handler = createPostgresOwnedChatHandler({
    connection: client,
    now: () => now,
    newRequestId: () => `request-${++request}`,
    loadRuntimeApproval: async () => {
      if (sourceFailure) throw new Error('PRIVATE SOURCE FAILURE');
      await sourceGate?.();
      return approval;
    },
    readHealth: (destination) => health.evidence(destination.id),
    bindingKey: { id: 'binding-v1', key: bindingKey },
    resolveSecret: async (ref) => {
      secrets.push(ref);
      return secret(ref);
    },
    fetcher: (url, init) => fetcher(url, init),
    resolveEvidence: async () => undefined,
  });
  const server = createNodeRequestServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const call = (path: string, body?: unknown, signal?: AbortSignal, token = issued.token) =>
    fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    });
  return {
    db,
    server,
    origin: `http://127.0.0.1:${address.port}`,
    configuration,
    client,
    contacts,
    secrets,
    health,
    destinations,
    issued,
    tokens,
    bindingKey,
    call,
    updateApproval: (change: (value: Record<string, unknown>) => void) => {
      const next = structuredClone(approval) as Record<string, unknown>;
      change(next);
      approval = next;
    },
    setSourceFailure: () => {
      sourceFailure = true;
    },
    setSourceGate: (gate: () => Promise<void>) => {
      sourceGate = gate;
    },
    setNow: (value: number) => {
      now = value;
    },
    setSecret: (value: typeof secret) => {
      secret = value;
    },
    setFetcher: (value: typeof fetcher) => {
      fetcher = value;
    },
    failAudit: (kind?: string, action?: string) => {
      failKind = kind;
      failAction = action;
    },
    close: async () => {
      health.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}
