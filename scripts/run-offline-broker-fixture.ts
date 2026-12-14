/** Offline disposable reference runner, never a service, independent authorizer or deployment. */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  createOfflineBroker,
  createSyntheticDestination,
} from '../src/broker/offline-operation.ts';
import {
  createOfflineBrokerFixture,
  syntheticBrokerPolicy,
  syntheticBrokerRequest,
} from './fixtures/offline-broker.ts';

const ids = [
  'exact-and-replay',
  'missing-intent',
  'revoked-identity',
  'revoked-intent',
  'explicit-deny',
  'request-count',
  'audit-failure',
  'uncertain-contact',
] as const;
const terminalEvidence: Record<
  (typeof ids)[number],
  { readonly states: readonly string[]; readonly auditActions: readonly string[] }
> = {
  'exact-and-replay': {
    states: ['completed'],
    auditActions: ['admitted', 'contact-intent', 'completed', 'denied'],
  },
  'missing-intent': { states: [], auditActions: ['denied'] },
  'revoked-identity': { states: [], auditActions: ['denied'] },
  'revoked-intent': { states: [], auditActions: ['denied'] },
  'explicit-deny': { states: [], auditActions: ['denied'] },
  'request-count': {
    states: ['completed'],
    auditActions: ['admitted', 'contact-intent', 'completed', 'denied'],
  },
  'audit-failure': { states: [], auditActions: [] },
  'uncertain-contact': {
    states: ['started'],
    auditActions: ['admitted', 'contact-intent', 'denied'],
  },
};
interface CaseEvidence {
  id: string;
  passed: boolean;
  statuses: number[];
  contacts: number;
  nonces: number;
  states: string[];
  auditActions: string[];
  counters: readonly { requests: number; liability: number; active: number }[];
}
async function absent(path: string) {
  try {
    await stat(path);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
}
async function run() {
  if (process.argv.length !== 2) throw new Error('Unsupported fixture arguments');
  process.umask(0o077);
  const root = await mkdtemp(join(tmpdir(), 'og-offline-broker-fixture-'));
  const cases = [];
  try {
    const sql = await readFile(
      new URL('../contracts/sql/offline-broker.sql', import.meta.url),
      'utf8',
    );
    for (const id of ids) {
      const directory = join(root, id);
      const initial = new PGlite(directory);
      try {
        await initial.exec(sql);
      } finally {
        await initial.close();
      }
      const f = await createOfflineBrokerFixture(directory);
      let row: CaseEvidence | undefined;
      try {
        const p = syntheticBrokerPolicy();
        const approved =
          id === 'revoked-identity'
            ? { ...p, revokedIdentities: ['identity-synthetic-vm'] }
            : id === 'revoked-intent'
              ? { ...p, revokedIntents: ['synthetic-nonce'] }
              : id === 'explicit-deny'
                ? {
                    ...p,
                    statements: [
                      ...p.statements,
                      {
                        effect: 'Deny',
                        actions: ['broker:Execute'],
                        resources: [p.route.inferenceProvider],
                      },
                    ],
                  }
                : id === 'request-count'
                  ? {
                      ...p,
                      bounds: {
                        ...p.bounds,
                        maxPrincipalRequests: 20,
                        maxCohortRequests: 20,
                        maxGlobalRequests: 1,
                      },
                    }
                  : p;
        await f.setPolicy(approved);
        if (id === 'audit-failure')
          await f.db.exec(
            "ALTER TABLE offline_broker_audit ADD CONSTRAINT fixture_reject CHECK(action <> 'admitted')",
          );
        const destination =
          id === 'uncertain-contact' ? createSyntheticDestination('uncertain') : f.destination;
        const broker = createOfflineBroker({ ...f.options, destination });
        const input = await f.tokens(
          'synthetic-nonce',
          'synthetic-vm',
          {},
          syntheticBrokerRequest,
          approved,
        );
        const first = await broker.execute(
          id === 'missing-intent' ? { ...input, intentToken: '' } : input,
        );
        const statuses = [first.status];
        if (id === 'exact-and-replay' || id === 'uncertain-contact')
          statuses.push((await broker.execute(input)).status);
        if (id === 'request-count')
          statuses.push(
            (
              await broker.execute(
                await f.tokens('second', 'synthetic-stolen', {}, syntheticBrokerRequest, approved),
              )
            ).status,
          );
        const expected =
          id === 'exact-and-replay' || id === 'request-count'
            ? [200, 403]
            : id === 'uncertain-contact'
              ? [503, 403]
              : id === 'audit-failure'
                ? [503]
                : [403];
        assert.deepEqual(statuses, expected);
        const contacts = destination.contacts();
        const expectedContacts = [
          'exact-and-replay',
          'request-count',
          'uncertain-contact',
        ].includes(id)
          ? 1
          : 0;
        assert.equal(contacts, expectedContacts);
        const nonces = await f.db.query<{ state: string }>(
          'SELECT state FROM offline_broker_nonces',
        );
        const audit = await f.db.query<{ action: string }>(
          'SELECT action FROM offline_broker_audit ORDER BY sequence',
        );
        assert.deepEqual(
          nonces.rows.map((nonce) => nonce.state),
          terminalEvidence[id].states,
        );
        assert.deepEqual(
          audit.rows.map((event) => event.action),
          terminalEvidence[id].auditActions,
        );
        const counters = await f.db.query<{ requests: number; liability: number; active: number }>(
          "SELECT requests,liability,active FROM offline_broker_counters WHERE scope='global'",
        );
        assert.equal(nonces.rows.length, expectedContacts);
        if (expectedContacts === 1) {
          assert.equal(counters.rows[0]?.requests, 1);
          assert.equal(counters.rows[0]?.liability, 2);
          assert.equal(counters.rows[0]?.active, id === 'uncertain-contact' ? 1 : 0);
          assert.deepEqual(
            audit.rows.slice(0, 2).map((event) => event.action),
            ['admitted', 'contact-intent'],
          );
        } else assert.equal(counters.rows.length, 0);
        row = {
          id,
          passed: true,
          statuses,
          contacts,
          nonces: nonces.rows.length,
          states: nonces.rows.map((nonce) => nonce.state),
          auditActions: audit.rows.map((event) => event.action),
          counters: counters.rows,
        };
      } finally {
        await f.db.close();
      }
      assert.ok(row);
      await rm(directory, { recursive: true, force: true });
      assert.equal(await absent(directory), true);
      cases.push({ ...row, teardown: { databaseClosed: true, privateStateRemoved: true } });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(await absent(root), true);
  return {
    version: 'offline-broker-fixture-v1',
    scope: 'single-process-pglite-fixed-fake',
    productionEnabled: false,
    cases,
    nativeGates: Array.from({ length: 17 }, (_, index) => ({
      id: `A${String(index + 1).padStart(2, '0')}`,
      status: 'NOT_RUN',
    })),
    teardown: { privateStateRemoved: true },
  };
}

// A reference-process watchdog, not a network/DB deadline or cooperative cancellation contract.
const watchdog = setTimeout(() => {
  process.stderr.write('Offline fixture deadline exceeded; caller cleanup required\n');
  process.exit(1);
}, 120000);
watchdog.unref();
try {
  const output = JSON.stringify(await run());
  if (Buffer.byteLength(output) > 16384) throw new Error('Fixture output limit');
  process.stdout.write(`${output}\n`);
} catch {
  process.stderr.write('Offline fixture unavailable\n');
  process.exitCode = 1;
} finally {
  clearTimeout(watchdog);
}
