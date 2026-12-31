import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createPostgresTokenManagementAuditStore } from '../src/audit/postgres-token-management.ts';
import { createBuiltinManagementOperations } from '../src/gateway/builtin-management-operations.ts';
import {
  CredentialDetailUnavailable,
  CredentialHistoryUnavailable,
  createPostgresProxyCredentialDetail,
  createPostgresProxyCredentialHistory,
} from '../src/gateway/postgres-proxy-credential-metadata.ts';
import {
  type CredentialSqlClient,
  createPostgresProxyCredentialStore,
} from '../src/gateway/postgres-proxy-credentials.ts';
import { createPostgresSsoTokenManagementService } from '../src/gateway/postgres-sso-token-management-service.ts';
import { createPostgresTokenManagementService } from '../src/gateway/postgres-token-management-service.ts';
import { createProxyTokenService } from '../src/gateway/proxy-tokens.ts';
import { createSsoManagementHandler } from '../src/gateway/sso-management-http.ts';
import { loadPostgresMigrationSources } from '../src/storage/postgres-migration-sources.ts';
import {
  applyPostgresMigrations,
  type MigrationConnection,
} from '../src/storage/postgres-migrations.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

const day = 86_400_000;
const unavailable = { name: 'TokenManagementUnavailable', message: 'Token management unavailable' };
const invalidInput = {
  name: 'InvalidTokenManagementInput',
  message: 'Invalid token management input',
};
const invalidLifetime = {
  name: 'InvalidTokenManagementLifetime',
  message: 'Invalid token management lifetime',
};
const denied = { name: 'TokenManagementDenied', message: 'Token management denied' };

function connectionFor(db: PGlite): MigrationConnection {
  return {
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };
}

test('fresh and 022-to-023 upgrade add explicit never-expires and audited lifetime mode', async () => {
  const db = new PGlite();
  try {
    const sources = await loadPostgresMigrationSources();
    await applyPostgresMigrations(
      connectionFor(db),
      sources.filter((source) => source.version <= '022'),
      () => 1000,
    );
    await db.query(
      `INSERT INTO proxy_credentials
         (credential_id, principal_id, token_digest, created_at_ms, expires_at_ms)
       VALUES ($1, $2, $3, $4, $5)`,
      ['historical', 'alice', 'a'.repeat(64), 100, 300],
    );
    await db.query(
      `INSERT INTO token_management_decisions
         (occurred_at_ms, operation, outcome, request_id, actor_id, target_principal_id, policy_versions)
       VALUES (100, 'issue', 'allowed', 'historical-request', 'admin', 'alice', '[]'::jsonb)`,
      [],
    );
    assert.deepEqual(await applyPostgresMigrations(connectionFor(db), sources, () => 2000), [
      '023',
    ]);
    const row = (
      await db.query<{ expires_at_ms: string; never_expires: boolean }>(
        'SELECT expires_at_ms::text, never_expires FROM proxy_credentials WHERE credential_id=$1',
        ['historical'],
      )
    ).rows[0];
    assert.deepEqual(row, { expires_at_ms: '300', never_expires: false });
    assert.deepEqual(
      (
        await db.query<{ lifetime_mode: string | null }>(
          'SELECT lifetime_mode FROM token_management_decisions',
        )
      ).rows,
      [{ lifetime_mode: null }],
    );
    await db.query(
      `INSERT INTO proxy_credentials
         (credential_id, principal_id, token_digest, created_at_ms, expires_at_ms, never_expires)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      ['indefinite', 'alice', 'b'.repeat(64), 100, null, true],
    );
    for (const [expiresAt, neverExpires] of [
      [null, false],
      [300, true],
      [100, false],
      [99, false],
    ] as const) {
      await assert.rejects(
        db.query(
          `INSERT INTO proxy_credentials
             (credential_id, principal_id, token_digest, created_at_ms, expires_at_ms, never_expires)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            `bad-${String(expiresAt)}-${String(neverExpires)}`,
            'alice',
            'c'.repeat(64),
            100,
            expiresAt,
            neverExpires,
          ],
        ),
      );
    }
    await assert.rejects(
      db.query(
        `INSERT INTO token_management_decisions
           (occurred_at_ms, operation, outcome, request_id, actor_id, target_principal_id, lifetime_mode, policy_versions)
         VALUES (100, 'issue', 'allowed', 'bad', 'admin', 'alice', 'permanent', '[]'::jsonb)`,
        [],
      ),
    );
    for (const mode of ['finite', 'never', null] as const) {
      await db.query(
        `INSERT INTO token_management_decisions
           (occurred_at_ms, operation, outcome, request_id, actor_id, target_principal_id, lifetime_mode, policy_versions)
         VALUES (100, 'issue', 'allowed', $1, 'admin', 'alice', $2, '[]'::jsonb)`,
        [`valid-${String(mode)}`, mode],
      );
    }
  } finally {
    await db.close();
  }
});

