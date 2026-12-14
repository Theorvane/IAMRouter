import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBuiltinManagementPortsFromEnv } from '../src/gateway/builtin-management-bootstrap-config.ts';
import { parseOfflineSupervisorConfig } from '../src/gateway/docker-offline-supervision.ts';

const config = {
  version: 1,
  managementOrigin: 'https://management.synthetic.test:43443',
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

test('supervisor requires a bounded exact HTTPS management origin', () => {
  assert.equal(parseOfflineSupervisorConfig(config).managementOrigin, config.managementOrigin);
  const ports = createBuiltinManagementPortsFromEnv({
    OPENGRANTER_MANAGEMENT_ORIGIN: parseOfflineSupervisorConfig(config).managementOrigin,
  });
  assert.equal(ports.origin, config.managementOrigin);
  assert.equal(ports.bootstrapSignup, undefined);
  assert.equal(ports.tokenWrites, undefined);
  assert.throws(() => createBuiltinManagementPortsFromEnv({}));
  assert.throws(() =>
    createBuiltinManagementPortsFromEnv({
      OPENGRANTER_MANAGEMENT_ORIGIN: 'http://management.synthetic.test',
    }),
  );
  for (const managementOrigin of [
    undefined,
    null,
    '',
    'http://management.synthetic.test',
    'https://management.synthetic.test/',
    'https://management.synthetic.test/path',
    'https://management.synthetic.test?query',
    'https://management.synthetic.test#fragment',
    'https://user:password@management.synthetic.test',
    'https://MANAGEMENT.synthetic.test',
    'https://management.synthetic.test:443',
    ' https://management.synthetic.test',
    'https://management.synthetic.test\n',
    `https://${'a'.repeat(2048)}.test`,
  ])
    assert.throws(() => parseOfflineSupervisorConfig({ ...config, managementOrigin }));
});

const ownedRelease = {
  ...config.deploy,
  kind: 'owned-chat',
  factorySha256: 'd'.repeat(64),
  feature: 'enabled',
};
const ownedConfig = {
  ...config,
  deploy: ownedRelease,
  rollback: { ...ownedRelease, feature: 'disabled' },
};
test('owned supervision closes workload kinds, pins and explicit disabled rollback', () => {
  assert.equal(parseOfflineSupervisorConfig(ownedConfig).deploy.kind, 'owned-chat');
  for (const patch of [
    { deploy: { ...ownedRelease, kind: 'arbitrary' } },
    { deploy: { ...ownedRelease, factorySha256: undefined } },
    { deploy: { ...ownedRelease, feature: 'disabled' } },
    { rollback: ownedRelease },
    { rollback: config.rollback },
    { deploy: { ...ownedRelease, tokenWrites: true } },
    { deploy: { ...ownedRelease, factoryModule: '/app/../outside.ts' } },
    { containerPort: 8081 },
  ])
    assert.throws(() => parseOfflineSupervisorConfig({ ...ownedConfig, ...patch }));
});
