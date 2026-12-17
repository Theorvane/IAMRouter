import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  createBuiltinManagementPortsFromEnv,
  parseBootstrapSignupConfig,
  parseProviderAccountsWriterConfig,
  parseRoutingWriterConfig,
  parseTokenWriterConfig,
} from '../src/gateway/builtin-management-bootstrap-config.ts';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createClientErrorResponse } from '../src/gateway/client-errors.ts';
import { parseGatewayServiceConfig } from '../src/gateway/gateway-service.ts';
import { runManagementService } from '../src/gateway/management-service.ts';
import { parseOfflineOwnedEnvironment } from '../src/gateway/offline-owned-launch.ts';
import { managementAuthMode } from '../src/gateway/private-management-service.ts';
import { renderManagementBoundaryView } from '../src/management/boundary-view.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import { applyPostgresMigrations } from '../src/storage/postgres-migrations.ts';

const validHash = 'a'.repeat(64);
const validToken = 'synthetic-bootstrap-token-0123456789abcdef';

test('parseGatewayServiceConfig supports IAMROUTER_* primary, OPENGRANTER_* fallback, and fail-closed precedence', () => {
  assert.deepEqual(
    parseGatewayServiceConfig({
      IAMROUTER_BOOTSTRAP_MODULE: '/etc/iamrouter/bootstrap.mjs',
      IAMROUTER_HOST: '127.0.0.2',
      IAMROUTER_PORT: '9080',
      IAMROUTER_SHUTDOWN_MS: '15000',
    }),
    {
      modulePath: '/etc/iamrouter/bootstrap.mjs',
      host: '127.0.0.2',
      port: 9080,
      shutdownMs: 15000,
    },
  );

  // Backward-compatible fallback to OPENGRANTER_*
  assert.deepEqual(
    parseGatewayServiceConfig({
      OPENGRANTER_BOOTSTRAP_MODULE: '/etc/opengranter/bootstrap.mjs',
      OPENGRANTER_HOST: '127.0.0.3',
      OPENGRANTER_PORT: '9081',
      OPENGRANTER_SHUTDOWN_MS: '20000',
    }),
    {
      modulePath: '/etc/opengranter/bootstrap.mjs',
      host: '127.0.0.3',
      port: 9081,
      shutdownMs: 20000,
    },
  );

  // IAMROUTER_* takes precedence over OPENGRANTER_*
  assert.deepEqual(
    parseGatewayServiceConfig({
      IAMROUTER_BOOTSTRAP_MODULE: '/etc/iamrouter/bootstrap.mjs',
      OPENGRANTER_BOOTSTRAP_MODULE: '/etc/opengranter/bootstrap.mjs',
      IAMROUTER_PORT: '8088',
      OPENGRANTER_PORT: '8089',
    }),
    {
      modulePath: '/etc/iamrouter/bootstrap.mjs',
      host: '127.0.0.1',
      port: 8088,
      shutdownMs: 30000,
    },
  );

  // Fail closed when primary IAMROUTER_BOOTSTRAP_MODULE is explicitly empty
  assert.throws(() =>
    parseGatewayServiceConfig({
      IAMROUTER_BOOTSTRAP_MODULE: '',
      OPENGRANTER_BOOTSTRAP_MODULE: '/etc/opengranter/bootstrap.mjs',
    }),
  );
});

