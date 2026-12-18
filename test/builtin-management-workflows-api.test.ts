import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request as nodeRequest } from 'node:http';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import type {
  BuiltinManagementProviderAccountsPort,
  ProviderAccountWriteAction,
  RedactedProviderAccount,
} from '../src/gateway/builtin-management-provider-accounts.ts';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { createBuiltinManagementServer } from '../src/gateway/builtin-management-server.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import type { MigrationConnection } from '../src/storage/postgres-migrations.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const origin = 'https://management.synthetic.test';
const password = 'isolated synthetic workflow password';
const human = 'synthetic-owner';

const registry = {
  version: 'registry-workflows-v1',
  providers: [
    {
      id: 'openai-primary',
      kind: 'openai' as const,
      origin: 'https://api.openai.com',
      credentialRef: 'secret:synthetic-openai-ref',
    },
    {
      id: 'anthropic-backup',
      kind: 'anthropic' as const,
      origin: 'https://api.anthropic.com',
      credentialRef: 'secret:synthetic-anthropic-ref',
    },
  ],
  mappings: [
    {
      alias: 'chat/primary',
      transportProviderId: 'openai-primary',
      providerId: 'openai-primary',
      upstreamModelId: 'gpt-4.1-mini',
      providerSlug: null,
      verified: true as const,
    },
    {
      alias: 'chat/primary',
      transportProviderId: 'anthropic-backup',
      providerId: 'anthropic-backup',
      upstreamModelId: 'claude-3-7-sonnet',
      providerSlug: null,
      verified: true as const,
    },
  ],
};

function connectionFor(db: PGlite): MigrationConnection & {
  query: (sql: string, params: readonly unknown[]) => Promise<{ rows: unknown[] }>;
} {
  return {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params = []) => tx.query(sql, [...params]),
        }),
      ),
  };
}

/** Test-only synthetic encrypted adapter verifying ciphertext-only persistence & redaction. */
function createSyntheticEncryptedProviderPort(clock: () => number) {
  const key = randomBytes(32);
  const rows = new Map<
    string,
    {
      meta: RedactedProviderAccount;
      ciphertext: Buffer;
      nonce: Buffer;
      tag: Buffer;
      version: number;
    }
  >();
  const encrypt = (plaintext: string, aad: string) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return { ciphertext, nonce, tag: cipher.getAuthTag() };
  };
  let leakExtraField = false;
  const auditTrail: { actorId: string; requestId: string; op: string }[] = [];

  const port: BuiltinManagementProviderAccountsPort = {
    async list(context) {
      auditTrail.push({ actorId: context.actorId, requestId: context.requestId, op: 'list' });
      return [...rows.values()]
        .map((entry) =>
          leakExtraField
            ? ({
                ...entry.meta,
                leakedSecret: 'should-never-escape',
                credentialRef: 'secret:should-never-escape',
              } as RedactedProviderAccount)
            : entry.meta,
        )
        .sort((a, b) => a.accountId.localeCompare(b.accountId));
    },
    async write(context, mutation: ProviderAccountWriteAction) {
      auditTrail.push({
        actorId: context.actorId,
        requestId: context.requestId,
        op: mutation.action,
      });
      const ts = clock();
      if (mutation.action === 'create') {
        if (rows.has(mutation.accountId)) return { status: 'conflict' };
        const sealed = encrypt(mutation.credential ?? 'anonymous', `${mutation.accountId}:v1`);
        const meta: RedactedProviderAccount = {
          accountId: mutation.accountId,
          providerKind: mutation.providerKind,
          label: mutation.label,
          origin: mutation.origin,
          enabled: mutation.enabled,
          credentialConfigured: true,
          credentialKeyVersion: 'v1',
          credentialUpdatedAtMs: ts,
          updatedAtMs: ts,
        };
        rows.set(mutation.accountId, { meta, ...sealed, version: 1 });
        return {
          status: 'ok',
          account: leakExtraField
            ? ({ ...meta, credential: mutation.credential } as RedactedProviderAccount)
            : meta,
        };
      }
      const existing = rows.get(mutation.accountId);
      if (!existing) return { status: 'not_found' };
      if (mutation.action === 'update') {
        existing.meta = {
          ...existing.meta,
          label: mutation.label,
          enabled: mutation.enabled,
          ...(mutation.origin ? { origin: mutation.origin } : {}),
          updatedAtMs: ts,
        };
        return { status: 'ok', account: existing.meta };
      }
      if (mutation.action === 'delete') {
        rows.delete(mutation.accountId);
        return { status: 'ok', account: existing.meta };
      }
      if (mutation.action === 'set-enabled') {
        existing.meta = { ...existing.meta, enabled: mutation.enabled, updatedAtMs: ts };
        return { status: 'ok', account: existing.meta };
      }
      if (mutation.action === 'set-cooldown') {
        existing.meta = {
          ...existing.meta,
          cooldownUntilMs: mutation.cooldownUntilMs,
          updatedAtMs: ts,
        };
        return { status: 'ok', account: existing.meta };
      }
      const nextVersion = existing.version + 1;
      const sealed = encrypt(
        mutation.credential ?? 'anonymous',
        `${mutation.accountId}:v${nextVersion}`,
      );
      existing.ciphertext = sealed.ciphertext;
      existing.nonce = sealed.nonce;
      existing.tag = sealed.tag;
      existing.version = nextVersion;
      existing.meta = {
        ...existing.meta,
        credentialConfigured: true,
        credentialKeyVersion: `v${nextVersion}`,
        credentialUpdatedAtMs: ts,
        updatedAtMs: ts,
      };
      return { status: 'ok', account: existing.meta };
    },
  };

  return {
    port,
    rows,
    auditTrail,
    setLeakExtraField(value: boolean) {
      leakExtraField = value;
    },
  };
}