async function serviceFixture() {
  const db = new PGlite();
  await applyPgliteTestMigrations(db);
  await db.exec(`
    INSERT INTO iam_principals VALUES ('admin', 'human', true), ('self', 'human', true), ('human-owner', 'human', true), ('service-owner', 'service', true), ('denied', 'human', true);
    INSERT INTO iam_policies VALUES
      ('admin-manage', 'v1', '[{"effect":"Allow","actions":["iam:Manage"],"resources":["principal:*"]}]'),
      ('self-manage', 'v1', '[{"effect":"Allow","actions":["token:ManageSelf"],"resources":["arn:iamrouter::user/self"]}]'),
      ('deny-all', 'v1', '[{"effect":"Deny","actions":["iam:Manage"],"resources":["principal:*"]}]');
    INSERT INTO iam_principal_policies VALUES ('admin', 'admin-manage'), ('self', 'self-manage'), ('denied', 'deny-all');
  `);
  let now = 1_000_000;
  const client: CredentialSqlClient = {
    query: (sql, params) => db.query(sql, [...params]),
  };
  const service = createPostgresTokenManagementService({ client, now: () => now });
  const tokens = createProxyTokenService({
    store: createPostgresProxyCredentialStore(client),
    now: () => now,
  });
  const decisions = async () =>
    (
      await db.query<Record<string, unknown>>(
        'SELECT operation, outcome, actor_id, target_principal_id, lifetime_mode FROM token_management_decisions ORDER BY event_id',
      )
    ).rows;
  return {
    db,
    client,
    service,
    tokens,
    decisions,
    setNow: (value: number) => {
      now = value;
    },
  };
}