test('management auth mode and bootstrap/writer configs support IAMROUTER_* primary with OPENGRANTER_* fallback', () => {
  assert.equal(managementAuthMode({ IAMROUTER_MANAGEMENT_AUTH_MODE: 'oidc' }), 'oidc');
  assert.equal(managementAuthMode({ OPENGRANTER_MANAGEMENT_AUTH_MODE: 'oidc' }), 'oidc');
  assert.equal(
    managementAuthMode({
      IAMROUTER_MANAGEMENT_AUTH_MODE: 'builtin',
      OPENGRANTER_MANAGEMENT_AUTH_MODE: 'oidc',
    }),
    'builtin',
  );

  const primaryTokenWriter = parseTokenWriterConfig({
    IAMROUTER_MANAGEMENT_TOKEN_WRITES: '1',
    IAMROUTER_MANAGEMENT_WRITER_PGUSER: 'iam_writer',
    IAMROUTER_MANAGEMENT_WRITER_PGPASSWORD: 'secret-value',
    IAMROUTER_MANAGEMENT_WRITER_PGHOST: '127.0.0.1',
  });
  assert.equal(primaryTokenWriter?.user, 'iam_writer');

  // Empty primary flag disables token writes even if legacy flag is set
  assert.equal(
    parseTokenWriterConfig({
      IAMROUTER_MANAGEMENT_TOKEN_WRITES: '',
      OPENGRANTER_MANAGEMENT_TOKEN_WRITES: '1',
      OPENGRANTER_MANAGEMENT_WRITER_PGUSER: 'legacy_writer',
      OPENGRANTER_MANAGEMENT_WRITER_PGPASSWORD: 'secret-value',
    }),
    undefined,
  );

  const primaryBootstrap = parseBootstrapSignupConfig({
    IAMROUTER_MANAGEMENT_BOOTSTRAP_SIGNUP: '1',
    IAMROUTER_MANAGEMENT_BOOTSTRAP_TOKEN: validToken,
    IAMROUTER_MANAGEMENT_BOOTSTRAP_PGUSER: 'iam_bootstrap',
    IAMROUTER_MANAGEMENT_BOOTSTRAP_PGPASSWORD: 'secret-value',
  });
  assert.equal(primaryBootstrap?.pgConfig.user, 'iam_bootstrap');

  const primaryRouting = parseRoutingWriterConfig({
    IAMROUTER_MANAGEMENT_ROUTING_WRITES: '1',
    IAMROUTER_MANAGEMENT_ROUTING_WRITER_PGUSER: 'iam_routing_writer',
    IAMROUTER_MANAGEMENT_ROUTING_WRITER_PGPASSWORD: 'secret-value',
    IAMROUTER_MANAGEMENT_APPROVED_REGISTRY_FILE: '/etc/iamrouter/approved-registry.json',
  });
  assert.equal(primaryRouting?.approvedRegistryFile, '/etc/iamrouter/approved-registry.json');

  const primaryProviders = parseProviderAccountsWriterConfig({
    IAMROUTER_MANAGEMENT_PROVIDER_ACCOUNTS: '1',
    IAMROUTER_MANAGEMENT_PROVIDER_WRITER_PGUSER: 'iam_provider_writer',
    IAMROUTER_MANAGEMENT_PROVIDER_WRITER_PGPASSWORD: 'secret-value',
    IAMROUTER_MANAGEMENT_PROVIDER_WRAPPING_KEY_FILE: '/etc/iamrouter/wrapping-key.json',
  });
  assert.equal(primaryProviders?.wrappingKeyFile, '/etc/iamrouter/wrapping-key.json');

  const ports = createBuiltinManagementPortsFromEnv({
    IAMROUTER_MANAGEMENT_ORIGIN: 'https://manage.iamrouter.example',
  });
  assert.equal(ports.origin, 'https://manage.iamrouter.example');
});

test('runManagementService reads IAMROUTER_MANAGEMENT_* primary variables', async () => {
  const reports: string[] = [];
  const exits: number[] = [];
  const signals = new EventEmitter();
  await runManagementService({
    env: {
      IAMROUTER_MANAGEMENT_BOOTSTRAP_MODULE: '/etc/iamrouter/management.mjs',
      IAMROUTER_MANAGEMENT_HOST: '127.0.0.1',
      IAMROUTER_MANAGEMENT_PORT: '8085',
      IAMROUTER_MANAGEMENT_SHUTDOWN_MS: '5000',
    },
    signals,
    report: (m) => {
      reports.push(m);
      if (m === 'Gateway listening') signals.emit('SIGTERM');
    },
    exit: (c) => exits.push(c),
    loadModule: async () => ({
      createManagementPorts: () => ({
        openConnection: () => {
          throw new Error('unused');
        },
        issuer: 'https://issuer.example',
        audience: 'urn:iamrouter:management',
        jwks: { keys: [] },
      }),
    }),
    start: async (ports) => {
      assert.equal(ports.port, 8085);
      return { close: async () => {} };
    },
  });
  assert.deepEqual(reports, ['Gateway listening']);
  assert.deepEqual(exits, [0]);
});