async function workflowFixture(
  options: {
    routingWrites?: boolean;
    providerAccounts?: BuiltinManagementProviderAccountsPort;
  } = {},
) {
  const db = new PGlite();
  await applyPgliteTestMigrations(db);
  await db.exec(`INSERT INTO iam_principals VALUES ('${human}','human',true)`);
  const connection = connectionFor(db);
  await createBuiltinManagementStore(connection).enroll(
    'owner.root',
    human,
    await hashManagementPassword(password),
    'setup',
  );
  let now = 200_000;
  const handle = createBuiltinManagementHandler({
    client: connection,
    connection,
    origin,
    now: () => now,
    monotonic: () => now,
    ...(options.routingWrites
      ? { routingWrites: { connection, loadRegistry: async () => registry } }
      : {}),
    ...(options.providerAccounts ? { providerAccounts: options.providerAccounts } : {}),
  });

  const request = (
    path: string,
    init: {
      method?: string;
      cookie?: string;
      body?: unknown;
      csrf?: string;
    } = {},
  ) => {
    const method = init.method ?? 'GET';
    return handle(
      new Request(`${origin}${path}`, {
        method,
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { 'content-type': 'application/json', origin } : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.csrf === undefined ? {} : { 'x-csrf-token': init.csrf }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
  };

  async function login() {
    const boot = await request('/management/auth/bootstrap');
    const control = {
      cookie: boot.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await boot.json()) as { csrf: string }).csrf,
    };
    const response = await request('/management/auth/login', {
      method: 'POST',
      cookie: control.cookie,
      body: { account: 'owner.root', password, csrf: control.csrf },
    });
    assert.equal(response.status, 200);
    return {
      cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '',
      csrf: ((await response.json()) as { csrf: string }).csrf,
    };
  }

  async function grant(statements: unknown[]) {
    await db.query('DELETE FROM iam_principal_policies WHERE principal_id=$1', [human]);
    await db.query('DELETE FROM iam_policies WHERE policy_id=$1', ['workflows']);
    await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
      'workflows',
      `v${Math.random().toString(36).slice(2, 8)}`,
      JSON.stringify(statements),
    ]);
    await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2)', [human, 'workflows']);
  }

  return {
    db,
    handle,
    request,
    login,
    grant,
    advance(ms: number) {
      now += ms;
    },
  };
}