test('admin and self-service may issue never tokens with lifetime_mode audited on allow and deny', async () => {
  const f = await serviceFixture();
  try {
    const adminNever = await f.service.issue({
      authenticatedActorId: 'admin',
      requestId: 'admin-never',
      principalId: 'human-owner',
      expiresAt: 'never',
    });
    assert.match(adminNever.token, /^og1_/u);
    assert.equal((await f.tokens.verifyCredential(adminNever.token))?.principalId, 'human-owner');
    f.setNow(9_999_999_999_999);
    assert.equal((await f.tokens.verifyCredential(adminNever.token))?.principalId, 'human-owner');
    const selfNever = await f.service.issue({
      authenticatedActorId: 'self',
      requestId: 'self-never',
      principalId: 'self',
      expiresAt: 'never',
    });
    assert.equal((await f.tokens.verifyCredential(selfNever.token))?.principalId, 'self');
    const rows = await f.db.query<{
      credential_id: string;
      expires_at_ms: string | null;
      never_expires: boolean;
    }>(
      'SELECT credential_id, expires_at_ms::text, never_expires FROM proxy_credentials ORDER BY credential_id',
    );
    assert.equal(rows.rows.length, 2);
    for (const row of rows.rows) {
      assert.equal(row.expires_at_ms, null);
      assert.equal(row.never_expires, true);
    }
    await assert.rejects(
      f.service.issue({
        authenticatedActorId: 'denied',
        requestId: 'denied-never',
        principalId: 'human-owner',
        expiresAt: 'never',
      }),
      denied,
    );
    await assert.rejects(
      f.service.issue({
        authenticatedActorId: 'self',
        requestId: 'self-other-never',
        principalId: 'human-owner',
        expiresAt: 'never',
      }),
      denied,
    );
    assert.deepEqual(await f.decisions(), [
      {
        operation: 'issue',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: 'never',
      },
      {
        operation: 'issue',
        outcome: 'allowed',
        actor_id: 'self',
        target_principal_id: 'self',
        lifetime_mode: 'never',
      },
      {
        operation: 'issue',
        outcome: 'denied',
        actor_id: 'denied',
        target_principal_id: 'human-owner',
        lifetime_mode: 'never',
      },
      {
        operation: 'issue',
        outcome: 'denied',
        actor_id: 'self',
        target_principal_id: 'human-owner',
        lifetime_mode: 'never',
      },
    ]);
    // Finite issuance/revoke retain finite/null lifetime_mode.
    f.setNow(1_000_000);
    const finite = await f.service.issue({
      authenticatedActorId: 'admin',
      requestId: 'finite',
      principalId: 'human-owner',
      expiresAt: 1_000_000 + day,
    });
    assert.equal(
      await f.service.revoke({
        authenticatedActorId: 'admin',
        requestId: 'revoke-finite',
        credentialId: finite.credentialId,
      }),
      true,
    );
    // Immediate and repeated revocation of an indefinite token remain id-only.
    assert.equal(
      await f.service.revoke({
        authenticatedActorId: 'admin',
        requestId: 'revoke-never-1',
        credentialId: adminNever.credentialId,
      }),
      true,
    );
    assert.equal(await f.tokens.verifyCredential(adminNever.token), undefined);
    assert.equal(
      await f.service.revoke({
        authenticatedActorId: 'admin',
        requestId: 'revoke-never-2',
        credentialId: adminNever.credentialId,
      }),
      false,
    );
    const allDecisions = await f.decisions();
    assert.deepEqual(allDecisions.slice(-4), [
      {
        operation: 'issue',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: 'finite',
      },
      {
        operation: 'revoke',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: null,
      },
      {
        operation: 'revoke',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: null,
      },
      {
        operation: 'revoke',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: null,
      },
    ]);
  } finally {
    await f.db.close();
  }
});

test('explicit Deny takes precedence for self never issuance and invalid values reject before SQL', async () => {
  const f = await serviceFixture();
  try {
    await f.db.exec(`
      INSERT INTO iam_policies VALUES ('self-deny', 'v1', '[{"effect":"Deny","actions":["iam:Manage"],"resources":["principal:self"]}]');
      INSERT INTO iam_principal_policies VALUES ('self', 'self-deny');
    `);
    await assert.rejects(
      f.service.issue({
        authenticatedActorId: 'self',
        requestId: 'self-denied',
        principalId: 'self',
        expiresAt: 'never',
      }),
      denied,
    );
    assert.deepEqual(await f.decisions(), [
      {
        operation: 'issue',
        outcome: 'denied',
        actor_id: 'self',
        target_principal_id: 'self',
        lifetime_mode: 'never',
      },
    ]);
    for (const expiresAt of [
      undefined,
      null,
      '100',
      'Never',
      'never ',
      '',
      true,
      1.5,
      -1,
    ] as const) {
      await assert.rejects(
        f.service.issue({
          authenticatedActorId: 'admin',
          requestId: `invalid-${String(expiresAt)}`,
          principalId: 'human-owner',
          expiresAt: expiresAt as never,
        }),
        invalidInput,
      );
    }
    assert.equal((await f.db.query('SELECT * FROM proxy_credentials')).rows.length, 0);
    // Zero is not a permanent sentinel: it remains an expired finite lifetime.
    await assert.rejects(
      f.service.issue({
        authenticatedActorId: 'admin',
        requestId: 'zero-sentinel',
        principalId: 'human-owner',
        expiresAt: 0,
      }),
      invalidLifetime,
    );
    assert.equal((await f.db.query('SELECT * FROM proxy_credentials')).rows.length, 0);
    assert.equal((await f.decisions()).at(-1)?.lifetime_mode, 'finite');
  } finally {
    await f.db.close();
  }
});

