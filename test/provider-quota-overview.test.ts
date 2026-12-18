import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as nodeRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { startBuiltinManagementRuntime } from '../src/gateway/builtin-management-runtime.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { createBuiltinManagementStore } from '../src/identity/postgres-builtin-management.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

const origin = 'https://management.synthetic.test';
const hostHeader = new URL(origin).host;

function pgliteConnection(db: PGlite): PostgresConnection {
  return {
    query: (sql, params) => db.query(sql, [...params]),
    transaction: (callback) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params = []) => tx.query(sql, [...params]),
        }),
      ),
    close: async () => {},
  };
}

function httpCall(
  port: number,
  path: string,
  init: {
    method?: 'GET' | 'POST';
    cookie?: string;
    csrf?: string;
    body?: unknown;
  } = {},
): Promise<{
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
}> {
  const method = init.method ?? 'GET';
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
  return new Promise((resolveCall, rejectCall) => {
    const req = nodeRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          host: hostHeader,
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'same-origin',
          'sec-fetch-dest': 'empty',
          'x-iamrouter-management': '1',
          accept: 'application/json',
          ...(method === 'POST' ? { origin } : {}),
          ...(payload !== undefined
            ? {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(payload)),
              }
            : {}),
          ...(init.cookie ? { cookie: init.cookie } : {}),
          ...(init.csrf !== undefined ? { 'x-csrf-token': init.csrf } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolveCall({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectCall);
    req.end(payload);
  });
}

async function login(port: number, account: string, password: string) {
  const boot = await httpCall(port, '/management/auth/bootstrap');
  assert.equal(boot.status, 200);
  const setCookie = Array.isArray(boot.headers['set-cookie'])
    ? boot.headers['set-cookie'][0]
    : boot.headers['set-cookie'];
  const controlCookie = setCookie?.split(';')[0] ?? '';
  const controlCsrf = (JSON.parse(boot.text) as { csrf: string }).csrf;
  const auth = await httpCall(port, '/management/auth/login', {
    method: 'POST',
    cookie: controlCookie,
    body: { account, password, csrf: controlCsrf },
  });
  assert.equal(auth.status, 200);
  const authCookieHeader = Array.isArray(auth.headers['set-cookie'])
    ? auth.headers['set-cookie'][0]
    : auth.headers['set-cookie'];
  return {
    cookie: authCookieHeader?.split(';')[0] ?? '',
    csrf: (JSON.parse(auth.text) as { csrf: string }).csrf,
  };
}

test('native free-tier provider onboarding, encrypted custody, quota caps, cooldowns, and IAM-scoped Overview quota summary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iamrouter-provider-quota-'));
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
    await db.exec(
      await readFile(
        resolve(process.cwd(), 'contracts/sql/encrypted-provider-storage.sql'),
        'utf8',
      ),
    );
    await db.exec(
      await readFile(
        resolve(process.cwd(), 'contracts/sql/management-provider-accounts.sql'),
        'utf8',
      ),
    );

    const adminPrincipal = 'human:quota.admin';
    const memberPrincipal = 'human:quota.member';
    const adminPassword = 'synthetic-admin-password-1184';
    const memberPassword = 'synthetic-member-password-1184';

    await db.exec(
      `INSERT INTO iam_principals VALUES ('${adminPrincipal}','human',true), ('${memberPrincipal}','human',true)`,
    );
    const store = createBuiltinManagementStore(pgliteConnection(db));
    await store.enroll(
      'quota.admin',
      adminPrincipal,
      await hashManagementPassword(adminPassword),
      'v1',
    );
    await store.enroll(
      'quota.member',
      memberPrincipal,
      await hashManagementPassword(memberPassword),
      'v1',
    );

    await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
      'admin-all',
      'v1',
      JSON.stringify([
        {
          effect: 'Allow',
          actions: [
            'routing:ReadConfiguration',
            'routing:WriteConfiguration',
            'usage:ReadAll',
            'usage:ReadSelf',
          ],
          resources: ['routing-configuration:organization', 'principal:*'],
        },
      ]),
    ]);
    await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
      'member-self',
      'v1',
      JSON.stringify([
        {
          effect: 'Allow',
          actions: ['usage:ReadSelf'],
          resources: [`principal:${memberPrincipal}`],
        },
      ]),
    ]);
    await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2), ($3,$4)', [
      adminPrincipal,
      'admin-all',
      memberPrincipal,
      'member-self',
    ]);

    const keyHex = randomBytes(32).toString('hex');
    const keyFile = join(dir, 'wrapping-keys.json');
    await writeFile(
      keyFile,
      JSON.stringify({ version: 1, activeKeyId: 'wk-1', keys: { 'wk-1': keyHex } }),
      { encoding: 'utf8', mode: 0o600 },
    );
    await chmod(keyFile, 0o600);

    const now = Date.UTC(2026, 11, 18, 12, 0, 0);
    const port = 49800 + Math.floor(Math.random() * 4000);
    const runtime = await startBuiltinManagementRuntime({
      origin,
      host: '127.0.0.1',
      port,
      now: () => now,
      openConnection: () => pgliteConnection(db),
      providerAccounts: {
        openConnection: () => pgliteConnection(db),
        wrappingKeyFile: keyFile,
      },
    });

    try {
      // Anonymous catalog request is rejected (401)
      assert.equal((await httpCall(port, '/management/v1/providers/catalog')).status, 401);

      const admin = await login(port, 'quota.admin', adminPassword);
      const member = await login(port, 'quota.member', memberPassword);

      // Authenticated catalog returns native free-tier + standard providers with zero secrets
      const catalogRes = await httpCall(port, '/management/v1/providers/catalog', {
        cookie: admin.cookie,
      });
      assert.equal(catalogRes.status, 200);
      const catalogJson = JSON.parse(catalogRes.text) as {
        object: string;
        data: { kind: string; authMechanism: string; defaultQuota: unknown }[];
      };
      assert.equal(catalogJson.object, 'list');
      assert.ok(catalogJson.data.some((p) => p.kind === 'groq'));
      assert.ok(
        catalogJson.data.some(
          (p) => p.kind === 'cloudflare' && p.authMechanism === 'account_id_token',
        ),
      );
      assert.ok(
        catalogJson.data.some((p) => p.kind === 'kilo' && p.authMechanism === 'keyless_or_api_key'),
      );

      // Register free-tier providers, Cloudflare account_id_token, keyless Kilo, capped OpenAI, unlimited Anthropic
      const createAccount = (body: Record<string, unknown>) =>
        httpCall(port, '/management/v1/provider-accounts/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body,
        });

      const groqRes = await createAccount({
        action: 'create',
        accountId: 'acct-groq-main',
        providerKind: 'groq',
        label: 'Groq Free Tier',
        origin: 'https://api.groq.com',
        enabled: true,
        credential: 'synthetic-groq-secret-value',
      });
      assert.equal(groqRes.status, 201, groqRes.text);
      const groqBody = JSON.parse(groqRes.text) as {
        account: {
          billingTier: string;
          quotaUnit: string;
          quotaLimit: number;
          quotaResetPolicy: string;
        };
      };
      assert.equal(groqBody.account.billingTier, 'free');
      assert.equal(groqBody.account.quotaUnit, 'RPD');
      assert.equal(groqBody.account.quotaLimit, 1000);
      assert.equal(groqBody.account.quotaResetPolicy, 'rolling_24h');
      assert.ok(!groqRes.text.includes('synthetic-groq-secret-value'));

      const geminiRes = await createAccount({
        action: 'create',
        accountId: 'acct-gemini-01',
        providerKind: 'google',
        label: 'Gemini AI Studio',
        origin: 'https://generativelanguage.googleapis.com',
        enabled: true,
        credential: 'synthetic-gemini-secret-value',
      });
      assert.equal(geminiRes.status, 201, geminiRes.text);

      const orRes = await createAccount({
        action: 'create',
        accountId: 'acct-or-free-01',
        providerKind: 'openrouter',
        label: 'OpenRouter Free',
        origin: 'https://openrouter.ai',
        enabled: true,
        credential: 'synthetic-openrouter-secret',
      });
      assert.equal(orRes.status, 201, orRes.text);

      // Put OpenRouter Free in cooldown for 42 seconds
      const cdRes = await createAccount({
        action: 'set-cooldown',
        accountId: 'acct-or-free-01',
        cooldownUntilMs: now + 42_000,
      });
      assert.equal(cdRes.status, 200, cdRes.text);

      // Cloudflare account_id_token: stores encrypted "accountId:token" without exposing either
      const cfRes = await createAccount({
        action: 'create',
        accountId: 'acct-cf-01',
        providerKind: 'cloudflare',
        label: 'Cloudflare Edge',
        origin: 'https://api.cloudflare.com',
        enabled: true,
        accountIdentifier: 'cfaccount123456',
        credential: 'synthetic-cf-token-value',
      });
      assert.equal(cfRes.status, 201, cfRes.text);
      assert.ok(!cfRes.text.includes('cfaccount123456'));
      assert.ok(!cfRes.text.includes('synthetic-cf-token-value'));

      const encStore = createEncryptedProviderStore(pgliteConnection(db), async (id) =>
        id === 'wk-1' ? Buffer.from(keyHex, 'hex') : undefined,
      );
      assert.equal(
        await encStore.read('provider-account:acct-cf-01'),
        'cfaccount123456:synthetic-cf-token-value',
      );

      // Keyless Kilo Gateway
      const kiloRes = await createAccount({
        action: 'create',
        accountId: 'acct-kilo-anon',
        providerKind: 'kilo',
        label: 'Kilo Anonymous',
        origin: 'https://api.kilo.ai',
        enabled: true,
        keyless: true,
      });
      assert.equal(kiloRes.status, 201, kiloRes.text);
      assert.equal(await encStore.read('provider-account:acct-kilo-anon'), 'anonymous');

      // User-capped OpenAI (PAYG with explicit daily TPD cap -> billingTier: 'capped')
      const openaiCapRes = await createAccount({
        action: 'create',
        accountId: 'acct-openai-cap',
        providerKind: 'openai',
        label: 'OpenAI Daily Cap',
        origin: 'https://api.openai.com',
        enabled: true,
        credential: 'synthetic-openai-key',
        quotaUnit: 'TPD',
        quotaLimit: 500_000,
        quotaResetPolicy: 'midnight_utc',
      });
      assert.equal(openaiCapRes.status, 201, openaiCapRes.text);
      const openaiCapBody = JSON.parse(openaiCapRes.text) as { account: { billingTier: string } };
      assert.equal(openaiCapBody.account.billingTier, 'capped');

      // Unlimited Anthropic (PAYG with no cap -> MUST BE EXCLUDED from Remaining Quota list)
      const anthropicRes = await createAccount({
        action: 'create',
        accountId: 'acct-anthropic-payg',
        providerKind: 'anthropic',
        label: 'Anthropic Pay-as-you-go',
        origin: 'https://api.anthropic.com',
        enabled: true,
        credential: 'synthetic-anthropic-key',
      });
      assert.equal(anthropicRes.status, 201, anthropicRes.text);

      // Member cannot write provider accounts (403)
      const deniedWrite = await httpCall(port, '/management/v1/provider-accounts/write', {
        method: 'POST',
        cookie: member.cookie,
        csrf: member.csrf,
        body: {
          action: 'set-cooldown',
          accountId: 'acct-groq-main',
          cooldownUntilMs: null,
        },
      });
      assert.equal(deniedWrite.status, 403);

      // Seed usage records across providers for admin and member
      const insertUsage = async (
        requestId: string,
        principalId: string,
        provider: string,
        tokens: number,
        occurredAtMs: number,
      ) => {
        await db.query(
          `INSERT INTO usage_records (request_id, attempt_id, principal_id, occurred_at_ms, record)
           VALUES ($1, $2, $3, $4, $5::jsonb)`,
          [
            requestId,
            `${requestId}-att`,
            principalId,
            occurredAtMs,
            JSON.stringify({
              principalId,
              credentialId: 'cred-1',
              policyVersions: [{ id: 'p1', version: 'v1' }],
              requestId,
              attemptId: `${requestId}-att`,
              modelAlias: `${provider}/default`,
              routeKind: 'managed',
              upstreamModelId: 'model-1',
              selectedCandidateId: `cand-${provider}`,
              actualInferenceProviderId: provider,
              occurredAt: occurredAtMs,
              latencyMs: 250,
              outcome: 'succeeded',
              possiblyBilled: false,
              possibleDuplicate: false,
              usage: {
                status: 'reported',
                promptTokens: Math.floor(tokens * 0.7),
                completionTokens: Math.ceil(tokens * 0.3),
                totalTokens: tokens,
              },
            }),
          ],
        );
      };

      await insertUsage('req-g-1', adminPrincipal, 'google', 88400, now - 60_000);
      await insertUsage('req-q-1', adminPrincipal, 'groq', 49700, now - 50_000);
      await insertUsage('req-q-2', adminPrincipal, 'groq', 10000, now - 40_000);
      await insertUsage('req-o-1', adminPrincipal, 'openrouter', 27600, now - 30_000);
      await insertUsage('req-oa-1', adminPrincipal, 'openai', 80000, now - 20_000);
      await insertUsage('req-an-1', adminPrincipal, 'anthropic', 18400, now - 10_000);
      await insertUsage('req-m-1', memberPrincipal, 'groq', 1200, now - 5_000);

      // Admin Overview: sees global usage, free capacity pool, and quota-limited accounts (excluding unlimited Anthropic!)
      const adminOverviewRes = await httpCall(port, '/management/v1/overview', {
        cookie: admin.cookie,
      });
      assert.equal(adminOverviewRes.status, 200);
      const adminOverview = JSON.parse(adminOverviewRes.text) as {
        scope: string;
        providerUsage: {
          totalTokens: number;
          totalRequests: number;
          providers: {
            providerId: string;
            isFreeTier: boolean;
            tokens: number;
            requests: number;
          }[];
          freePool: {
            unit: string;
            totalCapacity: number;
            totalUsed: number;
            usedPct: number;
            providers: { providerId: string; used: number; limit: number }[];
          };
        };
        providerQuotas: {
          accountId: string;
          providerKind: string;
          kind: string;
          used: number;
          remaining: number;
          limit: number;
          remainingPct: number;
          unit: string;
          status: string;
          cooldownUntilMs: number | null;
        }[];
      };
      assert.equal(adminOverview.scope, 'admin');
      assert.equal(
        adminOverview.providerUsage.totalTokens,
        88400 + 49700 + 10000 + 27600 + 80000 + 18400 + 1200,
      );
      assert.equal(adminOverview.providerUsage.totalRequests, 7);

      // Free RPD capacity pool sums RPD free providers: google (1500) + groq (1000) + openrouter (50) = 2550 RPD
      assert.equal(adminOverview.providerUsage.freePool.unit, 'RPD');
      assert.equal(adminOverview.providerUsage.freePool.totalCapacity, 2550);
      assert.equal(adminOverview.providerUsage.freePool.totalUsed, 5); // 1 google + 3 groq + 1 openrouter

      // Unlimited Anthropic PAYG MUST NOT appear in providerQuotas
      assert.equal(
        adminOverview.providerQuotas.some((q) => q.accountId === 'acct-anthropic-payg'),
        false,
        'unlimited PAYG provider must be excluded from Remaining Quota list',
      );
      // Capped OpenAI MUST appear with remaining = 500000 - 80000 = 420000 TPD
      const openaiQuota = adminOverview.providerQuotas.find(
        (q) => q.accountId === 'acct-openai-cap',
      );
      assert.ok(openaiQuota);
      assert.equal(openaiQuota.kind, 'capped');
      assert.equal(openaiQuota.used, 80_000);
      assert.equal(openaiQuota.remaining, 420_000);
      assert.equal(openaiQuota.unit, 'TPD');
      assert.equal(openaiQuota.status, 'ok');

      // Cooldown OpenRouter Free MUST report status 'out' with cooldownUntilMs
      const orQuota = adminOverview.providerQuotas.find((q) => q.accountId === 'acct-or-free-01');
      assert.ok(orQuota);
      assert.equal(orQuota.status, 'out');
      assert.equal(orQuota.cooldownUntilMs, now + 42_000);

      // Strict IAM isolation: member sees ONLY their own 1,200 tokens and ZERO org providerQuotas
      const memberOverviewRes = await httpCall(port, '/management/v1/overview', {
        cookie: member.cookie,
      });
      assert.equal(memberOverviewRes.status, 200);
      const memberOverview = JSON.parse(memberOverviewRes.text) as typeof adminOverview;
      assert.equal(memberOverview.scope, 'self');
      assert.equal(memberOverview.providerUsage.totalTokens, 1200);
      assert.equal(memberOverview.providerUsage.totalRequests, 1);
      assert.deepEqual(memberOverview.providerQuotas, []);
      assert.equal(memberOverview.providerUsage.freePool.totalCapacity, 0);
    } finally {
      await runtime.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