test('built-in routing create hydrates omitted credentialRef server-side from trusted registry and persists ordered fallbacks', async () => {
  const f = await workflowFixture({ routingWrites: true });
  try {
    const session = await f.login();
    await f.grant([
      {
        effect: 'Allow',
        actions: [
          'routing:ReadConfiguration',
          'routing:WriteConfiguration',
          'routing:PublishConfiguration',
        ],
        resources: ['routing-configuration:organization'],
      },
    ]);

    // Browser submits approved providers WITHOUT credentialRef (never exposed to browser).
    const createRes = await f.request('/management/v1/routing-configurations/create', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        configuration: {
          schemaVersion: 1,
          providers: [
            { id: 'openai-primary', kind: 'openai', origin: 'https://api.openai.com' },
            { id: 'anthropic-backup', kind: 'anthropic', origin: 'https://api.anthropic.com' },
          ],
          routes: [
            {
              id: 'route-chat-primary',
              alias: 'chat/primary',
              strategy: 'administrator-priority',
              candidates: [
                {
                  id: 'fallback-anthropic',
                  transportProviderId: 'anthropic-backup',
                  providerId: 'anthropic-backup',
                  upstreamModelId: 'claude-3-7-sonnet',
                  providerSlug: null,
                  priority: 0,
                },
                {
                  id: 'primary-openai',
                  transportProviderId: 'openai-primary',
                  providerId: 'openai-primary',
                  upstreamModelId: 'gpt-4.1-mini',
                  providerSlug: null,
                  priority: 10,
                },
              ],
              research: { enabled: false, environment: 'research', sharePrompt: false },
            },
          ],
        },
      },
    });
    assert.equal(createRes.status, 201);
    assert.deepEqual(await createRes.json(), { revision: 1 });

    // Read back persisted revision: ordered fallback persists, credentialRef remains stripped.
    const readRes = await f.request('/management/v1/routing-configurations/read', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { revision: 1 },
    });
    assert.equal(readRes.status, 200);
    const readText = await readRes.text();
    assert.doesNotMatch(readText, /credentialRef|secret:synthetic/u);
    const parsed = JSON.parse(readText) as {
      configuration: { routes: { candidates: { id: string; priority: number }[] }[] };
    };
    assert.deepEqual(
      parsed.configuration.routes[0]?.candidates.map((c) => ({ id: c.id, priority: c.priority })),
      [
        { id: 'fallback-anthropic', priority: 0 },
        { id: 'primary-openai', priority: 10 },
      ],
    );

    // Unapproved origin or provider without credentialRef fails closed with 400.
    const forgedOrigin = await f.request('/management/v1/routing-configurations/create', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        configuration: {
          schemaVersion: 1,
          providers: [{ id: 'openai-primary', kind: 'openai', origin: 'https://evil.example' }],
          routes: [
            {
              id: 'route-chat-primary',
              alias: 'chat/primary',
              strategy: 'administrator-priority',
              candidates: [
                {
                  id: 'primary-openai',
                  transportProviderId: 'openai-primary',
                  providerId: 'openai-primary',
                  upstreamModelId: 'gpt-4.1-mini',
                  providerSlug: null,
                  priority: 0,
                },
              ],
              research: { enabled: false, environment: 'research', sharePrompt: false },
            },
          ],
        },
      },
    });
    assert.equal(forgedOrigin.status, 400);

    // Explicit mismatched credentialRef still fails closed with 400.
    const wrongRef = await f.request('/management/v1/routing-configurations/create', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        configuration: {
          schemaVersion: 1,
          providers: [
            {
              id: 'openai-primary',
              kind: 'openai',
              origin: 'https://api.openai.com',
              credentialRef: 'secret:wrong-ref',
            },
          ],
          routes: [
            {
              id: 'route-chat-primary',
              alias: 'chat/primary',
              strategy: 'administrator-priority',
              candidates: [
                {
                  id: 'primary-openai',
                  transportProviderId: 'openai-primary',
                  providerId: 'openai-primary',
                  upstreamModelId: 'gpt-4.1-mini',
                  providerSlug: null,
                  priority: 0,
                },
              ],
              research: { enabled: false, environment: 'research', sharePrompt: false },
            },
          ],
        },
      },
    });
    assert.equal(wrongRef.status, 400);
  } finally {
    await f.db.close();
  }
});