test('parseOfflineOwnedEnvironment accepts IAMROUTER_* primary, OPENGRANTER_* fallback, and rejects dual-prefix conflict', () => {
  const basePg = {
    PGHOST: '127.0.0.1',
    PGPORT: '5432',
    PGDATABASE: 'postgres',
    PGUSER: `ogop_${'b'.repeat(32)}`,
    PGPASSWORD: validHash,
  };
  const primary = parseOfflineOwnedEnvironment({
    ...basePg,
    IAMROUTER_OWNED_FACTORY: '/app/scripts/owned-factory.ts',
    IAMROUTER_OWNED_FACTORY_SHA256: validHash,
    IAMROUTER_OFFLINE_BUNDLE_SHA256: validHash,
    IAMROUTER_TARGET_SYSTEM: '123456789',
    IAMROUTER_TARGET_OID: '16384',
    IAMROUTER_OWNED_FEATURE: 'enabled',
    IAMROUTER_SUPERVISED_FORWARD_PORT: '18081',
  });
  assert.equal(primary.factoryModule, '/app/scripts/owned-factory.ts');
  assert.equal(primary.feature, 'enabled');

  const legacy = parseOfflineOwnedEnvironment({
    ...basePg,
    OPENGRANTER_OWNED_FACTORY: '/app/scripts/owned-factory.ts',
    OPENGRANTER_OWNED_FACTORY_SHA256: validHash,
    OPENGRANTER_OFFLINE_BUNDLE_SHA256: validHash,
    OPENGRANTER_TARGET_SYSTEM: '123456789',
    OPENGRANTER_TARGET_OID: '16384',
    OPENGRANTER_OWNED_FEATURE: 'disabled',
  });
  assert.equal(legacy.feature, 'disabled');

  // Conflicting dual-prefix key fails closed
  assert.throws(() =>
    parseOfflineOwnedEnvironment({
      ...basePg,
      IAMROUTER_OWNED_FACTORY: '/app/scripts/owned-factory.ts',
      OPENGRANTER_OWNED_FACTORY: '/app/scripts/owned-factory.ts',
      IAMROUTER_OWNED_FACTORY_SHA256: validHash,
      IAMROUTER_OFFLINE_BUNDLE_SHA256: validHash,
      IAMROUTER_TARGET_SYSTEM: '123456789',
      IAMROUTER_TARGET_OID: '16384',
      IAMROUTER_OWNED_FEATURE: 'enabled',
    }),
  );

  // Unknown IAMROUTER_* key fails closed
  assert.throws(() =>
    parseOfflineOwnedEnvironment({
      ...basePg,
      IAMROUTER_OWNED_FACTORY: '/app/scripts/owned-factory.ts',
      IAMROUTER_OWNED_FACTORY_SHA256: validHash,
      IAMROUTER_OFFLINE_BUNDLE_SHA256: validHash,
      IAMROUTER_TARGET_SYSTEM: '123456789',
      IAMROUTER_TARGET_OID: '16384',
      IAMROUTER_OWNED_FEATURE: 'enabled',
      IAMROUTER_UNSUPPORTED_KEY: '1',
    }),
  );
});

test('built-in management HTTP accepts x-iamrouter-management (primary) and x-opengranter-management (fallback), rejecting invalid values', async () => {
  const origin = 'https://management.iamrouter.test';
  const db = new PGlite();
  try {
    const connection = {
      query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
      transaction: <T>(
        callback: (tx: {
          readonly exec: (sql: string) => Promise<unknown>;
          readonly query: (
            sql: string,
            params: readonly unknown[],
          ) => Promise<{ readonly rows: readonly unknown[] }>;
        }) => Promise<T>,
      ) =>
        db.transaction((tx) =>
          callback({
            exec: (sql) => tx.exec(sql),
            query: (sql, params) => tx.query(sql, [...params]),
          }),
        ),
      close: () => db.close(),
    };
    await applyPostgresMigrations(connection, await loadPostgresMigrationSources(), Date.now);
    const handler = createBuiltinManagementHandler({
      origin,
      client: {
        query: (sql, params) => db.query(sql, [...params]),
      },
      now: () => 1_700_000_000_000,
      monotonic: () => 1_700_000_000_000,
    });

    const makeReq = (headers: Record<string, string>) =>
      handler(
        new Request(`${origin}/management/auth/bootstrap`, {
          method: 'GET',
          headers: {
            host: new URL(origin).host,
            'sec-fetch-site': 'same-origin',
            'sec-fetch-mode': 'same-origin',
            'sec-fetch-dest': 'empty',
            accept: 'application/json',
            ...headers,
          },
        }),
      );

    assert.equal((await makeReq({ 'x-iamrouter-management': '1' })).status, 200);
    assert.equal((await makeReq({ 'x-opengranter-management': '1' })).status, 200);
    assert.equal((await makeReq({})).status, 403);
    assert.equal((await makeReq({ 'x-iamrouter-management': '0' })).status, 403);
    assert.equal(
      (await makeReq({ 'x-iamrouter-management': '0', 'x-opengranter-management': '1' })).status,
      403,
    );
  } finally {
    await db.close();
  }
});

test('OpenRouter error metadata uses iamrouter_code and UI/systemd branding uses IAMRouter', async () => {
  const response = createClientErrorResponse(403, 'forbidden', 'req-1', 'openrouter');
  assert.deepEqual(await response.json(), {
    error: {
      code: 403,
      message: 'Access is denied.',
      metadata: { iamrouter_code: 'forbidden', error_type: 'permission_denied' },
    },
    request_id: 'req-1',
  });

  assert.match(renderManagementBoundaryView('loading'), /<title>IAMRouter management<\/title>/u);

  const unit = await readFile(
    new URL('../deploy/systemd/iamrouter.service', import.meta.url),
    'utf8',
  );
  assert.match(unit, /Description=IAMRouter gateway/u);
  assert.match(unit, /Environment=IAMROUTER_BOOTSTRAP_MODULE=\/etc\/iamrouter\/bootstrap\.mjs/u);
});