test('missing target, non-array rows and query rejection wrapping InvalidTokenManagementInput stay unavailable', async () => {
  const f = await serviceFixture();
  try {
    const missing = createPostgresTokenManagementService({
      now: () => 1000,
      client: f.client,
    });
    await assert.rejects(
      missing.issue({
        authenticatedActorId: 'admin',
        requestId: 'missing-owner',
        principalId: 'missing-principal',
        expiresAt: 'never',
      }),
      invalidInput,
    );
    const ownerQuery = (sql: string) =>
      sql.startsWith('SELECT principal_id, kind FROM iam_principals');
    for (const rows of [{ length: 0 }, null, 'not-an-array'] as const) {
      const service = createPostgresTokenManagementService({
        now: () => 1000,
        client: {
          query: (sql, params) =>
            ownerQuery(sql)
              ? Promise.resolve({ rows } as unknown as { rows: readonly unknown[] })
              : f.client.query(sql, params),
        },
      });
      await assert.rejects(
        service.issue({
          authenticatedActorId: 'admin',
          requestId: 'malformed-rows',
          principalId: 'human-owner',
          expiresAt: 'never',
        }),
        unavailable,
      );
    }
    const rejected = createPostgresTokenManagementService({
      now: () => 1000,
      client: {
        query: (sql, params) =>
          ownerQuery(sql)
            ? Promise.reject(new InvalidTokenManagementInputError())
            : f.client.query(sql, params),
      },
    });
    await assert.rejects(
      rejected.issue({
        authenticatedActorId: 'admin',
        requestId: 'rejected-owner',
        principalId: 'human-owner',
        expiresAt: 'never',
      }),
      unavailable,
    );
    // An allowed decision is recorded but no credential is minted.
    assert.equal((await f.db.query('SELECT * FROM proxy_credentials')).rows.length, 0);
    assert.deepEqual((await f.decisions()).slice(-1), [
      {
        operation: 'issue',
        outcome: 'allowed',
        actor_id: 'admin',
        target_principal_id: 'human-owner',
        lifetime_mode: 'never',
      },
    ]);
  } finally {
    await f.db.close();
  }
});
class InvalidTokenManagementInputError extends Error {
  constructor() {
    super('Invalid token management input');
    this.name = 'InvalidTokenManagementInput';
  }
}

