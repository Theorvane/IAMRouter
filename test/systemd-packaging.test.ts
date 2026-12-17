import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('systemd directly owns non-root gateway with required external configuration', async () => {
  const unit = await read('deploy/systemd/iamrouter.service');
  for (const line of [
    'Type=simple',
    'User=iamrouter',
    'Group=iamrouter',
    'WorkingDirectory=/opt/iamrouter',
    'EnvironmentFile=/etc/iamrouter/gateway.env',
    'ExecStart=/usr/bin/node --experimental-strip-types /opt/iamrouter/scripts/start-gateway.ts',
  ])
    assert.ok(unit.split('\n').includes(line), line);
  assert.doesNotMatch(unit, /EnvironmentFile=-|ExecStart=.*(?:npm|sh -c)|DynamicUser=yes/u);
});

test('systemd keeps safe defaults, bounded stop and no automatic replay', async () => {
  const unit = await read('deploy/systemd/iamrouter.service');
  for (const line of [
    'Environment=IAMROUTER_BOOTSTRAP_MODULE=/etc/iamrouter/bootstrap.mjs',
    'Environment=IAMROUTER_HOST=127.0.0.1',
    'Environment=IAMROUTER_PORT=8080',
    'Environment=IAMROUTER_SHUTDOWN_MS=30000',
    'TimeoutStopSec=40s',
    'KillSignal=SIGTERM',
    'KillMode=control-group',
    'Restart=no',
  ])
    assert.ok(unit.split('\n').includes(line), line);
  assert.doesNotMatch(
    unit,
    /ExecStartPost=|ExecStop=|WatchdogSec=|(?:IAMROUTER|OPENGRANTER)_HOST=0\.0\.0\.0/u,
  );
});

test('systemd restricts privileges and writes without a Node-incompatible sandbox', async () => {
  const unit = await read('deploy/systemd/iamrouter.service');
  for (const line of [
    'NoNewPrivileges=yes',
    'ProtectSystem=strict',
    'ProtectHome=yes',
    'PrivateTmp=yes',
    'PrivateDevices=yes',
    'CapabilityBoundingSet=',
    'AmbientCapabilities=',
    'RestrictSUIDSGID=yes',
    'UMask=0077',
  ])
    assert.ok(unit.split('\n').includes(line), line);
  assert.doesNotMatch(unit, /ReadWritePaths=|MemoryDenyWriteExecute=yes|PrivateNetwork=yes/u);
  const workflow = await read('.github/workflows/check.yml');
  assert.ok(workflow.includes('systemd-analyze verify deploy/systemd/iamrouter.service'));
});

test('CI provisions the declared Node path instead of skipping executable verification', async () => {
  const workflow = await read('.github/workflows/check.yml');
  assert.ok(workflow.includes('command -v node | xargs -I{} sudo ln -s {} /usr/bin/node'));
});