test('provider account endpoints fail closed with 404 when custody port is unwired', async () => {
  const f = await workflowFixture();
  try {
    const session = await f.login();
    const state = (await (
      await f.request('/management/auth/session', { cookie: session.cookie })
    ).json()) as { capabilities: Record<string, boolean> };
    assert.equal(state.capabilities.providerAccounts, false);

    assert.equal(
      (await f.request('/management/v1/provider-accounts', { cookie: session.cookie })).status,
      404,
    );
    assert.equal(
      (
        await f.request('/management/v1/provider-accounts/write', {
          method: 'POST',
          cookie: session.cookie,
          csrf: session.csrf,
          body: { action: 'set-enabled', accountId: 'acct-1', enabled: false },
        })
      ).status,
      404,
    );
  } finally {
    await f.db.close();
  }
});

test('pluggable provider accounts port enforces auth, IAM, CSRF, encrypted write-only persistence, and redacted readback', async () => {
  let clock = 500_000;
  const synthetic = createSyntheticEncryptedProviderPort(() => clock);
  const f = await workflowFixture({ providerAccounts: synthetic.port });
  try {
    // Anonymous denial
    assert.equal((await f.request('/management/v1/provider-accounts')).status, 401);
    assert.equal(
      (
        await f.request('/management/v1/provider-accounts/write', {
          method: 'POST',
          body: { action: 'set-enabled', accountId: 'acct-1', enabled: false },
        })
      ).status,
      401,
    );

    const session = await f.login();
    const state = (await (
      await f.request('/management/auth/session', { cookie: session.cookie })
    ).json()) as { capabilities: Record<string, boolean> };
    assert.equal(state.capabilities.providerAccounts, true);

    // Missing IAM denied — must durably audit outcome='denied' (never 'allowed') and never invoke port
    const beforeDeniedAudit = await f.db.query<{ outcome: string }>(
      "SELECT outcome FROM management_auth_audit WHERE operation='session'",
    );
    const beforeCalls = synthetic.auditTrail.length;
    assert.equal(
      (await f.request('/management/v1/provider-accounts', { cookie: session.cookie })).status,
      403,
    );
    assert.equal(synthetic.auditTrail.length, beforeCalls);
    const afterDeniedAudit = await f.db.query<{ outcome: string }>(
      "SELECT outcome FROM management_auth_audit WHERE operation='session' ORDER BY event_id",
    );
    assert.equal(afterDeniedAudit.rows.length, beforeDeniedAudit.rows.length + 1);
    assert.equal(afterDeniedAudit.rows.at(-1)?.outcome, 'denied');

    await f.grant([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration', 'routing:WriteConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);

    // Missing CSRF denied on write
    const secretValue = 'test-provider-key-material-never-echo-9999';
    assert.equal(
      (
        await f.request('/management/v1/provider-accounts/write', {
          method: 'POST',
          cookie: session.cookie,
          body: {
            action: 'create',
            accountId: 'openai-main',
            providerKind: 'openai',
            label: 'OpenAI Primary',
            origin: 'https://api.openai.com',
            enabled: true,
            credential: secretValue,
          },
        })
      ).status,
      403,
    );

    // Invalid payloads rejected with 400
    assert.equal(
      (
        await f.request('/management/v1/provider-accounts/write', {
          method: 'POST',
          cookie: session.cookie,
          csrf: session.csrf,
          body: {
            action: 'create',
            accountId: 'openai-main',
            providerKind: 'openai',
            label: 'Bad HTTP Origin',
            origin: 'http://api.openai.com',
            enabled: true,
            credential: secretValue,
          },
        })
      ).status,
      400,
    );

    // Even if an adapter attaches extra secret fields, boundary projection strips them!
    synthetic.setLeakExtraField(true);
    const created = await f.request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        action: 'create',
        accountId: 'openai-main',
        providerKind: 'openai',
        label: 'OpenAI Primary',
        origin: 'https://api.openai.com',
        enabled: true,
        credential: secretValue,
      },
    });
    assert.equal(created.status, 201);
    const createdText = await created.text();
    assert.doesNotMatch(createdText, new RegExp(secretValue, 'u'));
    assert.doesNotMatch(createdText, /credentialRef|leakedSecret/u);
    const createdBody = JSON.parse(createdText) as { account: RedactedProviderAccount };
    assert.equal(createdBody.account.accountId, 'openai-main');
    assert.equal(createdBody.account.credentialConfigured, true);
    assert.equal(createdBody.account.credentialKeyVersion, 'v1');

    // Stored bytes are encrypted (not plaintext)
    const stored = synthetic.rows.get('openai-main');
    assert.ok(stored);
    assert.equal(stored.ciphertext.toString('utf8').includes(secretValue), false);

    // Duplicate create -> 409
    const duplicate = await f.request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        action: 'create',
        accountId: 'openai-main',
        providerKind: 'openai',
        label: 'Dup',
        origin: 'https://api.openai.com',
        enabled: true,
        credential: secretValue,
      },
    });
    assert.equal(duplicate.status, 409);

    // Readback list is strictly redacted
    const listed = await f.request('/management/v1/provider-accounts', { cookie: session.cookie });
    assert.equal(listed.status, 200);
    const listedText = await listed.text();
    assert.doesNotMatch(listedText, new RegExp(secretValue, 'u'));
    assert.doesNotMatch(listedText, /credentialRef|leakedSecret/u);
    const listedBody = JSON.parse(listedText) as { data: RedactedProviderAccount[] };
    assert.equal(listedBody.data.length, 1);
    assert.equal(listedBody.data[0]?.label, 'OpenAI Primary');

    // Rotate credential
    clock += 1000;
    const rotatedSecret = 'test-provider-key-rotated-material-7777';
    const rotated = await f.request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: {
        action: 'rotate-credential',
        accountId: 'openai-main',
        credential: rotatedSecret,
      },
    });
    assert.equal(rotated.status, 200);
    const rotatedText = await rotated.text();
    assert.doesNotMatch(rotatedText, new RegExp(rotatedSecret, 'u'));
    assert.equal(
      (JSON.parse(rotatedText) as { account: RedactedProviderAccount }).account
        .credentialKeyVersion,
      'v2',
    );

    // Disable account
    clock += 1000;
    const disabled = await f.request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { action: 'set-enabled', accountId: 'openai-main', enabled: false },
    });
    assert.equal(disabled.status, 200);
    assert.equal(
      ((await disabled.json()) as { account: RedactedProviderAccount }).account.enabled,
      false,
    );

    // Explicit Deny overrides Allow
    await f.grant([
      {
        effect: 'Allow',
        actions: ['routing:*'],
        resources: ['*'],
      },
      {
        effect: 'Deny',
        actions: ['routing:ReadConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    assert.equal(
      (await f.request('/management/v1/provider-accounts', { cookie: session.cookie })).status,
      403,
    );

    // Zero secret material in management_auth_audit
    const audit = await f.db.query('SELECT * FROM management_auth_audit');
    assert.doesNotMatch(JSON.stringify(audit.rows), new RegExp(secretValue, 'u'));
    assert.doesNotMatch(JSON.stringify(audit.rows), new RegExp(rotatedSecret, 'u'));

    // Async commit (audit durability violation) fails closed with 503 and releases no account data
    await f.grant([
      {
        effect: 'Allow',
        actions: ['routing:ReadConfiguration', 'routing:WriteConfiguration'],
        resources: ['routing-configuration:organization'],
      },
    ]);
    await f.db.exec('SET synchronous_commit=off');
    const asyncList = await f.request('/management/v1/provider-accounts', {
      cookie: session.cookie,
    });
    assert.equal(asyncList.status, 503);
    assert.doesNotMatch(await asyncList.text(), /openai-main/u);
    const asyncWrite = await f.request('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: session.cookie,
      csrf: session.csrf,
      body: { action: 'set-enabled', accountId: 'openai-main', enabled: true },
    });
    assert.equal(asyncWrite.status, 503);
  } finally {
    await f.db.close();
  }
});