test('built-in issue/list/revoke expose null only for explicit never rows and refresh safely', async () => {
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    await db.exec(`
      INSERT INTO iam_principals VALUES ('admin', 'human', true), ('self', 'human', true), ('target', 'service', true);
      INSERT INTO iam_policies VALUES
        ('admin-manage', 'v1', '[{"effect":"Allow","actions":["iam:Manage"],"resources":["principal:*"]}]'),
        ('self-manage', 'v1', '[{"effect":"Allow","actions":["token:ManageSelf"],"resources":["arn:iamrouter::user/self"]}]');
      INSERT INTO iam_principal_policies VALUES ('admin', 'admin-manage'), ('self', 'self-manage');
    `);
    const connection = connectionFor(db);
    const client = {
      query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    };
    const now = 1_000_000;
    const operations = createBuiltinManagementOperations({
      client: client as never,
      now: () => now,
      connection,
      tokenWrites: { connection },
    });
    const adminActor = {
      id: 'admin',
      statements: [
        { effect: 'Allow' as const, actions: ['iam:Manage'], resources: ['principal:*'] },
      ],
      policyVersions: [{ id: 'admin-manage', version: 'v1' }],
    };
    const issued = await operations.issue('admin', 'builtin-never', {
      principalId: 'target',
      expiresAt: 'never',
    });
    assert.equal(issued.kind, 'json');
    if (issued.kind !== 'json') throw new Error('unreachable');
    assert.equal(issued.status, 201);
    assert.deepEqual(Object.keys(issued.body as object).sort(), ['credentialId', 'token']);
    const credentialId = (issued.body as { credentialId: string }).credentialId;
    const token = (issued.body as { token: string }).token;
    const tokens = createProxyTokenService({
      store: createPostgresProxyCredentialStore(client),
      now: () => now,
    });
    assert.equal((await tokens.verifyCredential(token))?.principalId, 'target');
    const list = await operations.listTokens(adminActor, 'list-never');
    assert.equal(list.kind, 'json');
    if (list.kind !== 'json') throw new Error('unreachable');
    const data = (list.body as { data: Array<Record<string, unknown>> }).data;
    assert.equal(data.length, 1);
    assert.equal(data[0]?.expiresAt, null);
    assert.equal(data[0]?.status, 'active');
    for (const input of [
      null,
      {},
      { principalId: 'target' },
      { principalId: 'target', expiresAt: null },
      { principalId: 'target', expiresAt: '100' },
      { principalId: 'target', expiresAt: 'Never' },
      { principalId: 'target', expiresAt: 'never ' },
      { principalId: 'target', expiresAt: true },
      { principalId: 'target', expiresAt: 'never', extra: 1 },
    ]) {
      const rejected = await operations.issue('admin', 'builtin-invalid', input);
      assert.equal(rejected.kind, 'error');
      if (rejected.kind === 'error') assert.equal(rejected.status, 400);
    }
    const zero = await operations.issue('admin', 'builtin-zero', {
      principalId: 'target',
      expiresAt: 0,
    });
    assert.equal(zero.kind, 'error');
    if (zero.kind === 'error') assert.equal(zero.status, 400);
    assert.deepEqual(
      (await db.query('SELECT COUNT(*)::int AS count FROM proxy_credentials')).rows[0],
      { count: 1 },
    );
    const selfIssued = await operations.issue('self', 'builtin-self-never', {
      principalId: 'self',
      expiresAt: 'never',
    });
    assert.equal(selfIssued.kind, 'json');
    if (selfIssued.kind === 'json') assert.equal(selfIssued.status, 201);
    const revoked = await operations.revoke('admin', 'builtin-revoke', { credentialId });
    assert.equal(revoked.kind, 'json');
    if (revoked.kind === 'json') assert.deepEqual(revoked.body, { revoked: true });
    const again = await operations.revoke('admin', 'builtin-revoke-again', { credentialId });
    assert.equal(again.kind, 'json');
    if (again.kind === 'json') assert.deepEqual(again.body, { revoked: false });
    assert.equal(await tokens.verifyCredential(token), undefined);
    const after = await operations.listTokens(adminActor, 'list-after');
    if (after.kind !== 'json') throw new Error('unreachable');
    const rows = (after.body as { data: Array<Record<string, unknown>> }).data;
    assert.equal(rows.find((row) => row.credentialId === credentialId)?.status, 'revoked');
  } finally {
    await db.close();
  }
});

