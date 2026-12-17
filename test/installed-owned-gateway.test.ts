import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createPostgresProxyCredentialStore } from '../src/gateway/postgres-proxy-credentials.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createPostgresConnection } from '../src/storage/postgres-connection.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const socket =
  process.env.IAMROUTER_MIGRATION_TEST_SOCKET ?? process.env.OPENGRANTER_MIGRATION_TEST_SOCKET;
const databaseUrl =
  process.env.IAMROUTER_TEST_DATABASE_URL ?? process.env.OPENGRANTER_TEST_DATABASE_URL;

test('installed production-only entry point opts into owned routing without weakening defaults', {
  skip: !socket && !databaseUrl,
  timeout: 120000,
}, async () => {
  if (socket) assert.ok(socket.startsWith('/tmp/'));
  else {
    assert.ok(databaseUrl);
    assert.ok(
      ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(databaseUrl).hostname),
      'loopback fixture database required',
    );
  }
  const dir = await mkdtemp(join(tmpdir(), 'installed-owned-'));
  const release = join(dir, 'release');
  const schema = `installed_${randomUUID().replaceAll('-', '')}`;
  const config = socket
    ? { host: socket, port: 55438, database: 'postgres', user: process.env.USER }
    : { connectionString: databaseUrl };
  const admin = createPostgresConnection(config);
  const connection = createPostgresConnection({ ...config, options: `-c search_path=${schema}` });
  const upstream = createServer((_req, res) => {
    contacts++;
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'fixture',
        object: 'chat.completion',
        created: 1,
        model: 'gpt-fixture',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'synthetic response' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      }),
    );
  });
  let contacts = 0;
  let child: ReturnType<typeof spawn> | undefined;
  let exited: Promise<unknown[]> | undefined;
  let output = '';
  const stop = async () => {
    if (!child) return;
    child.kill('SIGTERM');
    await exited;
    assert.equal(child.exitCode, 0, output);
    child = undefined;
  };
  try {
    await admin.query(`CREATE SCHEMA ${schema}`, []);
    await mkdir(release);
    for (const path of ['src', 'migrations', 'package.json', 'package-lock.json'])
      await cp(join(root, path), join(release, path), { recursive: true });
    await mkdir(join(release, 'scripts'));
    await cp(join(root, 'scripts/start-gateway.ts'), join(release, 'scripts/start-gateway.ts'));
    const install = spawnSync(
      'npm',
      ['ci', '--omit=dev', '--ignore-scripts', '--offline', '--no-audit', '--no-fund'],
      { cwd: release, encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(install.status, 0, install.stdout + install.stderr);
    await assert.rejects(readFile(join(release, 'node_modules/@electric-sql/pglite/package.json')));
    const artifact = join(dir, 'runtime.tar.gz');
    const archive = spawnSync('tar', ['-czf', artifact, '-C', release, '.'], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(archive.status, 0, archive.stderr);
    console.log(
      'Installed production-only artifact SHA256',
      createHash('sha256')
        .update(await readFile(artifact))
        .digest('hex'),
    );
    await rm(release, { recursive: true });
    await mkdir(release);
    const extract = spawnSync('tar', ['-xzf', artifact, '-C', release], {
      encoding: 'utf8',
      timeout: 30000,
    });
    assert.equal(extract.status, 0, extract.stderr);
    await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), Date.now);
    const now = Date.now();
    await connection.query(
      `INSERT INTO iam_principals VALUES ('person','service',true);
      INSERT INTO iam_policies VALUES ('invoke','v1','[]');
      INSERT INTO iam_principal_policies VALUES ('person','invoke');
      INSERT INTO reservation_principals VALUES ('person','limit-v1','USD',100000,100,100,${now + 60000},false)`,
      [],
    );
    const allow = [{ effect: 'Allow', actions: ['llm:*'], resources: ['*'] }];
    await connection.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
    const providers = [
      {
        id: 'direct',
        kind: 'openai',
        origin: 'https://api.openai.com',
        credentialRef: 'secret:fixture',
      },
    ];
    const candidate = {
      id: 'direct-slot',
      transportProviderId: 'direct',
      providerId: 'direct',
      upstreamModelId: 'gpt-fixture',
      providerSlug: null,
      priority: 0,
    };
    await connection.query(
      `INSERT INTO owned_configuration_revisions(schema_version,configuration,registry_version,created_at_ms,principal_id,policy_versions)
      VALUES(1,$1::jsonb,'registry-v1',$2,'administrator','[]')`,
      [
        JSON.stringify({
          schemaVersion: 1,
          providers,
          routes: [
            {
              id: 'owned-chat',
              alias: 'chat',
              strategy: 'administrator-priority',
              candidates: [candidate],
            },
          ],
        }),
        now,
      ],
    );
    await connection.query(
      'UPDATE owned_configuration_publication SET revision_id=1,generation=1 WHERE singleton=true',
      [],
    );
    const approval = {
      schemaVersion: 1,
      version: 'runtime-v1',
      approvedAt: now,
      validUntil: now + 60000,
      registry: {
        version: 'registry-v1',
        providers,
        mappings: [{ alias: 'chat', ...candidate, verified: true }],
      },
      healthPolicy: {
        version: 'health-v1',
        mode: 'passive',
        windowMs: 60000,
        freshnessMs: 60000,
        minimumSamples: 1,
        maxSamples: 10,
        maxFailurePermille: 0,
        pollIntervalMs: 1000,
        timeoutMs: 1000,
        backoffBaseMs: 1000,
        backoffMaxMs: 4000,
      },
      limitPolicyVersion: 'limit-v1',
      executionLeaseMs: 5000,
      providerTimeoutMs: 2000,
      entries: [
        {
          candidateId: candidate.id,
          alias: 'chat',
          transportProviderId: 'direct',
          providerId: 'direct',
          upstreamModelId: 'gpt-fixture',
          providerSlug: null,
          origin: 'https://api.openai.com',
          registryVersion: 'registry-v1',
          capability: 'nonstream-text-v1',
          maxInputBytes: 4096,
          maxMessages: 8,
          defaultOutputTokens: 16,
          maxOutputTokens: 32,
          liability: '2',
          currency: 'USD',
          attestationId: 'bound',
          validUntil: now + 60000,
        },
      ],
    };
    // Registry mapping is the reviewed closed shape; candidate-only fields grant no authority.
    const mapping = approval.registry.mappings[0];
    assert.ok(mapping);
    const { id: _id, priority: _priority, ...registryMapping } = mapping;
    const runtime = {
      ...approval,
      registry: { ...approval.registry, mappings: [registryMapping] },
    };
    const approvalPath = join(dir, 'approval.json');
    const healthPath = join(dir, 'health.json');
    await writeFile(healthPath, JSON.stringify('healthy'));
    await writeFile(approvalPath, JSON.stringify(runtime));
    const tokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(connection),
      now: Date.now,
      random: (bytes) => Buffer.alloc(bytes, 255),
    });
    const issued = await tokens.issue({
      principalId: 'person',
      actorId: 'administrator',
      requestId: 'issue',
      expiresAt: now + 60000,
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const address = upstream.address();
    assert.ok(address && typeof address !== 'string');
    const bootstrap = join(dir, 'bootstrap.mjs');
    await writeFile(
      bootstrap,
      `
import { readFile } from 'node:fs/promises';
import { createPostgresConnection } from './release/src/storage/postgres-connection.ts';
import { createHealthCollector } from './release/src/routing/automatic-health.ts';
import { ownedHealthDestination } from './release/src/gateway/postgres-owned-chat-handler.ts';
const config = ${JSON.stringify({ ...config, options: `-c search_path=${schema}` })};
const approval = ${JSON.stringify(runtime)};
const destination = ownedHealthDestination('chat', ${JSON.stringify(candidate)}, 'https://api.openai.com');
const collector = createHealthCollector({ policy: approval.healthPolicy, destinations: [destination], now: Date.now });
collector.ingest(destination.id, { id: 'fixture', observedAt: Date.now(), outcome: 'success' });
export function createOwnedGatewayPorts() { return {
 openConnection: () => createPostgresConnection(config),
 loadRuntimeApproval: async () => JSON.parse(await readFile(${JSON.stringify(approvalPath)}, 'utf8')),
 readHealth: async d => { const state = JSON.parse(await readFile(${JSON.stringify(healthPath)}, 'utf8'));
 const evidence = collector.evidence(d.id);
 if (state === 'missing') throw Error('Missing fixture health');
 return state === 'stale' ? { ...evidence, passiveObservedAt: 0 } : evidence; }, bindingKey: { id: 'fixture', key: Buffer.alloc(32, 42) },
 resolveSecret: async () => 'synthetic-provider-fixture', resolveEvidence: async () => undefined,
 fetcher: (url, init) => { if (String(url) !== 'https://api.openai.com/v1/chat/completions') throw Error('Unexpected destination');
 return fetch('http://127.0.0.1:${address.port}/completion', init); }
}; }
export function createGatewayPorts() { return { openConnection: () => createPostgresConnection(config),
 checkLimit: async () => false, resolveSecret: async () => { throw Error('No legacy provider'); } }; }
`,
    );
    const reservationCount = async () =>
      (await connection.query('SELECT count(*)::int AS n FROM routing_reservations', [])).rows;
    const portServer = createSocket();
    await new Promise<void>((resolve) => portServer.listen(0, '127.0.0.1', resolve));
    const portAddress = portServer.address();
    assert.ok(portAddress && typeof portAddress !== 'string');
    const port = portAddress.port;
    await new Promise<void>((resolve) => portServer.close(() => resolve()));
    const start = async (mode?: string) => {
      output = '';
      child = spawn(process.execPath, ['--experimental-strip-types', 'scripts/start-gateway.ts'], {
        cwd: release,
        env: {
          PATH: process.env.PATH,
          IAMROUTER_BOOTSTRAP_MODULE: bootstrap,
          IAMROUTER_HOST: '127.0.0.1',
          IAMROUTER_PORT: String(port),
          IAMROUTER_SHUTDOWN_MS: '5000',
          ...(mode ? { IAMROUTER_ROUTING_MODE: mode } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      exited = once(child, 'exit');
      child.stdout?.on('data', (chunk) => {
        output += chunk;
      });
      child.stderr?.on('data', (chunk) => {
        output += chunk;
      });
      for (
        let i = 0;
        i < 500 && !output.includes('Gateway listening') && child.exitCode === null;
        i++
      )
        await delay(10);
      assert.match(output, /Gateway listening/u);
    };
    const call = (base: string) =>
      fetch(`http://127.0.0.1:${port}${base}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'chat',
          messages: [{ role: 'user', content: 'synthetic input' }],
        }),
      });
    await start('owned');
    for (const base of ['/v1', '/api/v1']) {
      const response = await call(base);
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert.equal(JSON.parse(text).choices[0].message.content, 'synthetic response');
    }
    assert.equal(contacts, 2);
    assert.deepEqual(await reservationCount(), [{ n: 2 }]);
    const usage = await connection.query('SELECT count(*)::int AS n FROM usage_records', []);
    assert.deepEqual(usage.rows, [{ n: 2 }]);
    assert.ok(
      (await connection.query('SELECT 1 FROM gateway_audit_events WHERE kind=$1', ['reservation']))
        .rows.length > 0,
    );
    for (const evidence of [null, {}, { ...runtime, validUntil: now - 1 }]) {
      await writeFile(approvalPath, JSON.stringify(evidence));
      const response = await call('/v1');
      assert.equal(response.status, 503);
      await response.arrayBuffer();
      assert.equal(contacts, 2);
      assert.deepEqual(await reservationCount(), [{ n: 2 }]);
    }
    await writeFile(approvalPath, JSON.stringify(runtime));
    for (const health of ['missing', 'stale']) {
      await writeFile(healthPath, JSON.stringify(health));
      const response = await call('/v1');
      assert.notEqual(response.status, 200);
      await response.arrayBuffer();
      assert.equal(contacts, 2);
      assert.deepEqual(await reservationCount(), [{ n: 2 }]);
    }
    await writeFile(healthPath, JSON.stringify('healthy'));
    for (const statements of [
      [],
      [...allow, { effect: 'Deny', actions: ['llm:*'], resources: ['*'] }],
    ]) {
      await connection.query('UPDATE iam_policies SET statements=$1::jsonb', [
        JSON.stringify(statements),
      ]);
      const response = await call('/v1');
      assert.notEqual(response.status, 200);
      await response.arrayBuffer();
      assert.equal(contacts, 2);
      assert.deepEqual(await reservationCount(), [{ n: 2 }]);
    }
    await connection.query('UPDATE iam_policies SET statements=$1::jsonb', [JSON.stringify(allow)]);
    await connection.query(
      'ALTER TABLE gateway_audit_events RENAME TO fixture_unavailable_audit',
      [],
    );
    try {
      const response = await call('/v1');
      assert.equal(response.status, 503);
      await response.arrayBuffer();
      assert.equal(contacts, 2);
    } finally {
      await connection.query(
        'ALTER TABLE fixture_unavailable_audit RENAME TO gateway_audit_events',
        [],
      );
    }
    await stop();
    await start();
    const legacy = await call('/v1');
    assert.equal(legacy.status, 404);
    await legacy.arrayBuffer();
    assert.equal(contacts, 2);
    await stop();
    console.log(
      'Installed artifact lock SHA256',
      createHash('sha256')
        .update(await readFile(join(release, 'package-lock.json')))
        .digest('hex'),
    );
    console.log(
      'Installed owned gateway: both bases success; missing/invalid/expired approval; Default Deny/explicit Deny; legacy default; clean SIGTERM',
    );
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    await connection.close();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`, []);
    await admin.close();
    await rm(dir, { recursive: true, force: true });
  }
});
