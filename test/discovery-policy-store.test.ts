import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { readDiscoveryPolicy } from '../src/gateway/discovery-policy-store.ts';
import { parseModelCatalog } from '../src/providers/model-catalog-response.ts';
import { actor, selfServiceFixture } from './helpers/self-service-fixture.ts';

test('official defaults and explicit account overrides are independent of billing and hostile origin labels', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({
      accountId: 'official',
      providerKind: 'openai',
      origin: 'https://api.openai.com',
    });
    const account = { id: 'official', providerKind: 'openai', origin: 'https://api.openai.com' };
    assert.equal((await readDiscoveryPolicy(f.connection, account)).effective, 'all');
    assert.equal(
      (
        await readDiscoveryPolicy(f.connection, {
          ...account,
          origin: 'https://unofficial.example.com',
        })
      ).effective,
      'reviewed',
    );
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
        'utf8',
      ),
    );
    const rows =
      parseModelCatalog('openai', {
        data: [{ id: 'gpt-4o-paid', pricing: { prompt: 1, completion: 2 } }],
      })?.models ?? [];
    await f.service.writeModel(actor, {
      action: 'discovery-policy',
      accountId: 'official',
      policy: 'reviewed',
    });
    assert.equal((await f.service.synchronizeModels(actor, 'official', rows)).added, 0);
    await f.service.writeModel(actor, {
      action: 'discovery-policy',
      accountId: 'official',
      policy: 'auto',
    });
    assert.equal((await f.service.synchronizeModels(actor, 'official', rows)).added, 1);
    assert.equal((await f.service.listModels())[0]?.enabled, false);
  } finally {
    await f.close();
  }
});

test('all synchronization callers share reviewed defaults without altering legacy flags or routers', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'mixed' });
    await f.service.writeModel(actor, {
      action: 'create',
      model: { id: 'legacy', accountId: 'mixed', upstreamModelId: 'gpt-4o-legacy', enabled: true },
    });
    await f.service.saveRouters(actor, {
      expectedGeneration: 0,
      routers: [
        { id: 'router/custom-1', strategy: 'priority', candidates: [{ modelId: 'legacy' }] },
      ],
    });
    const before = await f.service.listRouters();
    const rows =
      parseModelCatalog('openai', {
        data: [
          { id: 'gpt-4o-free', pricing: { prompt: 0, completion: 0 } },
          { id: 'gpt-4o-paid', pricing: { prompt: 1, completion: 2 } },
          { id: 'gpt-4o-unknown' },
        ],
      })?.models ?? [];
    assert.equal((await f.service.synchronizeModels(actor, 'mixed', rows)).added, 1);
    assert.equal((await f.service.listModels()).length, 2);
    assert.equal(
      (await f.service.listModels()).find((m) => m.upstreamModelId === 'gpt-4o-free')?.enabled,
      false,
    );
    assert.equal((await f.service.listModels()).find((m) => m.id === 'legacy')?.enabled, true);
    assert.deepEqual(await f.service.listRouters(), before);
    // Explicit Models action remains possible without changing account defaults.
    await f.service.writeModel(actor, {
      action: 'activate',
      models: [{ id: 'edge', accountId: 'mixed', upstreamModelId: 'gpt-4o-paid' }],
    });
    assert.equal((await f.service.listModels()).find((m) => m.id === 'edge')?.enabled, true);
    assert.deepEqual(await f.service.listRouters(), before);
  } finally {
    await f.close();
  }
});

test('optional policy storage is explicit, audited, transactional and cannot survive account-ID reuse', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'mixed' });
    const write = (value: string) =>
      f.service.writeModel(actor, {
        action: 'discovery-policy',
        accountId: 'mixed',
        policy: value,
      });
    await assert.rejects(write('all'));
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
        'utf8',
      ),
    );
    await write('all');
    const rows = parseModelCatalog('openai', { data: [{ id: 'gpt-4o-paid' }] })?.models ?? [];
    assert.equal((await f.service.synchronizeModels(actor, 'mixed', rows)).added, 1);
    const audit = await f.connection.query(
      "SELECT operation FROM self_service_management_audit WHERE operation = 'discovery-policy:write'",
      [],
    );
    assert.equal(audit.rows.length, 1);
    await f.exec(
      "ALTER TABLE self_service_management_audit ADD CONSTRAINT block_policy CHECK(operation <> 'discovery-policy:write') NOT VALID",
    );
    await assert.rejects(write('reviewed'));
    assert.deepEqual(
      (await f.connection.query('SELECT policy FROM self_service_discovery_policy', [])).rows,
      [{ policy: 'all' }],
    );
    await f.exec('ALTER TABLE self_service_management_audit DROP CONSTRAINT block_policy');
    const surviving = await f.service.listModels();
    await f.accounts.write(actor, { action: 'delete', accountId: 'mixed' });
    await f.service.writeModel(actor, {
      action: 'remove',
      ids: surviving.map((model) => model.id),
    });
    await f.addAccount({ accountId: 'mixed' });
    assert.equal(
      (await f.connection.query('SELECT policy FROM self_service_discovery_policy', [])).rows
        .length,
      0,
    );
    assert.equal(
      (
        await f.service.synchronizeModels(
          actor,
          'mixed',
          parseModelCatalog('openai', { data: [{ id: 'gpt-4o-new' }] })?.models ?? [],
        )
      ).added,
      0,
    );
    await assert.rejects(write('bogus'));
  } finally {
    await f.close();
  }
});

