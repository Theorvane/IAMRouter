import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { runLxc125GatewayService } from '../src/gateway/lxc125-gateway-deployment.ts';
import { startPostgresDatabaseOwnedRoutingGateway } from '../src/gateway/postgres-gateway-runtime.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { lxc125Fixture } from './helpers/lxc125-fixture.ts';

type Fixture = Awaited<ReturnType<typeof lxc125Fixture>>;
async function rejectsFactory(f: Fixture) {
  let opened: PostgresConnection | undefined;
  try {
    await assert.rejects(async () => {
      opened = await f.factory().openConnection();
    }, /LXC 125 gateway unavailable/);
    assert.equal(f.closes(), 1);
    assert.equal(f.calls(), 0);
  } finally {
    await opened?.close();
  }
}

test('review P2.1: inference rejects excess column and table UPDATE grants', async (t) => {
  for (const grant of [
    'UPDATE (budget) ON reservation_principals',
    'UPDATE (request_limit) ON reservation_principals',
    'UPDATE (principal_id) ON routing_reservations',
    'UPDATE (binding) ON routing_reservations',
    'UPDATE (liability) ON routing_reservation_attempts',
    'UPDATE (candidate_id) ON routing_reservation_attempts',
    'UPDATE ON reservation_principals',
    'UPDATE ON routing_reservations',
    'UPDATE ON routing_reservation_attempts',
  ])
    await t.test(grant, async () => {
      const f = await lxc125Fixture();
      try {
        await f.db.exec(`GRANT ${grant} TO iamrouter_lxc125_inference`);
        await rejectsFactory(f);
      } finally {
        await f.close();
      }
    });
});

test('review P2.2: inference and approval writer cannot read assumed-role sessions', async (t) => {
  const f = await lxc125Fixture();
  try {
    for (const role of ['iamrouter_lxc125_inference', 'iamrouter_lxc125_approval_writer'])
      await t.test(role, async () => {
        await assert.rejects(
          f.db.transaction(async (tx) => {
            await tx.exec(`SET LOCAL ROLE ${role}`);
            return tx.query('SELECT * FROM iam_role_sessions');
          }),
          /permission denied/,
        );
      });
  } finally {
    await f.close();
  }
});

test('review P3.1: invalid direct installed listener never opens a lazy database', async () => {
  const f = await lxc125Fixture();
  try {
    for (const listener of [
      { host: '', port: 18081 },
      { host: 'bad host', port: 18081 },
      { host: '127.0.0.1', port: -1 },
      { host: '127.0.0.1', port: 65536 },
    ]) {
      let opened = 0;
      const { deploymentListener: _pin, ...ports } = f.factory();
      await assert.rejects(
        startPostgresDatabaseOwnedRoutingGateway({
          ...ports,
          ...listener,
          now: f.now,
          newRequestId: () => 'invalid',
          openConnection: () => {
            opened++;
            return f.restricted;
          },
        }),
        /Invalid gateway runtime input/,
      );
      assert.equal(opened, 0);
      assert.equal(f.closes(), 0);
    }
  } finally {
    await f.close();
  }
});

test('review P3.2: invalid or missing explicit loopback environment is rejected before module import', async () => {
  const base = {
    IAMROUTER_ROUTING_MODE: 'owned-database',
    IAMROUTER_BOOTSTRAP_MODULE: '/trusted/bootstrap.ts',
    IAMROUTER_HOST: '127.0.0.1',
    IAMROUTER_PORT: '18081',
  };
  for (const env of [
    { ...base, IAMROUTER_HOST: '0.0.0.0' },
    { ...base, IAMROUTER_HOST: 'localhost' },
    { ...base, IAMROUTER_HOST: undefined },
    { ...base, IAMROUTER_PORT: undefined },
    { ...base, IAMROUTER_PORT: '0' },
    { ...base, IAMROUTER_PORT: '65536' },
    { ...base, OPENGRANTER_WRAPPING_KEY_FILE: '/legacy/wrapping.json' },
    { ...base, IAMROUTER_ENCRYPTED_PROVIDER_STORAGE: 'false' },
  ]) {
    let loaded = 0;
    const exits: number[] = [];
    const reports: string[] = [];
    await runLxc125GatewayService({
      env,
      signals: new EventEmitter(),
      report: (message) => reports.push(message),
      exit: (code) => exits.push(code),
      loadModule: async () => {
        loaded++;
        return {};
      },
    });
    assert.equal(loaded, 0, JSON.stringify(env));
    assert.deepEqual(exits, [1]);
    assert.deepEqual(reports, ['Gateway configuration invalid']);
  }
});

test('review P3.2: returned legacy or custody override keys are rejected before runtime startup', async () => {
  const f = await lxc125Fixture();
  try {
    for (const key of [
      'bindingKey',
      'resolveSecret',
      'encryptedProviderStorage',
      'loadJevChoice',
      'legacy',
      'jevFetcher',
    ]) {
      const signals = new EventEmitter();
      const exits: number[] = [];
      let starts = 0;
      await runLxc125GatewayService({
        env: {
          IAMROUTER_ROUTING_MODE: 'owned-database',
          IAMROUTER_BOOTSTRAP_MODULE: '/trusted/bootstrap.ts',
          IAMROUTER_HOST: '127.0.0.1',
          IAMROUTER_PORT: String(f.config.listener.port),
        },
        signals,
        exit: (code) => exits.push(code),
        report: (message) => {
          if (message === 'Gateway listening') signals.emit('SIGTERM');
        },
        loadModule: async () => ({
          createLxc125DeploymentPorts: () => ({
            gateway: { ...f.factory(), [key]: undefined },
            management: { origin: 'https://llm.sanhouse.kr', openConnection: () => f.admin },
          }),
        }),
        start: async () => {
          starts++;
          return { close: async () => {} };
        },
      });
      assert.equal(starts, 0, key);
      assert.deepEqual(exits, [1]);
    }
  } finally {
    await f.close();
  }
});

test('review P3.3: effective PUBLIC and direct TEMP privileges withhold inference', async (t) => {
  for (const grantee of ['PUBLIC', 'iamrouter_lxc125_inference'])
    await t.test(grantee, async () => {
      const f = await lxc125Fixture();
      try {
        await f.db.exec(
          `DO $test$ BEGIN EXECUTE format('GRANT TEMP ON DATABASE %I TO ${grantee}', current_database()); END $test$`,
        );
        await rejectsFactory(f);
      } finally {
        await f.close();
      }
    });
});

test('review P3.3: partitioned parent privileges cannot bypass inference ACL checks', async (t) => {
  for (const privilege of ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER'])
    await t.test(privilege, async () => {
      const f = await lxc125Fixture();
      try {
        await f.db.exec(`CREATE TABLE future_authority(id integer) PARTITION BY RANGE(id);
        CREATE TABLE future_authority_0 PARTITION OF future_authority FOR VALUES FROM (0) TO (100);
        GRANT ${privilege} ON future_authority TO iamrouter_lxc125_inference`);
        await rejectsFactory(f);
      } finally {
        await f.close();
      }
    });
});
