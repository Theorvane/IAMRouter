import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  parseCustodiedManagementConfig,
  readCustodiedManagementConfig,
  startCustodiedManagement,
} from '../src/gateway/custodied-management.ts';
import { preflight, validateStructure } from '../src/gateway/management-019-preflight.ts';

const config = {
  version: 1,
  origin: 'https://management.synthetic.test',
  port: 8082,
  target: { systemIdentifier: '123', databaseOid: 16384 },
  ddlOwner: 'synthetic_owner',
  database: { host: '/synthetic/socket', port: 55439, database: 'synthetic_db' },
  custody: { user: 'synthetic_custodian', password: 'synthetic-unused' },
  reader: { user: 'synthetic_reader', password: 'synthetic-unused' },
};

test('custodied management requires complete fixed inputs with no authority fallback', async () => {
  assert.deepEqual(parseCustodiedManagementConfig(config), config);
  for (const input of [
    undefined,
    {},
    { ...config, ddlOwner: '' },
    { ...config, origin: 'http://management.synthetic.test' },
    { ...config, savedReceipt: true },
    { ...config, reader: config.custody },
  ]) {
    assert.throws(() => parseCustodiedManagementConfig(input));
  }
  await assert.rejects(startCustodiedManagement(undefined));
});

test('protected configuration intake uses dummy owner-only input and denies unsafe or ambiguous paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'og-custodied-input-'));
  const file = join(root, 'config.json');
  try {
    await writeFile(file, JSON.stringify(config), { mode: 0o400 });
    assert.deepEqual(await readCustodiedManagementConfig(file), config);
    await chmod(file, 0o440);
    await assert.rejects(readCustodiedManagementConfig(file));
    await chmod(file, 0o400);
    await symlink(file, join(root, 'link'));
    await assert.rejects(readCustodiedManagementConfig(join(root, 'link')));
    await link(file, join(root, 'hardlink'));
    await assert.rejects(readCustodiedManagementConfig(file));
    await unlink(join(root, 'hardlink'));
    await assert.rejects(readCustodiedManagementConfig(root));
    await assert.rejects(readCustodiedManagementConfig('relative.json'));
    await chmod(file, 0o600);
    await writeFile(file, 'x'.repeat(65537));
    await assert.rejects(readCustodiedManagementConfig(file));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('custodied structural gate rejects unsupported major before table reads and absent expected bytes before SQL', async () => {
  const queries: string[] = [];
  await assert.rejects(
    preflight(
      {
        transaction: async (callback) =>
          callback({
            exec: async () => {},
            query: async (sql) => {
              queries.push(sql);
              return { rows: [{ version: 180003 }] };
            },
          }),
      },
      'synthetic_owner',
    ),
  );
  assert.equal(queries.length, 1);
  assert.match(queries[0] ?? '', /server_version_num/u);
  let missingArtifactQueries = 0;
  await assert.rejects(
    validateStructure(
      {
        exec: async () => {},
        query: async () => {
          missingArtifactQueries++;
          return { rows: [] };
        },
      },
      'synthetic_owner',
      new URL('./absent-019.json', import.meta.url),
    ),
  );
  assert.equal(missingArtifactQueries, 0);
});
