import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import type { GuardrailManagementPort } from '../src/gateway/builtin-management-operations.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import type { GuardrailScope } from '../src/policy/guardrail-policy.ts';
import type {
  MigrationConnection,
  MigrationTransaction,
} from '../src/storage/postgres-migrations.ts';

const origin = 'https://management.synthetic.test';
const password = 'isolated synthetic guardrail password';
const path = '/management/v1/routing/guardrails';

type AuditEvent = {
  readonly actorId: string;
  readonly requestId: string;
  readonly operation: 'read' | 'write';
  readonly outcome: 'allowed' | 'conflict' | 'denied' | 'invalid';
};

interface Faults {
  failReadAt?: number | undefined;
  failCompare?: boolean | undefined;
  failAuditAt?: number | undefined;
  tamperReadAt?: number | undefined;
  overrideScopes?: readonly GuardrailScope[] | undefined;
}

function scope(overrides: Partial<GuardrailScope> = {}): GuardrailScope {
  return {
    scopeKind: 'org',
    scopeId: 'org-1',
    version: 1,
    generation: 1,
    ...overrides,
  };
}

async function fixture(
  options: {
    readonly withGuardrail?: boolean;
    readonly withStore?: boolean;
    readonly enabled?: boolean;
  } = {},
) {
  const db = new PGlite();
  for (const file of [
    '004_iam_snapshots.sql',
    '005_model_catalog.sql',
    '006_optional_managed_jev.sql',
    '010_model_discovery_metadata.sql',
    '018_builtin_management.sql',
  ])
    await db.exec(await readFile(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
  await db.exec(`
    CREATE TABLE guardrail_scope (
      scope_kind text NOT NULL,
      scope_id text NOT NULL,
      version bigint NOT NULL,
      generation bigint NOT NULL,
      payload jsonb NOT NULL,
      PRIMARY KEY (scope_kind, scope_id)
    );
    CREATE TABLE guardrail_audit (
      event_id serial PRIMARY KEY,
      actor_id text NOT NULL,
      request_id text NOT NULL,
      operation text NOT NULL,
      outcome text NOT NULL
    );
    INSERT INTO iam_principals VALUES ('synthetic-human','human',true);
  `);
  let nowMs = 100000;
  let monoMs = 100000;
  let authAuditHook: ((operation: unknown, outcome: unknown) => void | Promise<void>) | undefined;
  const client = {
    query: async (sql: string, params: readonly unknown[]) => {
      const result = await db.query(sql, [...params]);
      if (sql.startsWith('INSERT INTO management_auth_audit'))
        await authAuditHook?.(params[1], params[2]);
      return result;
    },
  };
  await createBuiltinManagementStore(client).enroll(
    'synthetic.user',
    'synthetic-human',
    await hashManagementPassword(password),
    'setup',
  );
  let policyVersion = 1;
  await db.exec(`
    INSERT INTO iam_policies VALUES (
      'synthetic-guardrails',
      'v1',
      '[{"effect":"Allow","actions":["routing:ReadConfiguration","routing:WriteConfiguration"],"resources":["routing-configuration:organization"]}]'
    );
    INSERT INTO iam_principal_policies VALUES ('synthetic-human','synthetic-guardrails');
  `);
  async function setStatements(statements: readonly unknown[]) {
    policyVersion++;
    await db.query(
      "UPDATE iam_policies SET version=$1, statements=$2::jsonb WHERE policy_id='synthetic-guardrails'",
      [`v${policyVersion}`, JSON.stringify(statements)],
    );
  }

  const faults: Faults = {};
  const auditEvents: AuditEvent[] = [];
  let readCalls = 0;
  let compareCalls = 0;
  let auditCalls = 0;

  const connection: MigrationConnection = {
    transaction: (work) =>
      db.transaction((tx) =>
        work({
          exec: async (sql) => {
            await tx.exec(sql);
          },
          query: async (sql, params) => {
            const result = await tx.query(sql, [...params]);
            return { rows: result.rows };
          },
        }),
      ),
  };

  async function rawRead(tx: MigrationTransaction): Promise<GuardrailScope[]> {
    const result = await tx.query(
      'SELECT payload FROM guardrail_scope ORDER BY scope_kind, scope_id',
      [],
    );
    return result.rows.map((row) => {
      const payload = (row as { readonly payload: unknown }).payload;
      return (typeof payload === 'string' ? JSON.parse(payload) : payload) as GuardrailScope;
    });
  }

  const store: GuardrailManagementPort = {
    connection,
    read: async (tx) => {
      readCalls++;
      if (faults.failReadAt === readCalls) throw new Error('private raw read failure canary');
      if (faults.overrideScopes) return faults.overrideScopes;
      const rows = await rawRead(tx);
      if (faults.tamperReadAt === readCalls)
        return rows.map((row, index) =>
          index === 0 ? { ...row, allowedProviders: ['tampered-readback'] } : row,
        );
      return rows;
    },
    compareAndSet: async (tx, next, expected) => {
      compareCalls++;
      if (faults.failCompare) throw new Error('private raw compare failure canary');
      if (expected === null) {
        const result = await tx.query(
          `INSERT INTO guardrail_scope(scope_kind,scope_id,version,generation,payload)
           VALUES ($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (scope_kind,scope_id) DO NOTHING
           RETURNING scope_id`,
          [next.scopeKind, next.scopeId, next.version, next.generation, JSON.stringify(next)],
        );
        return result.rows.length === 1;
      }
      const result = await tx.query(
        `UPDATE guardrail_scope
         SET version=$3,generation=$4,payload=$5::jsonb
         WHERE scope_kind=$1 AND scope_id=$2 AND version=$6 AND generation=$7
         RETURNING scope_id`,
        [
          next.scopeKind,
          next.scopeId,
          next.version,
          next.generation,
          JSON.stringify(next),
          expected.version,
          expected.generation,
        ],
      );
      return result.rows.length === 1;
    },
    audit: async (tx, event) => {
      auditCalls++;
      auditEvents.push(event);
      if (faults.failAuditAt === auditCalls) throw new Error('private raw audit failure canary');
      await tx.query(
        'INSERT INTO guardrail_audit(actor_id,request_id,operation,outcome) VALUES ($1,$2,$3,$4)',
        [event.actorId, event.requestId, event.operation, event.outcome],
      );
    },
  };

  const handle = createBuiltinManagementHandler({
    client,
    origin,
    now: () => nowMs,
    monotonic: () => monoMs,
    ...(options.withGuardrail === false
      ? {}
      : {
          guardrailEgress: {
            orgId: 'org-1',
            ...(options.enabled === false ? { enabled: false } : {}),
            policyStore: { loadScopes: async () => [] },
          },
        }),
    ...(options.withStore === false ? {} : { guardrailManagement: store }),
  });

  const baseHeaders = (extra: Record<string, string> = {}) => ({
    host: new URL(origin).host,
    'sec-fetch-site': 'same-origin',
    'sec-fetch-mode': 'same-origin',
    'sec-fetch-dest': 'empty',
    'x-iamrouter-management': '1',
    accept: 'application/json',
    ...extra,
  });

  function request(
    requestPath: string,
    method = 'GET',
    cookie = '',
    body?: unknown,
    extra: Record<string, string> = {},
  ) {
    const mutation = method === 'PUT' || method === 'POST' || method === 'DELETE';
    const text = body === undefined ? undefined : JSON.stringify(body);
    return handle(
      new Request(`${origin}${requestPath}`, {
        method,
        headers: baseHeaders({
          ...(mutation ? { 'content-type': 'application/json', origin } : {}),
          ...(cookie ? { cookie } : {}),
          ...extra,
        }),
        ...(text === undefined ? {} : { body: text }),
      }),
    );
  }

  function rawRequest(
    requestPath: string,
    method: string,
    cookie: string,
    body: string | undefined,
    extra: Record<string, string> = {},
  ) {
    return handle(
      new Request(`${origin}${requestPath}`, {
        method,
        headers: baseHeaders({
          ...(method === 'PUT'
            ? { 'content-type': 'application/json', origin, 'x-csrf-token': csrfValue() }
            : {}),
          ...(cookie ? { cookie } : {}),
          ...extra,
        }),
        ...(body === undefined ? {} : { body }),
      }),
    );
  }

  let csrfValue = () => '';
  async function login() {
    const bootstrap = await request('/management/auth/bootstrap');
    assert.equal(bootstrap.status, 200);
    const controlCookie = bootstrap.headers.get('set-cookie')?.split(';')[0] ?? '';
    const controlCsrf = ((await bootstrap.json()) as { csrf: string }).csrf;
    const response = await request('/management/auth/login', 'POST', controlCookie, {
      account: 'synthetic.user',
      password,
      csrf: controlCsrf,
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    const csrf = ((await response.json()) as { csrf: string }).csrf;
    csrfValue = () => csrf;
    return { cookie, csrf };
  }

  async function scopes() {
    const result = await db.query<{ readonly payload: GuardrailScope }>(
      'SELECT payload FROM guardrail_scope ORDER BY scope_kind, scope_id',
    );
    return result.rows.map((row) => row.payload);
  }

  async function audits() {
    const result = await db.query<{
      readonly actor_id: string;
      readonly request_id: string;
      readonly operation: string;
      readonly outcome: string;
    }>('SELECT actor_id,request_id,operation,outcome FROM guardrail_audit ORDER BY event_id');
    return result.rows;
  }

  async function authAudits() {
    const result = await db.query<{
      readonly operation: string;
      readonly outcome: string;
      readonly principal_id: string | null;
    }>('SELECT operation,outcome,principal_id FROM management_auth_audit ORDER BY event_id');
    return result.rows;
  }

  return {
    db,
    handle,
    store,
    faults,
    auditEvents,
    baseHeaders,
    request,
    rawRequest,
    login,
    setStatements,
    scopes,
    audits,
    authAudits,
    get readCalls() {
      return readCalls;
    },
    get compareCalls() {
      return compareCalls;
    },
    get auditCalls() {
      return auditCalls;
    },
    resetCounters() {
      readCalls = 0;
      compareCalls = 0;
      auditCalls = 0;
      auditEvents.length = 0;
    },
    advance(ms: number) {
      nowMs += ms;
      monoMs += ms;
    },
    setAuthAuditHook(
      hook: ((operation: unknown, outcome: unknown) => void | Promise<void>) | undefined,
    ) {
      authAuditHook = hook;
    },
    cleanup: async () => {
      await db.close();
    },
  };
}

test('guardrails are unavailable as 404 when the feature, store or enabled port is absent', async () => {
  for (const options of [
    { withStore: false },
    { withGuardrail: false },
    { enabled: false },
  ] as const) {
    const f = await fixture(options);
    try {
      const { cookie, csrf } = await f.login();
      const get = await f.request(path, 'GET', cookie);
      assert.equal(get.status, 404);
      assert.deepEqual(await get.json(), { error: 'not_found' });
      const put = await f.request(
        path,
        'PUT',
        cookie,
        { scope: scope(), expected: null },
        { 'x-csrf-token': csrf },
      );
      assert.equal(put.status, 404);
      assert.deepEqual(await put.json(), { error: 'not_found' });
      assert.equal(await f.audits().then((rows) => rows.length), 0);
    } finally {
      await f.cleanup();
    }
  }
});

test('public GET and CAS PUT normalize scopes, enforce trusted org and audit only outcome fields', async () => {
  const f = await fixture();
  try {
    const { cookie, csrf } = await f.login();
    const initial = await f.request(path, 'GET', cookie);
    assert.equal(initial.status, 200);
    assert.deepEqual(await initial.json(), { scopes: [] });
    assert.equal(await f.scopes().then((rows) => rows.length), 0);

    const insert = {
      scope: scope({
        requireZdr: true,
        allowedProviders: [' groq ', 'groq', 'google'],
        deniedModels: [' m1 ', 'm1'],
        dailyUsdMicros: 0,
        dailyTokens: null,
        alertThresholdPercent: 99,
      }),
      expected: null,
    };
    const inserted = await f.request(path, 'PUT', cookie, insert, {
      'x-csrf-token': csrf,
    });
    assert.equal(inserted.status, 200);
    assert.deepEqual(await inserted.json(), {
      scope: scope({
        requireZdr: true,
        allowedProviders: ['groq', 'google'],
        deniedModels: ['m1'],
        dailyUsdMicros: 0,
        dailyTokens: null,
        alertThresholdPercent: 99,
      }),
    });
    assert.deepEqual(await f.scopes(), [
      scope({
        requireZdr: true,
        allowedProviders: ['groq', 'google'],
        deniedModels: ['m1'],
        dailyUsdMicros: 0,
        dailyTokens: null,
        alertThresholdPercent: 99,
      }),
    ]);

    const updated = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({
          version: 2,
          generation: 2,
          allowedProviders: null,
        }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), {
      scope: scope({ version: 2, generation: 2, allowedProviders: null }),
    });
    assert.deepEqual(await f.scopes(), [
      scope({ version: 2, generation: 2, allowedProviders: null }),
    ]);

    const stale = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 3, generation: 3 }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), { error: 'conflict' });
    assert.deepEqual(await f.scopes(), [
      scope({ version: 2, generation: 2, allowedProviders: null }),
    ]);

    const duplicateInsert = await f.request(path, 'PUT', cookie, insert, {
      'x-csrf-token': csrf,
    });
    assert.equal(duplicateInsert.status, 409);
    assert.deepEqual(await duplicateInsert.json(), { error: 'conflict' });

    for (const invalidBody of [
      { scope: scope({ version: 1, generation: 1 }), expected: { version: 2, generation: 2 } },
      { scope: scope({ version: 2, generation: 3 }), expected: { version: 2, generation: 2 } },
      { scope: scope({ version: 1, generation: 2 }), expected: { version: 1, generation: 1 } },
      { scope: scope({ scopeKind: 'org', scopeId: 'org-2' }), expected: null },
      { scope: { ...scope(), allowedModles: [] }, expected: null },
      { scope: scope(), expected: { version: 0, generation: 1 } },
      { scope: scope(), expected: { version: 1.5, generation: 1 } },
      { scope: scope(), expected: { version: 1, generation: 1, extra: true } },
      { scope: scope(), expected: null, extra: true },
      { scope: scope({ sessionAffinityEnabled: true }), expected: null },
      { scope: scope({ alertThresholdPercent: 100 }), expected: null },
    ])
      assert.equal(
        (
          await f.request(path, 'PUT', cookie, invalidBody, {
            'x-csrf-token': csrf,
          })
        ).status,
        400,
        JSON.stringify(invalidBody),
      );

    const audited = await f.audits();
    assert.deepEqual(
      audited.map((row) => [row.actor_id, row.operation, row.outcome]),
      [
        ['synthetic-human', 'read', 'allowed'],
        ['synthetic-human', 'write', 'allowed'],
        ['synthetic-human', 'write', 'allowed'],
        ['synthetic-human', 'write', 'conflict'],
        ['synthetic-human', 'write', 'conflict'],
        ...Array.from({ length: 11 }, () => ['synthetic-human', 'write', 'invalid']),
      ],
    );
    for (const event of f.auditEvents) {
      assert.deepEqual(Object.keys(event).sort(), ['actorId', 'operation', 'outcome', 'requestId']);
      assert.match(event.requestId, /^[0-9a-f-]{36}$/u);
      assert.equal(event.actorId, 'synthetic-human');
    }
    assert.equal(await f.compareCalls, 4);
  } finally {
    await f.cleanup();
  }
});