test('list API rejects malformed rows and distinguishes finite expiry from explicit null', async () => {
  const actor = {
    id: 'admin',
    statements: [{ effect: 'Allow' as const, actions: ['iam:Manage'], resources: ['principal:*'] }],
    policyVersions: [{ id: 'p', version: 'v1' }],
  };
  const row = (extra: Record<string, unknown> = {}) => ({
    credential_id: 'cred',
    principal_id: 'owner',
    created_at_ms: '100',
    expires_at_ms: null,
    never_expires: true,
    revoked_at_ms: null,
    ...extra,
  });
  const operationsFor = (rows: readonly unknown[]) =>
    createBuiltinManagementOperations({
      client: {
        query: async () => ({ rows }),
      } as never,
      now: () => 200,
      connection: {} as MigrationConnection,
    });
  const active = await operationsFor([row()]).listTokens(actor, 'active');
  assert.equal(active.kind, 'json');
  if (active.kind === 'json') {
    assert.equal(
      (active.body as { data: Array<Record<string, unknown>> }).data[0]?.expiresAt,
      null,
    );
    assert.equal(
      (active.body as { data: Array<Record<string, unknown>> }).data[0]?.status,
      'active',
    );
  }
  const statuses = await operationsFor([
    row({ credential_id: 'revoked', revoked_at_ms: '150' }),
    row({ credential_id: 'expired', expires_at_ms: '150', never_expires: false }),
    row({ credential_id: 'finite', expires_at_ms: '300', never_expires: false }),
  ]).listTokens(actor, 'statuses');
  assert.equal(statuses.kind, 'json');
  if (statuses.kind === 'json') {
    assert.deepEqual(
      (statuses.body as { data: Array<Record<string, unknown>> }).data.map((entry) => ({
        id: entry.credentialId,
        expiresAt: entry.expiresAt,
        status: entry.status,
      })),
      [
        { id: 'revoked', expiresAt: null, status: 'revoked' },
        { id: 'expired', expiresAt: 150, status: 'expired' },
        { id: 'finite', expiresAt: 300, status: 'active' },
      ],
    );
  }
  for (const rows of [
    [{ length: 0 }],
    null,
    [null],
    [row({ never_expires: undefined })],
    [row({ never_expires: false, expires_at_ms: null })],
    [row({ never_expires: true, expires_at_ms: '300' })],
    [row({ expires_at_ms: '300' })],
    [row({ created_at_ms: '01' })],
    [row({ revoked_at_ms: '99' })],
    [row({ credential_id: 'bad\0id' })],
  ]) {
    const result = await operationsFor(rows as readonly unknown[]).listTokens(actor, 'bad');
    assert.equal(result.kind, 'error');
    if (result.kind === 'error') assert.equal(result.status, 503);
  }
});