test('missing, malformed and failed optional reads visibly fall back without blocking primary writes', async () => {
  const f = await selfServiceFixture();
  try {
    await f.addAccount({ accountId: 'mixed' });
    const rows = parseModelCatalog('openai', { data: [{ id: 'gpt-4o-paid' }] })?.models ?? [];
    assert.equal((await f.service.discoveryCandidates('mixed', rows)).policy.status, 'missing');
    await f.exec(
      'CREATE TABLE self_service_discovery_policy(account_id text, version int, policy text, updated_at_ms bigint)',
    );
    const broken = await f.service.discoveryCandidates('mixed', rows);
    assert.equal(broken.policy.status, 'unavailable');
    assert.equal(broken.policy.effective, 'reviewed');
    assert.equal(broken.data[0]?.recommended, false);
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'discovery-policy',
        accountId: 'mixed',
        policy: 'all',
      }),
    );
    await f.service.writeModel(actor, {
      action: 'create',
      model: { id: 'primary', accountId: 'mixed', upstreamModelId: 'gpt-4o', enabled: false },
    });
    assert.equal((await f.service.listModels()).length, 1);
    await f.exec('DROP TABLE self_service_discovery_policy');
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
        'utf8',
      ),
    );
    await f.exec(
      'ALTER TABLE self_service_discovery_policy DROP CONSTRAINT self_service_discovery_policy_version_check',
    );
    await f.connection.query(
      "INSERT INTO self_service_discovery_policy VALUES('mixed',2,'all',1000)",
      [],
    );
    assert.equal((await f.service.discoveryCandidates('mixed', rows)).policy.status, 'unavailable');
    await assert.rejects(
      f.service.writeModel(actor, {
        action: 'discovery-policy',
        accountId: 'mixed',
        policy: 'all',
      }),
    );
    await f.exec('DELETE FROM self_service_discovery_policy');
    await f.exec('ALTER TABLE self_service_discovery_policy DROP COLUMN policy');
    assert.equal((await f.service.discoveryCandidates('mixed', rows)).policy.status, 'unavailable');
    assert.equal((await f.service.synchronizeModels(actor, 'mixed', rows)).added, 0);
    assert.equal((await f.service.listModels()).length, 1);
  } finally {
    await f.close();
  }
});

test('native policy read denial and table lock are bounded, recoverable and do not poison authoritative work', {
  skip: !process.env.IAMROUTER_MIGRATION_TEST_SOCKET,
}, async () => {
  const f = await selfServiceFixture();
  const role = `policy_${randomUUID().replaceAll('-', '')}`;
  try {
    await f.addAccount({ accountId: 'mixed' });
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
        'utf8',
      ),
    );
    const account = { id: 'mixed', providerKind: 'custom', origin: 'https://provider.example.com' };
    const schema = (await f.connection.query('SELECT current_schema() AS name', [])).rows[0] as {
      name: string;
    };
    assert.match(schema.name, /^[a-z_0-9]+$/u);
    await f.exec(`CREATE ROLE ${role} NOLOGIN; GRANT USAGE ON SCHEMA ${schema.name} TO ${role}`);
    await f.connection.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${role}`);
      assert.equal((await readDiscoveryPolicy(f.connection, account, tx)).status, 'unavailable');
      assert.deepEqual((await tx.query('SELECT 1 AS alive', [])).rows, [{ alive: 1 }]);
    });
    let unlock = () => {};
    let ready = () => {};
    const release = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const locked = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const blocker = f.connection.transaction(async (tx) => {
      await tx.exec('LOCK TABLE self_service_discovery_policy IN ACCESS EXCLUSIVE MODE');
      ready();
      await release;
    });
    await locked;
    try {
      const start = performance.now();
      assert.equal((await readDiscoveryPolicy(f.connection, account)).status, 'unavailable');
      assert.ok(performance.now() - start < 1000);
    } finally {
      unlock();
      await blocker;
    }
    assert.equal((await readDiscoveryPolicy(f.connection, account)).status, 'available');
  } finally {
    await f.exec(`DROP OWNED BY ${role}; DROP ROLE ${role}`);
    await f.close();
  }
});

test('closed, retired and noncanonical accounts reject discovery policy writes while policy-only reads remain available', async () => {
  const f = await selfServiceFixture();
  try {
    await f.exec(
      await readFile(
        new URL('../contracts/sql/self-service-discovery-policy.sql', import.meta.url),
        'utf8',
      ),
    );
    const cases = [
      ['custom-closed', 'custom', 'https://legacy.example.com'],
      ['kilo-closed', 'kilo', 'https://api.kilo.ai'],
      ['openrouter-closed', 'openrouter', 'https://openrouter.ai'],
      ['noncanonical-closed', 'cerebras', 'https://evil.example.test'],
    ] as const;
    for (const [accountId, providerKind, origin] of cases) {
      await f.addAccount({
        accountId,
        providerKind: 'cerebras',
        origin: 'https://api.cerebras.ai',
      });
      await f.service.writeModel(actor, {
        action: 'discovery-policy',
        accountId,
        policy: 'all',
      });
      await f.connection.query(
        'UPDATE management_provider_accounts SET provider_kind=$2,origin=$3 WHERE account_id=$1',
        [accountId, providerKind, origin],
      );
      await assert.rejects(
        f.service.writeModel(actor, {
          action: 'discovery-policy',
          accountId,
          policy: 'reviewed',
        }),
        (error: unknown) => error instanceof Error && 'status' in error && error.status === 400,
      );
      assert.deepEqual(
        (
          await f.connection.query(
            'SELECT policy FROM self_service_discovery_policy WHERE account_id=$1',
            [accountId],
          )
        ).rows,
        [{ policy: 'all' }],
      );
      const policyOnly = await f.service.readDiscoveryPreference(accountId);
      assert.equal(policyOnly.policy.override, 'all');
      assert.equal(policyOnly.policy.effective, 'all');
      assert.equal(policyOnly.policy.status, 'available');
    }
  } finally {
    await f.close();
  }
});
