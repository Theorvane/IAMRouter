import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  createBuiltinManagementPortsFromEnv,
  parseTokenWriterConfig,
} from '../src/gateway/builtin-management-bootstrap-config.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { runPrivateManagementService } from '../src/gateway/private-management-service.ts';

const origin = 'https://management.synthetic.test';
const writer = {
  IAMROUTER_MANAGEMENT_WRITER_PGUSER: 'og_management_writer',
  IAMROUTER_MANAGEMENT_WRITER_PGPASSWORD: 'synthetic-writer-password',
};

function connection(counter: { opened: number; closed: number; queries: string[] }) {
  counter.opened++;
  return {
    query: async (sql: string) => {
      counter.queries.push(sql);
      return { rows: [] };
    },
    transaction: async () => {
      throw new Error('No provisioning');
    },
    close: async () => {
      counter.closed++;
    },
  };
}

test('token writer configuration is disabled by default and fails closed when partial', () => {
  assert.equal(parseTokenWriterConfig({}), undefined);
  assert.equal(parseTokenWriterConfig({ IAMROUTER_MANAGEMENT_TOKEN_WRITES: '' }), undefined);
  for (const flag of ['0', 'true', ' 1'])
    assert.throws(() =>
      parseTokenWriterConfig({ IAMROUTER_MANAGEMENT_TOKEN_WRITES: flag, ...writer }),
    );
  assert.throws(() => parseTokenWriterConfig({ IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1' }));
  assert.throws(() =>
    parseTokenWriterConfig({
      IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1',
      IAMROUTER_MANAGEMENT_WRITER_PGUSER: 'og_management_writer',
    }),
  );
  assert.throws(() =>
    parseTokenWriterConfig({
      IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1',
      ...writer,
      IAMROUTER_MANAGEMENT_WRITER_PGPORT: 'not-a-port',
    }),
  );
  const parsed = parseTokenWriterConfig({
    IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1',
    ...writer,
    IAMROUTER_MANAGEMENT_WRITER_PGHOST: '/run/postgresql',
    IAMROUTER_MANAGEMENT_WRITER_PGPORT: '5432',
  });
  assert.deepEqual(parsed, {
    user: 'og_management_writer',
    password: 'synthetic-writer-password',
    max: 2,
    host: '/run/postgresql',
    port: 5432,
  });
  const ports = createBuiltinManagementPortsFromEnv({
    IAMROUTER_MANAGEMENT_ORIGIN: origin,
    IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1',
    ...writer,
  });
  assert.equal(typeof ports.tokenWrites?.openConnection, 'function');
  assert.equal(
    Object.hasOwn(
      createBuiltinManagementPortsFromEnv({ IAMROUTER_MANAGEMENT_ORIGIN: origin }),
      'tokenWrites',
    ),
    false,
  );
});

test('runtime opens, probes and closes writer connections and rejects malformed writer ports first', async () => {
  const runtime = { opened: 0, closed: 0, queries: [] as string[] };
  const tokens = { opened: 0, closed: 0, queries: [] as string[] };
  const routing = { opened: 0, closed: 0, queries: [] as string[] };
  const base = {
    origin,
    host: '127.0.0.1',
    port: 0,
    now: Date.now,
    openConnection: () => connection(runtime),
  };
  await assert.rejects(
    startBuiltinManagementRuntime({
      ...base,
      tokenWrites: { openConnection: 'not-a-function' } as never,
    }),
  );
  await assert.rejects(
    startBuiltinManagementRuntime({
      ...base,
      routingWrites: { openConnection: () => connection(routing) } as never,
    }),
  );
  assert.equal(runtime.opened, 0);
  const started = await startBuiltinManagementRuntime({
    ...base,
    tokenWrites: { openConnection: () => connection(tokens) },
    routingWrites: {
      openConnection: () => connection(routing),
      loadRegistry: async () => ({ version: 'v1', providers: [], mappings: [] }),
    },
  });
  assert.equal(tokens.opened, 1);
  assert.equal(routing.opened, 1);
  assert.ok(tokens.queries.some((sql) => sql.includes('token_management_decisions')));
  assert.ok(routing.queries.some((sql) => sql.includes('owned_configuration_audit')));
  await started.close();
  assert.deepEqual([runtime.closed, tokens.closed, routing.closed], [1, 1, 1]);
});

test('routing quality enforcement env switch defaults off, accepts exact true, and ignores invalid values', () => {
  const envs: readonly [Record<string, string>, boolean][] = [
    [{ IAMROUTER_MANAGEMENT_ORIGIN: origin }, false],
    [
      { IAMROUTER_MANAGEMENT_ORIGIN: origin, IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: '' },
      false,
    ],
    [
      {
        IAMROUTER_MANAGEMENT_ORIGIN: origin,
        IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: 'false',
      },
      false,
    ],
    [
      { IAMROUTER_MANAGEMENT_ORIGIN: origin, IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: '1' },
      false,
    ],
    [
      {
        IAMROUTER_MANAGEMENT_ORIGIN: origin,
        IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: 'TRUE',
      },
      false,
    ],
    [
      {
        IAMROUTER_MANAGEMENT_ORIGIN: origin,
        IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: ' true ',
      },
      false,
    ],
    [
      {
        IAMROUTER_MANAGEMENT_ORIGIN: origin,
        IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: 'yes',
      },
      false,
    ],
    [
      {
        IAMROUTER_MANAGEMENT_ORIGIN: origin,
        IAMROUTER_ROUTING_QUALITY_ENFORCEMENT_ENABLED: 'true',
      },
      true,
    ],
  ];
  for (const [env, expected] of envs) {
    const ports = createBuiltinManagementPortsFromEnv(env);
    assert.equal(ports.routingQualityEnforcementEnabled, expected, JSON.stringify(env));
  }
});

test('builtin management runtime rejects non-boolean routing quality enforcement flag before opening connections', async () => {
  let opened = 0;
  const counter = { opened: 0, closed: 0, queries: [] as string[] };
  await assert.rejects(
    startBuiltinManagementRuntime({
      origin,
      host: '127.0.0.1',
      port: 0,
      now: Date.now,
      openConnection: () => {
        opened++;
        return connection(counter);
      },
      routingQualityEnforcementEnabled: 'true' as never,
    }),
    /Invalid management routing quality/,
  );
  assert.equal(opened, 0);
});

test('private launcher rejects malformed writer ports before opening any connection', async () => {
  let opened = 0;
  const exits: number[] = [];
  await runPrivateManagementService({
    env: {
      IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE: '/trusted/synthetic-bootstrap.ts',
      IAMROUTER_MANAGEMENT_PORT: '49182',
    },
    signals: new EventEmitter(),
    report: () => {},
    exit: (code) => {
      exits.push(code);
    },
    loadModule: async () => ({
      createBuiltinManagementPorts: () => ({
        origin,
        openConnection: () => {
          opened++;
          return connection({ opened: 0, closed: 0, queries: [] });
        },
        tokenWrites: { openConnection: 42 },
      }),
    }),
  });
  assert.equal(opened, 0);
  assert.deepEqual(exits, [1]);
});
