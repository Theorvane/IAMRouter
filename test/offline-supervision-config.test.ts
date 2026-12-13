import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOfflineSupervisorConfig } from '../src/gateway/docker-offline-supervision.ts';

const config = {
  version: 1,
  stateDirectory: '/private/state',
  dockerSocketPath: '/var/run/docker.sock',
  database: {
    host: 'fixture-db',
    port: 5432,
    workloadHost: 'fixture-db',
    workloadPort: 5432,
    database: 'synthetic',
    user: 'fixture_admin',
    password: 'synthetic-only',
    systemIdentifier: '1234',
    databaseOid: 16384,
  },
  network: 'synthetic-network',
  runtimeRole: 'fixture_runtime',
  migrationRole: 'fixture_migrator',
  ingressPort: 18080,
  containerPort: 8080,
  deploy: {
    imageId: `sha256:${'a'.repeat(64)}`,
    bundleDigest: 'b'.repeat(64),
    factoryModule: '/app/fixture.ts',
  },
  rollback: {
    imageId: `sha256:${'c'.repeat(64)}`,
    bundleDigest: 'b'.repeat(64),
    factoryModule: '/app/fixture-disabled.ts',
  },
};

test('fixed supervisor config rejects mutable release, unsafe roles, shared networks and arbitrary commands', () => {
  assert.equal(parseOfflineSupervisorConfig(config).version, 1);
  for (const patch of [
    { network: 'host' },
    { network: 'bridge' },
    { network: 'none' },
    { deploy: { ...config.deploy, imageId: 'latest' } },
    { runtimeRole: 'postgres' },
    { runtimeRole: 'role; DROP DATABASE synthetic' },
    { dockerSocketPath: 'docker' },
    { command: ['sh'] },
    { database: { ...config.database, systemIdentifier: '' } },
  ])
    assert.throws(() => parseOfflineSupervisorConfig({ ...config, ...patch }));
});