test('guardrail IAM requires organization read/write and session loss returns 401', async () => {
  const f = await fixture();
  try {
    const { cookie, csrf } = await f.login();
    await f.setStatements([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal((await f.request(path, 'GET', cookie)).status, 200);
    const deniedWrite = await f.request(
      path,
      'PUT',
      cookie,
      { scope: scope(), expected: null },
      { 'x-csrf-token': csrf },
    );
    assert.equal(deniedWrite.status, 403);
    assert.deepEqual(await deniedWrite.json(), { error: 'forbidden' });

    await f.setStatements([
      { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
      {
        effect: 'Deny',
        actions: ['routing:ReadConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal((await f.request(path, 'GET', cookie)).status, 403);

    await f.setStatements([
      {
        effect: 'Allow',
        actions: ['routing:WriteConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal((await f.request(path, 'GET', cookie)).status, 403);
    assert.equal(
      (
        await f.request(
          path,
          'PUT',
          cookie,
          { scope: scope(), expected: null },
          { 'x-csrf-token': csrf },
        )
      ).status,
      200,
    );

    const audited = await f.audits();
    assert.deepEqual(
      audited.map((row) => [row.operation, row.outcome]),
      [
        ['read', 'allowed'],
        ['write', 'denied'],
        ['read', 'denied'],
        ['read', 'denied'],
        ['write', 'allowed'],
      ],
    );

    const logout = await f.request('/management/auth/logout', 'POST', cookie, { csrf });
    assert.equal(logout.status, 200);
    assert.equal((await f.request(path, 'GET', cookie)).status, 401);
    assert.equal(
      (
        await f.request(
          path,
          'PUT',
          cookie,
          { scope: scope({ version: 2, generation: 2 }), expected: { version: 1, generation: 1 } },
          { 'x-csrf-token': csrf },
        )
      ).status,
      401,
    );
  } finally {
    await f.cleanup();
  }
});

test('session expiry during guardrail admission audit returns 401 before store read or CAS', async () => {
  const f = await fixture();
  try {
    const first = await f.login();
    let armed = false;
    f.setAuthAuditHook((operation, outcome) => {
      if (armed && operation === 'session' && outcome === 'allowed') {
        armed = false;
        f.advance(16 * 60 * 1000);
      }
    });
    armed = true;
    const get = await f.request(path, 'GET', first.cookie);
    assert.equal(get.status, 401);
    assert.deepEqual(await get.json(), { error: 'unauthorized' });
    assert.equal(f.readCalls, 0, 'expired GET session must not reach the store');
    assert.equal(f.compareCalls, 0);

    const second = await f.login();
    armed = true;
    const put = await f.request(
      path,
      'PUT',
      second.cookie,
      { scope: scope(), expected: null },
      { 'x-csrf-token': second.csrf },
    );
    assert.equal(put.status, 401);
    assert.deepEqual(await put.json(), { error: 'unauthorized' });
    assert.equal(f.readCalls, 0, 'expired PUT session must not reach the store');
    assert.equal(f.compareCalls, 0, 'expired PUT session must not attempt CAS');
    assert.equal(f.auditCalls, 0);
    assert.deepEqual(await f.scopes(), []);
  } finally {
    await f.cleanup();
  }
});

test('session permission guardrailsWrite requires exact organization write and mixed permissions stay read-only', async () => {
  const f = await fixture();
  try {
    await f.setStatements([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration'],
        resources: ['routing-configuration:organization'],
      },
      { effect: 'Allow', actions: ['route:Write'], resources: ['arn:iamrouter::route/*'] },
    ]);
    const { cookie, csrf } = await f.login();
    const session = await f.request('/management/auth/session', 'GET', cookie);
    assert.equal(session.status, 200);
    const sessionBody = (await session.json()) as {
      readonly permissions?: Record<string, unknown>;
    };
    assert.equal(sessionBody.permissions?.routingRead, true);
    assert.equal(
      sessionBody.permissions?.routingWrite,
      true,
      'shared routingWrite must still include route:Write for existing routing drafts',
    );
    assert.equal(
      sessionBody.permissions?.guardrailsWrite,
      false,
      'guardrailsWrite must require routing:WriteConfiguration on the organization resource',
    );
    assert.equal((await f.request(path, 'GET', cookie)).status, 200);
    const put = await f.request(
      path,
      'PUT',
      cookie,
      { scope: scope(), expected: null },
      { 'x-csrf-token': csrf },
    );
    assert.equal(put.status, 403);
    assert.deepEqual(await put.json(), { error: 'forbidden' });
    assert.deepEqual(await f.scopes(), []);

    await f.setStatements([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration', 'routing:WriteConfiguration'],
        resources: ['routing-configuration:organization'],
      },
      { effect: 'Allow', actions: ['route:Write'], resources: ['arn:iamrouter::route/*'] },
    ]);
    const allowedSession = (await (
      await f.request('/management/auth/session', 'GET', cookie)
    ).json()) as { readonly permissions?: Record<string, unknown> };
    assert.equal(allowedSession.permissions?.guardrailsWrite, true);
  } finally {
    await f.cleanup();
  }
});

test('malformed or empty PUT transport never becomes a guardrail read and is audited', async () => {
  const f = await fixture();
  try {
    const { cookie, csrf } = await f.login();
    const before = (await f.authAudits()).length;
    for (const body of [
      '',
      '{',
      '[]',
      'null',
      '"text"',
      '{"scope":{"scopeKind":"org","scopeId":"org-1","version":1,"generation":1},"expected":null,"scope":null}',
      `{"pad":"${'x'.repeat(16385)}"}`,
    ]) {
      const response = await f.rawRequest(path, 'PUT', cookie, body);
      assert.equal(response.status, 400, body.slice(0, 40));
      assert.deepEqual(await response.json(), { error: 'invalid_request' });
    }
    assert.equal(f.readCalls, 0, 'failed PUT parse must never call the store read path');
    assert.equal(f.compareCalls, 0);
    assert.equal(f.auditCalls, 0);
    assert.deepEqual(await f.scopes(), []);
    const authAudits = (await f.authAudits()).slice(before);
    assert.equal(authAudits.length, 7);
    for (const row of authAudits) assert.equal(row.outcome, 'denied');

    const contentType = await f.request(
      path,
      'PUT',
      cookie,
      { scope: scope(), expected: null },
      { 'content-type': 'text/plain', 'x-csrf-token': csrf },
    );
    assert.equal(contentType.status, 400);
    assert.equal(f.readCalls, 0);

    for (const extra of [
      {},
      { 'x-csrf-token': 'wrong' },
      { 'x-csrf-token': csrf, origin: 'https://evil.synthetic.test' },
      { 'x-csrf-token': csrf, origin: 'null' },
      { 'x-csrf-token': csrf, 'sec-fetch-site': 'cross-site' },
      { 'x-csrf-token': csrf, 'sec-fetch-mode': 'cors' },
      { 'x-csrf-token': csrf, 'sec-fetch-dest': 'document' },
      { 'x-csrf-token': csrf, host: 'evil.synthetic.test' },
      { 'x-csrf-token': csrf, authorization: 'Bearer synthetic' },
      { 'x-csrf-token': csrf, accept: 'text/html' },
      { 'x-csrf-token': csrf, 'x-iamrouter-management': '' },
    ]) {
      const headers = new Headers(
        f.baseHeaders({
          cookie,
          'content-type': 'application/json',
          origin,
          ...extra,
        }),
      );
      const response = await f.handle(
        new Request(`${origin}${path}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({ scope: scope(), expected: null }),
        }),
      );
      assert.equal(response.status, 403, JSON.stringify(extra));
      assert.deepEqual(await response.json(), { error: 'forbidden' });
    }
    assert.equal(f.readCalls, 0);
    for (const [method, requestPath] of [
      ['DELETE', path],
      ['POST', path],
      ['GET', `${path}?scope=org`],
      ['GET', `${path}#fragment`],
    ] as const)
      assert.equal(
        (await f.request(requestPath, method, cookie, method === 'DELETE' ? undefined : undefined))
          .status,
        403,
        `${method} ${requestPath}`,
      );
    assert.equal(f.readCalls, 0);
  } finally {
    await f.cleanup();
  }
});

test('store transaction faults roll back and return fixed 503 without leaking details', async () => {
  const f = await fixture();
  try {
    const { cookie, csrf } = await f.login();
    const insert = await f.request(
      path,
      'PUT',
      cookie,
      { scope: scope({ requireZdr: true }), expected: null },
      { 'x-csrf-token': csrf },
    );
    assert.equal(insert.status, 200);
    const saved = await f.scopes();
    assert.deepEqual(saved, [scope({ requireZdr: true })]);
    const auditCountAfterInsert = (await f.audits()).length;

    f.resetCounters();
    f.faults.failReadAt = 1;
    const readFailure = await f.request(path, 'GET', cookie);
    assert.equal(readFailure.status, 503);
    const readFailureBody = await readFailure.json();
    assert.deepEqual(readFailureBody, { error: 'unavailable' });
    assert.doesNotMatch(JSON.stringify(readFailureBody), /private raw|canary/u);
    f.faults.failReadAt = undefined;
    assert.equal((await f.audits()).length, auditCountAfterInsert);

    f.resetCounters();
    f.faults.failCompare = true;
    const compareFailure = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 2, generation: 2, requireZdr: false }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(compareFailure.status, 503);
    const compareFailureBody = await compareFailure.json();
    assert.deepEqual(compareFailureBody, { error: 'unavailable' });
    assert.doesNotMatch(JSON.stringify(compareFailureBody), /private raw|canary/u);
    f.faults.failCompare = false;
    assert.deepEqual(await f.scopes(), saved);
    assert.equal((await f.audits()).length, auditCountAfterInsert);

    f.resetCounters();
    f.faults.failAuditAt = 1;
    const auditFailure = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 2, generation: 2, requireZdr: false }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(auditFailure.status, 503);
    assert.deepEqual(await auditFailure.json(), { error: 'unavailable' });
    f.faults.failAuditAt = undefined;
    assert.deepEqual(await f.scopes(), saved);
    assert.equal((await f.audits()).length, auditCountAfterInsert);
    assert.equal(f.compareCalls, 1);

    f.resetCounters();
    f.faults.failReadAt = 2;
    const readbackFailure = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 2, generation: 2, requireZdr: false }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(readbackFailure.status, 503);
    assert.deepEqual(await readbackFailure.json(), { error: 'unavailable' });
    f.faults.failReadAt = undefined;
    assert.deepEqual(await f.scopes(), saved);
    assert.equal((await f.audits()).length, auditCountAfterInsert);
    assert.equal(f.compareCalls, 1);
    assert.equal(f.readCalls, 2);

    f.resetCounters();
    f.faults.tamperReadAt = 2;
    const readbackMismatch = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 2, generation: 2, requireZdr: false }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(readbackMismatch.status, 503);
    assert.deepEqual(await readbackMismatch.json(), { error: 'unavailable' });
    f.faults.tamperReadAt = undefined;
    assert.deepEqual(await f.scopes(), saved);
    assert.equal((await f.audits()).length, auditCountAfterInsert);
    assert.equal(f.compareCalls, 1);

    f.resetCounters();
    f.faults.overrideScopes = [{ ...scope(), allowedModles: [] }] as unknown as GuardrailScope[];
    const invalidStoredRow = await f.request(path, 'GET', cookie);
    assert.equal(invalidStoredRow.status, 503);
    assert.deepEqual(await invalidStoredRow.json(), { error: 'unavailable' });
    const writeOverInvalidStored = await f.request(
      path,
      'PUT',
      cookie,
      {
        scope: scope({ version: 2, generation: 2 }),
        expected: { version: 1, generation: 1 },
      },
      { 'x-csrf-token': csrf },
    );
    assert.equal(writeOverInvalidStored.status, 503);
    assert.equal(f.compareCalls, 0, 'invalid stored rows must fail before compare-and-set');
    f.faults.overrideScopes = undefined;

    f.resetCounters();
    f.faults.overrideScopes = [scope({ scopeKind: 'org', scopeId: 'org-2' })];
    const mismatchedOrg = await f.request(path, 'GET', cookie);
    assert.equal(mismatchedOrg.status, 503);
    assert.deepEqual(await mismatchedOrg.json(), { error: 'unavailable' });
    f.faults.overrideScopes = undefined;
    assert.deepEqual(await f.scopes(), saved);
    await f.setStatements([
      { effect: 'Allow', actions: ['routing:ReadConfiguration'], resources: ['*'] },
    ]);
    f.resetCounters();
    f.faults.failAuditAt = 1;
    const deniedAuditFailure = await f.request(
      path,
      'PUT',
      cookie,
      { scope: scope(), expected: null },
      { 'x-csrf-token': csrf },
    );
    assert.equal(deniedAuditFailure.status, 503);
    assert.deepEqual(await deniedAuditFailure.json(), { error: 'unavailable' });
  } finally {
    await f.cleanup();
  }
});

test('socket guardrail limits reject malformed transport and oversize collections fail closed', async () => {
  const f = await fixture();
  const server = createBuiltinManagementServer(
    origin,
    async (request) => {
      if (new URL(request.url).pathname === '/management-guardrails.js') {
        return new Response('var IAMRouterGuardrails={};', {
          status: 200,
          headers: { 'content-type': 'application/javascript; charset=utf-8' },
        });
      }
      return f.handle(request);
    },
    f.handle.canCommit,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  const send = (
    method: string,
    requestPath: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = nodeRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path: requestPath,
          headers: {
            ...headers,
            ...(body !== undefined ? { 'content-length': String(Buffer.byteLength(body)) } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          res.on('end', () =>
            resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
          );
        },
      );
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  try {
    const { cookie, csrf } = await f.login();
    const getHeaders = { ...f.baseHeaders({ cookie }), 'content-length': '0' };
    // Actual socket GET carries no Content-Length body but accepts length 0 or none.
    const getOk = await send('GET', path, f.baseHeaders({ cookie }));
    assert.equal(getOk.status, 200);
    assert.deepEqual(JSON.parse(getOk.body), { scopes: [] });

    const putHeaders = {
      ...f.baseHeaders({
        cookie,
        'x-csrf-token': csrf,
        'content-type': 'application/json',
        origin,
      }),
    };
    const putPayload = JSON.stringify({ scope: scope(), expected: null });
    const putOk = await send('PUT', path, putHeaders, putPayload);
    assert.equal(putOk.status, 200);
    assert.deepEqual(JSON.parse(putOk.body), { scope: scope() });

    const asset = await send('GET', '/management-guardrails.js', {
      host: new URL(origin).host,
    });
    assert.equal(asset.status, 200);
    assert.match(asset.body, /IAMRouterGuardrails/u);

    for (const [method, requestPath, headers, body] of [
      ['DELETE', path, { ...putHeaders }, undefined],
      ['GET', `${path}?x=1`, { ...getHeaders }, undefined],
      ['PUT', path, { ...putHeaders, 'content-type': 'text/plain' }, putPayload],
      ['PUT', path, putHeaders, JSON.stringify({ pad: 'x'.repeat(16385) })],
      ['POST', '/management-guardrails.js', { host: new URL(origin).host }, undefined],
    ] as const) {
      const rejected = await send(method, requestPath, { ...headers }, body);
      assert.equal(rejected.status, 403, `${method} ${requestPath}`);
    }

    f.faults.overrideScopes = [
      scope({
        scopeKind: 'router',
        scopeId: 'r-large',
        allowedModels: Array.from({ length: 80000 }, (_, index) => `model-${index}`),
      }),
    ];
    const oversized = await send('GET', path, f.baseHeaders({ cookie }));
    assert.equal(oversized.status, 503);
    assert.equal(oversized.body, '{"error":"unavailable"}');
    assert.doesNotMatch(oversized.body, /model-/u);
  } finally {
    f.faults.overrideScopes = undefined;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    await f.cleanup();
  }
});
