import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  loadPinnedOwnedFactory,
  parseOfflineOwnedEnvironment,
} from '../src/gateway/offline-owned-launch.ts';

const source = Buffer.from('synthetic embedded factory');
const env = {
  PGHOST: 'fixture-db',
  PGPORT: '5432',
  PGDATABASE: 'synthetic',
  PGUSER: `ogop_${'a'.repeat(32)}`,
  PGPASSWORD: 'b'.repeat(64),
  OPENGRANTER_OWNED_FACTORY: '/app/fixture.ts',
  OPENGRANTER_OWNED_FACTORY_SHA256: createHash('sha256').update(source).digest('hex'),
  OPENGRANTER_OFFLINE_BUNDLE_SHA256: 'c'.repeat(64),
  OPENGRANTER_TARGET_SYSTEM: '123',
  OPENGRANTER_TARGET_OID: '42',
  OPENGRANTER_OWNED_FEATURE: 'enabled',
};

test('owned startup rejects missing pins, alternate credentials and unsupported authority before import', async () => {
  assert.equal(parseOfflineOwnedEnvironment(env).database.user, env.PGUSER);
  for (const patch of [
    { PGHOST: undefined },
    { PGUSER: 'admin' },
    { PGPORT: '5432x' },
    { DATABASE_URL: 'synthetic-only' },
    { PGSERVICE: 'alternate' },
    { PGOPTIONS: '-c role=admin' },
    { PGSSLCERT: '/alternate' },
    { OPENGRANTER_BOOTSTRAP_MODULE: '/other.ts' },
    { OPENGRANTER_MANAGEMENT_AUTH_MODE: 'oidc' },
    { OPENGRANTER_OWNED_FEATURE: 'unknown' },
    { OPENGRANTER_TARGET_OID: '0' },
  ])
    assert.throws(() => parseOfflineOwnedEnvironment({ ...env, ...patch }));
  let imports = 0;
  await assert.rejects(
    loadPinnedOwnedFactory(parseOfflineOwnedEnvironment(env), {
      read: async () => Buffer.from('wrong'),
      load: async () => {
        imports++;
        return {};
      },
    }),
  );
  assert.equal(imports, 0);
});

test('pinned factory must return only fenced connection and supported owned ports', async () => {
  const config = parseOfflineOwnedEnvironment(env);
  const openConnection = () => {
    throw new Error('not called by shape validation');
  };
  const ports = {
    openConnection,
    loadRuntimeApproval: async () => undefined,
    readHealth: () => {
      throw new Error();
    },
    bindingKey: { id: 'synthetic', key: Buffer.alloc(32, 1) },
    resolveSecret: async () => undefined,
    resolveEvidence: async () => undefined,
  };
  for (const patch of [
    {},
    {
      openConnection: () => {
        throw new Error();
      },
    },
    { tokenWrites: {} },
    { routingWrites: {} },
    { fetcher: fetch },
    { jevEnvironment: 'research' },
    { migrationDirectory: new URL('file:///tmp/') },
  ]) {
    const factory = await loadPinnedOwnedFactory(config, {
      read: async () => source,
      load: async () => ({ createOwnedGatewayPorts: () => ({ ...ports, ...patch }) }),
    });
    if (Object.keys(patch).length === 0)
      assert.equal((await factory(openConnection)).openConnection, openConnection);
    else await assert.rejects(factory(openConnection));
  }
});