test('SSO HTTP and internal SSO service accept literal never and reject ambiguous values', async () => {
  const inputs: unknown[] = [];
  const handler = createSsoManagementHandler({
    newRequestId: () => 'request',
    authenticate: async () => 'actor',
    writeAudit: async () => {},
    revoke: async () => false,
    issue: async (input) => {
      inputs.push(input);
      return { credentialId: 'credential', token: 'secret', extra: 'ignored' } as never;
    },
  });
  const call = (body: unknown) =>
    handler(
      new Request('http://localhost/management/v1/proxy-tokens', {
        method: 'POST',
        headers: {
          authorization: 'Bearer token',
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );
  const response = await call({ principalId: 'target', expiresAt: 'never' });
  assert.equal(response.status, 201);
  assert.deepEqual(Object.keys((await response.json()) as object).sort(), [
    'credentialId',
    'token',
  ]);
  assert.deepEqual(inputs, [
    {
      authenticatedActorId: 'actor',
      requestId: 'request',
      principalId: 'target',
      expiresAt: 'never',
    },
  ]);
  for (const body of [
    { principalId: 'target' },
    { principalId: 'target', expiresAt: null },
    { principalId: 'target', expiresAt: '100' },
    { principalId: 'target', expiresAt: 'Never' },
    { principalId: 'target', expiresAt: 'never ' },
    { principalId: 'target', expiresAt: true },
    { principalId: 'target', expiresAt: 'never', extra: 1 },
  ]) {
    const rejected = await call(body);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get('cache-control'), 'no-store');
  }
  assert.equal(inputs.length, 1);
  const zero = await call({ principalId: 'target', expiresAt: 0 });
  assert.equal(zero.status, 201);
  assert.deepEqual((inputs[1] as { expiresAt: unknown }).expiresAt, 0);

  // Internal SSO service validation happens before verification/SQL.
  let verifies = 0;
  let queries = 0;
  const service = createPostgresSsoTokenManagementService({
    now: () => 1000,
    client: {
      query: async () => {
        queries++;
        return { rows: [] };
      },
    },
    verifyAccessToken: async () => {
      verifies++;
      return { issuer: 'issuer', subject: 'subject' };
    },
  });
  for (const expiresAt of [undefined, null, '100', 'Never', 'never ', true, 1.5, -1] as const) {
    await assert.rejects(
      service.issue({
        accessToken: 'token',
        requestId: 'request',
        principalId: 'target',
        expiresAt: expiresAt as never,
      }),
      { name: 'InvalidSsoTokenManagementInput', message: 'Invalid SSO token management input' },
    );
  }
  assert.equal(verifies, 0);
  assert.equal(queries, 0);
});

test('credential readers and verifier accept explicit indefinite state and reject contradictions', async () => {
  const row = (extra: Record<string, unknown> = {}) => ({
    credential_id: 'cred',
    principal_id: 'alice',
    created_at_ms: '100',
    expires_at_ms: '300',
    never_expires: false,
    revoked_at_ms: null,
    ...extra,
  });
  const history = createPostgresProxyCredentialHistory({
    query: async () => ({
      rows: [row({ expires_at_ms: null, never_expires: true })],
    }),
  });
  assert.deepEqual(
    (await history({ principalId: 'alice', limit: 10, observedAt: 9_999_999, cursor: null }))
      .credentials[0],
    {
      credentialId: 'cred',
      principalId: 'alice',
      createdAt: 100,
      expiresAt: null,
      revokedAt: null,
      state: 'active',
    },
  );
  const detail = createPostgresProxyCredentialDetail({
    query: async () => ({
      rows: [row({ expires_at_ms: null, never_expires: true, revoked_at_ms: '150' })],
    }),
  });
  assert.equal(
    (await detail({ principalId: 'alice', credentialId: 'cred', observedAt: 200 }))?.state,
    'revoked',
  );
  for (const rows of [
    [row({ never_expires: undefined })],
    [row({ never_expires: null })],
    [row({ expires_at_ms: null, never_expires: true })].map((entry) => ({
      ...entry,
      never_expires: false,
    })),
    [row({ never_expires: true })],
    [row({ expires_at_ms: null, never_expires: undefined })],
  ]) {
    const readHistory = createPostgresProxyCredentialHistory({
      query: async () => ({ rows }),
    });
    await assert.rejects(
      readHistory({ principalId: 'alice', limit: 10, observedAt: 200, cursor: null }),
      CredentialHistoryUnavailable,
    );
    const readDetail = createPostgresProxyCredentialDetail({
      query: async () => ({ rows }),
    });
    await assert.rejects(
      readDetail({ principalId: 'alice', credentialId: 'cred', observedAt: 200 }),
      CredentialDetailUnavailable,
    );
  }
  const storedRow = (extra: Record<string, unknown> = {}) => ({
    credential_id: 'cred',
    principal_id: 'alice',
    token_digest: 'a'.repeat(64),
    expires_at_ms: '300',
    never_expires: false,
    revoked_at_ms: null,
    ...extra,
  });
  const storeFor = (rows: readonly unknown[]) =>
    createPostgresProxyCredentialStore({
      query: async () => ({ rows }),
    });
  assert.deepEqual(
    await storeFor([storedRow({ expires_at_ms: null, never_expires: true })]).findById('cred'),
    {
      credentialId: 'cred',
      principalId: 'alice',
      tokenDigest: 'a'.repeat(64),
      expiresAt: null,
      neverExpires: true,
      revokedAt: null,
    },
  );
  for (const rows of [
    [{ length: 0 }],
    [storedRow({ never_expires: undefined })],
    [storedRow({ expires_at_ms: null, never_expires: false })],
    [storedRow({ never_expires: true })],
    [storedRow({ expires_at_ms: '01' })],
  ]) {
    await assert.rejects(storeFor(rows as readonly unknown[]).findById('cred'), {
      name: 'ProxyCredentialUnavailable',
      message: 'Proxy credential store unavailable',
    });
  }
  const neverStored = {
    credentialId: 'cred',
    principalId: 'alice',
    tokenDigest: 'a'.repeat(64),
    expiresAt: null,
    neverExpires: true,
    revokedAt: null,
  };
  const now = 100;
  const token = `og1_${'A'.repeat(22)}_${'B'.repeat(43)}`;
  const verifyStore = (credential: unknown, clock = () => now) =>
    createProxyTokenService({
      store: {
        insertIssued: async () => {},
        findById: async () => credential as never,
        findOwner: async () => undefined,
        revoke: async () => false,
      },
      now: clock,
    });
  // Digest must match; generate via real issue to get matching digest is not needed if row digest
  // matches token digest computed with matching credentialId; build token from credential id.
  const realId = 'A'.repeat(22);
  const realToken = `og1_${realId}_${'B'.repeat(43)}`;
  const matchingDigest = (await import('node:crypto'))
    .createHash('sha256')
    .update(realToken, 'utf8')
    .digest('hex');
  const validNever = {
    ...neverStored,
    credentialId: realId,
    tokenDigest: matchingDigest,
    expiresAt: null,
  };
  assert.equal(
    (await verifyStore(validNever, () => 9_999_999_999_999).verifyCredential(realToken))
      ?.principalId,
    'alice',
  );
  // Clock validation remains for indefinite tokens.
  await assert.rejects(verifyStore(validNever, () => Number.NaN).verifyCredential(realToken), {
    name: 'ProxyCredentialUnavailable',
  });
  for (const malformed of [
    { ...validNever, neverExpires: undefined },
    { ...validNever, expiresAt: 300 },
    { ...validNever, neverExpires: false },
    { ...validNever, revokedAt: 150 },
  ]) {
    if (malformed.revokedAt === 150) {
      assert.equal(await verifyStore(malformed).verifyCredential(realToken), undefined);
    } else {
      await assert.rejects(verifyStore(malformed).verifyCredential(realToken), {
        name: 'ProxyCredentialUnavailable',
      });
    }
  }
  // Primitive issuance writes both columns through the store.
  const issuedInputs: unknown[] = [];
  const primitive = createProxyTokenService({
    store: {
      insertIssued: async (input) => {
        issuedInputs.push(input);
      },
      findById: async () => undefined,
      findOwner: async () => undefined,
      revoke: async () => false,
    },
    now: () => 1000,
  });
  const neverIssued = await primitive.issue({
    principalId: 'alice',
    actorId: 'admin',
    requestId: 'req',
    expiresAt: 'never',
  });
  assert.match(neverIssued.token, /^og1_/u);
  assert.equal((issuedInputs[0] as { expiresAt: unknown }).expiresAt, null);
  assert.equal((issuedInputs[0] as { neverExpires: unknown }).neverExpires, true);
  await assert.rejects(
    primitive.issue({
      principalId: 'alice',
      actorId: 'admin',
      requestId: 'req',
      expiresAt: 'invalid' as never,
    }),
    { name: 'InvalidProxyCredentialInput' },
  );
});

test('audit store requires lifetime_mode on issue rows and stores null for revoke rows', async () => {
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    const client: CredentialSqlClient = { query: (sql, params) => db.query(sql, [...params]) };
    const audit = createPostgresTokenManagementAuditStore(client, () => 1000);
    const base = {
      kind: 'token-management-allowed' as const,
      operation: 'issue' as const,
      requestId: 'request',
      actorId: 'admin',
      targetPrincipalId: 'alice',
      policyVersions: [],
    };
    for (const invalid of [
      base,
      { ...base, lifetimeMode: 'other' },
      { ...base, lifetimeMode: 'finite', operation: 'revoke', credentialId: 'cred' },
    ]) {
      await assert.rejects(audit.append(invalid as never), {
        name: 'InvalidTokenManagementAuditEvent',
      });
    }
    await audit.append({ ...base, lifetimeMode: 'never' });
    await audit.append({
      kind: 'token-management-allowed',
      operation: 'revoke',
      requestId: 'revoke-request',
      actorId: 'admin',
      targetPrincipalId: 'alice',
      credentialId: 'cred',
      policyVersions: [],
    });
    assert.deepEqual(
      (
        await db.query<{ lifetime_mode: string | null }>(
          'SELECT lifetime_mode FROM token_management_decisions ORDER BY event_id',
        )
      ).rows,
      [{ lifetime_mode: 'never' }, { lifetime_mode: null }],
    );
  } finally {
    await db.close();
  }
});