test('socket bridge admits provider-accounts routes with strict bounds and runtime validates malformed port', async () => {
  const server = createBuiltinManagementServer(
    origin,
    async () => Response.json({ ok: true }),
    () => true,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const send = (path: string, method = 'GET', body?: string) =>
    new Promise<number>((resolve, reject) => {
      const req = nodeRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path,
          method,
          headers: {
            host: new URL(origin).host,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  try {
    assert.equal(await send('/management/v1/provider-accounts', 'GET'), 200);
    assert.equal(await send('/management/v1/provider-accounts?x=1', 'GET'), 403);
    assert.equal(await send('/management/v1/provider-accounts', 'POST', '{}'), 403);
    assert.equal(await send('/management/v1/provider-accounts/write', 'POST', '{}'), 200);
    assert.equal(
      await send(
        '/management/v1/provider-accounts/write',
        'POST',
        JSON.stringify({ x: 'a'.repeat(20_000) }),
      ),
      403,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  }

  let opened = 0;
  await assert.rejects(
    startBuiltinManagementRuntime({
      origin,
      host: '127.0.0.1',
      port: 0,
      now: Date.now,
      openConnection: () => {
        opened++;
        return {
          query: async () => ({ rows: [] }),
          transaction: async () => {
            throw new Error('unused');
          },
          close: async () => {},
        };
      },
      providerAccounts: { list: 'bad' } as never,
    }),
  );
  assert.equal(opened, 0);
});

test('served /management.js executes end-to-end routing fallback save/publish and write-only provider key workflows against the real handler', async () => {
  const clock = 700_000;
  const synthetic = createSyntheticEncryptedProviderPort(() => clock);
  const f = await workflowFixture({ routingWrites: true, providerAccounts: synthetic.port });
  try {
    const session = await f.login();
    await f.grant([
      {
        effect: 'Allow',
        actions: [
          'routing:ReadConfiguration',
          'routing:WriteConfiguration',
          'routing:PublishConfiguration',
          'usage:ReadSelf',
          'audit:Read',
        ],
        resources: ['*'],
      },
    ]);
    const asset = managementBrowserResponse(
      new Request(`${origin}/management.js`, {
        headers: {
          host: new URL(origin).host,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'no-cors',
          'sec-fetch-dest': 'script',
        },
      }),
      origin,
    );
    assert.equal(asset?.status, 200);
    const scriptText = await asset.text();

    const mountServedSession = (hash = '') => {
      const elements = new Map<string, FakeNode>();
      const root = new FakeNode('div');
      elements.set('dashboard-root', root);
      const hashes: string[] = [];
      runInNewContext(scriptText, {
        document: {
          body: new FakeNode('body'),
          createElement: (tag: string) => new FakeNode(tag),
          createElementNS: (namespace: string, tag: string) => new FakeNode(tag, namespace),
          createTextNode: (value: string) => value,
          getElementById: (id: string) => {
            const node = elements.get(id) ?? new FakeNode('div');
            elements.set(id, node);
            return node;
          },
        },
        window: {
          addEventListener() {},
          location: { hash },
          history: {
            replaceState: (_state: unknown, _title: string, url: string) => {
              hashes.push(url);
            },
          },
        },
        navigator: {},
        TextEncoder,
        Blob,
        setTimeout,
        URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL() {} },
        fetch: async (path: string, init: RequestInit) => {
          const headers = new Headers(init.headers);
          headers.set('host', new URL(origin).host);
          headers.set('cookie', session.cookie);
          headers.set('sec-fetch-site', 'same-origin');
          headers.set('sec-fetch-mode', String(init.mode));
          headers.set('sec-fetch-dest', 'empty');
          if (init.method === 'POST') headers.set('origin', origin);
          return await f.handle(
            new Request(`${origin}${path}`, {
              method: init.method ?? 'GET',
              headers,
              ...(init.body ? { body: init.body } : {}),
            }),
          );
        },
      });
      const find = async (accept: (node: FakeNode) => boolean) => {
        const deadline = Date.now() + 5000;
        for (;;) {
          const node = all(root).find(accept);
          if (node) return node;
          assert.ok(Date.now() < deadline, 'expected served dashboard control did not appear');
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      };
      const text = () =>
        all(root)
          .flatMap((n) => [
            n.textContent ?? '',
            ...n.children.filter((c): c is string => typeof c === 'string'),
          ])
          .join(' ');
      return { root, find, text, hashes };
    };

    // Session 1: Build ordered fallback chain in Routing & Fallbacks, save, publish, and register a provider key.
    const first = mountServedSession();
    (await first.find((n) => n.attributes['data-view'] === 'routing')).fire('click');
    (await first.find((n) => n.tag === 'button' && n.textContent === 'Start blank draft')).fire(
      'click',
    );
    (await first.find((n) => n.tag === 'button' && n.textContent === 'Add route')).fire('click');
    (await first.find((n) => n.tag === 'button' && n.textContent === 'Save new revision')).fire(
      'click',
    );
    (await first.find((n) => n.tag === 'button' && n.textContent === 'Publish rev 1')).fire(
      'click',
    );
    (await first.find((n) => n.tag === 'button' && n.textContent === 'Confirm publication')).fire(
      'click',
    );
    await first.find((n) => (n.textContent ?? '').includes('Published revision 1'));

    // Register provider account with write-only encrypted credential via + Add Provider catalog modal
    (await first.find((n) => n.attributes['data-view'] === 'providers')).fire('click');
    (await first.find((n) => n.attributes['data-action'] === 'pa-open-catalog')).fire('click');
    (await first.find((n) => n.attributes['data-action'] === 'pa-catalog-connect:openai')).fire(
      'click',
    );
    const secret = 'e2e-write-only-secret-material-1167';
    (await first.find((n) => n.attributes['data-field'] === 'pa-account-id')).value = 'e2e-openai';
    (await first.find((n) => n.attributes['data-field'] === 'pa-label')).value = 'E2E OpenAI';
    (await first.find((n) => n.attributes['data-field'] === 'pa-origin')).value =
      'https://api.openai.com';
    (await first.find((n) => n.attributes['data-field'] === 'pa-credential')).value = secret;
    (await first.find((n) => n.attributes['data-form'] === 'pa-create')).fire('submit');
    await first.find((n) => (n.textContent ?? '').includes('E2E OpenAI'));
    assert.doesNotMatch(first.text(), new RegExp(secret, 'u'));
    assert.ok(first.hashes.includes('#routing') && first.hashes.includes('#providers'));

    // Session 2 (simulated browser reload on bookmarked #providers): both persisted state and redaction survive!
    const reloaded = mountServedSession('#providers');
    await reloaded.find((n) => (n.textContent ?? '').includes('E2E OpenAI'));
    assert.doesNotMatch(reloaded.text(), new RegExp(secret, 'u'));
    (await reloaded.find((n) => n.attributes['data-view'] === 'routing')).fire('click');
    await reloaded.find((n) => (n.textContent ?? '').includes('Published revision 1'));
  } finally {
    await f.db.close();
  }
});
