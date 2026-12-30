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
import { readOverviewSummary } from '../src/management/overview-summary.ts';
import { createEncryptedProviderStore } from '../src/storage/encrypted-provider-storage.ts';
import type { PostgresConnection } from '../src/storage/postgres-connection.ts';
import { buildUsageRecord } from '../src/usage/record-usage.ts';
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
      assert.equal(catalogJson.data.find((p) => p.kind === 'google')?.defaultQuota, null);
      assert.ok(
        catalogJson.data.some(
          (p) => p.kind === 'cloudflare' && p.authMechanism === 'account_id_token',
        ),
      );
      for (const inactive of ['kilo', 'custom', 'openrouter', 'puter', 'aihorde']) {
        assert.equal(
          catalogJson.data.some((p) => p.kind === inactive),
          false,
          `${inactive} must not be selectable`,
        );
      }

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
        accountId: 'google-gemini-01',
        providerKind: 'google',
        label: 'Gemini AI Studio',
        origin: 'https://generativelanguage.googleapis.com',
        enabled: true,
        credential: 'synthetic-gemini-secret-value',
      });
      assert.equal(geminiRes.status, 201, geminiRes.text);
      const geminiBody = JSON.parse(geminiRes.text) as {
        account: {
          billingTier: string;
          quotaUnit: string | null;
          quotaLimit: number | null;
          quotaResetPolicy: string | null;
        };
      };
      assert.equal(geminiBody.account.billingTier, 'payg');
      assert.equal(geminiBody.account.quotaUnit, null);
      assert.equal(geminiBody.account.quotaLimit, null);
      assert.equal(geminiBody.account.quotaResetPolicy, null);

      const geminiPaygRes = await createAccount({
        action: 'create',
        accountId: 'acct-gemini-payg',
        providerKind: 'google',
        label: 'Gemini PAYG',
        origin: 'https://generativelanguage.googleapis.com',
        enabled: true,
        credential: 'synthetic-gemini-payg-secret',
        billingTier: 'payg',
      });
      assert.equal(geminiPaygRes.status, 201, geminiPaygRes.text);
      const geminiPaygBody = JSON.parse(geminiPaygRes.text) as typeof geminiBody;
      assert.equal(geminiPaygBody.account.billingTier, 'payg');
      assert.equal(geminiPaygBody.account.quotaLimit, null);

      const geminiCappedRes = await createAccount({
        action: 'create',
        accountId: 'acct-gemini-capped',
        providerKind: 'google',
        label: 'Gemini Explicit Cap',
        origin: 'https://generativelanguage.googleapis.com',
        enabled: true,
        credential: 'synthetic-gemini-capped-secret',
        quotaUnit: 'RPD',
        quotaLimit: 1500,
        quotaResetPolicy: 'midnight_pt',
      });
      assert.equal(geminiCappedRes.status, 201, geminiCappedRes.text);
      const geminiCappedBody = JSON.parse(geminiCappedRes.text) as typeof geminiBody;
      assert.equal(geminiCappedBody.account.billingTier, 'capped');
      assert.equal(geminiCappedBody.account.quotaUnit, 'RPD');
      assert.equal(geminiCappedBody.account.quotaLimit, 1500);
      assert.equal(geminiCappedBody.account.quotaResetPolicy, 'midnight_pt');

      const orRes = await createAccount({
        action: 'create',
        accountId: 'acct-or-free-01',
        providerKind: 'openrouter',
        label: 'OpenRouter Free',
        origin: 'https://openrouter.ai',
        enabled: true,
        credential: 'synthetic-openrouter-secret',
      });
      assert.equal(orRes.status, 400, orRes.text);
      const legacy = await createAccount({
        action: 'create',
        accountId: 'acct-or-free-01',
        providerKind: 'cerebras',
        label: 'Historical fixture',
        origin: 'https://api.cerebras.ai',
        enabled: true,
        credential: 'synthetic-legacy-key',
        billingTier: 'free',
        quotaUnit: 'RPD',
        quotaLimit: 50,
        quotaResetPolicy: 'midnight_utc',
      });
      assert.equal(legacy.status, 201, legacy.text);
      await db.query(
        "UPDATE management_provider_accounts SET provider_kind='openrouter',origin='https://openrouter.ai',label='OpenRouter Free',cooldown_until_ms=$1 WHERE account_id='acct-or-free-01'",
        [now + 42_000],
      );
      const cdRes = await createAccount({
        action: 'set-cooldown',
        accountId: 'acct-or-free-01',
        cooldownUntilMs: now + 42_000,
      });
      assert.equal(cdRes.status, 400, 'closed rows reject cooldown writes');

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

      // Unverified B-only keyless provider and custom connections are closed for creation
      for (const [body, accountId] of [
        [
          {
            action: 'create',
            accountId: 'acct-kilo-anon',
            providerKind: 'kilo',
            label: 'Kilo Anonymous',
            origin: 'https://api.kilo.ai',
            enabled: true,
            keyless: true,
          },
          'acct-kilo-anon',
        ],
        [
          {
            action: 'create',
            accountId: 'acct-custom-keyless',
            providerKind: 'custom',
            label: 'Custom Keyless',
            origin: 'https://open.example.com',
            enabled: true,
            keyless: true,
          },
          'acct-custom-keyless',
        ],
        [
          {
            action: 'create',
            accountId: 'acct-custom-encrypted',
            providerKind: 'custom',
            label: 'Custom Encrypted',
            origin: 'https://vllm.example.com',
            enabled: true,
            credential: 'synthetic-custom-vllm-secret',
            quotaUnit: 'TPM',
            quotaLimit: 120_000,
            quotaResetPolicy: 'rolling_1m',
          },
          'acct-custom-encrypted',
        ],
      ] as const) {
        const result = await createAccount(body as Record<string, unknown>);
        assert.equal(result.status, 400, `${accountId}: ${result.text}`);
        assert.equal(await encStore.read(`provider-account:${accountId}`), undefined);
      }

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
        accountId?: string,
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
              selectedCandidateId: accountId ?? `cand-${provider}`,
              actualInferenceProviderId: accountId ?? provider,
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

      await insertUsage(
        'req-g-1',
        adminPrincipal,
        'google',
        88400,
        now - 60_000,
        'google-gemini-01',
      );
      await insertUsage('req-q-1', adminPrincipal, 'groq', 49700, now - 50_000, 'acct-groq-main');
      await insertUsage('req-q-2', adminPrincipal, 'groq', 10000, now - 40_000, 'acct-groq-main');
      await insertUsage(
        'req-o-1',
        adminPrincipal,
        'openrouter',
        27600,
        now - 30_000,
        'acct-or-free-01',
      );
      await insertUsage(
        'req-oa-1',
        adminPrincipal,
        'openai',
        80000,
        now - 20_000,
        'acct-openai-cap',
      );
      await insertUsage(
        'req-an-1',
        adminPrincipal,
        'anthropic',
        18400,
        now - 10_000,
        'acct-anthropic-payg',
      );
      await insertUsage('req-m-1', memberPrincipal, 'groq', 1200, now - 5_000, 'acct-groq-main');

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
            billingTier: string;
            isFreeTier: boolean;
            tokens: number;
            requests: number;
          }[];
          freePool: {
            unit: string;
            totalCapacity: number;
            totalUsed: number;
            usedPct: number;
            otherUnitCount: number;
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

      // Default and explicit PAYG Google accounts are uncapped and not free-tier.
      const googleUsage = adminOverview.providerUsage.providers.find(
        (provider) => provider.providerId === 'google',
      );
      assert.ok(googleUsage);
      assert.equal(googleUsage.billingTier, 'payg');
      assert.equal(googleUsage.isFreeTier, false);
      assert.equal(
        adminOverview.providerQuotas.some((q) => q.accountId === 'google-gemini-01'),
        false,
        'default uncapped Google account must be excluded from Remaining Quota list',
      );
      assert.equal(
        adminOverview.providerQuotas.some((q) => q.accountId === 'acct-gemini-payg'),
        false,
        'explicit PAYG Google account must be excluded from Remaining Quota list',
      );
      const geminiCappedQuota = adminOverview.providerQuotas.find(
        (q) => q.accountId === 'acct-gemini-capped',
      );
      assert.ok(geminiCappedQuota);
      assert.equal(geminiCappedQuota.kind, 'capped');
      assert.equal(geminiCappedQuota.limit, 1500);
      assert.equal(geminiCappedQuota.unit, 'RPD');

      // Free RPD capacity pool sums RPD free providers: groq (1000) + openrouter (50) = 1050 RPD
      assert.equal(adminOverview.providerUsage.freePool.unit, 'RPD');
      assert.equal(adminOverview.providerUsage.freePool.totalCapacity, 1050);
      assert.equal(adminOverview.providerUsage.freePool.totalUsed, 4); // 3 groq + 1 openrouter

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

      // Strict IAM isolation: member without routing:ReadConfiguration is denied on /providers/catalog (403 + durable audit)
      const memberCatalogRes = await httpCall(port, '/management/v1/providers/catalog', {
        cookie: member.cookie,
      });
      assert.equal(memberCatalogRes.status, 403);
      const catalogDenialAudit = await db.query(
        `SELECT operation, outcome, actor_id FROM iam_management_audit WHERE operation = 'providers:catalog:read' AND outcome = 'denied'`,
      );
      assert.ok(
        catalogDenialAudit.rows.length >= 1,
        'denied /providers/catalog request must record durable denial audit',
      );

      // P1 SSRF & origin pinning: non-canonical origin for catalog provider and private/loopback origin for custom are rejected (400)
      const badGroqOriginRes = await createAccount({
        action: 'create',
        accountId: 'acct-groq-ssrf',
        providerKind: 'groq',
        label: 'Groq Spoofed Origin',
        origin: 'https://169.254.169.254',
        enabled: true,
        credential: 'synthetic-groq-key',
      });
      assert.equal(badGroqOriginRes.status, 400);

      const badCustomLoopbackRes = await createAccount({
        action: 'create',
        accountId: 'acct-custom-loopback',
        providerKind: 'custom',
        label: 'Custom Loopback',
        origin: 'https://127.0.0.1',
        enabled: true,
        credential: 'synthetic-custom-key',
      });
      assert.equal(badCustomLoopbackRes.status, 400);

      // P2-5 Cloudflare accountIdentifier validation & :only-token rejection
      const badCfIdentRes = await createAccount({
        action: 'create',
        accountId: 'acct-cf-bad-ident',
        providerKind: 'cloudflare',
        label: 'Bad CF Ident',
        origin: 'https://api.cloudflare.com',
        enabled: true,
        accountIdentifier: 'a.bc',
        credential: 'synthetic-cf-token',
      });
      assert.equal(badCfIdentRes.status, 400);

      const badCfColonOnlyRes = await createAccount({
        action: 'create',
        accountId: 'acct-cf-colon-only',
        providerKind: 'cloudflare',
        label: 'Bad CF Colon Only',
        origin: 'https://api.cloudflare.com',
        enabled: true,
        credential: ':only-token',
      });
      assert.equal(badCfColonOnlyRes.status, 400);

      // P2-5 Cloudflare credential rotation supports accountIdentifier cleanly and rejects :only-token
      const badCfRotateRes = await createAccount({
        action: 'rotate-credential',
        accountId: 'acct-cf-01',
        credential: ':only-token',
      });
      assert.equal(badCfRotateRes.status, 400);

      const goodCfRotateRes = await createAccount({
        action: 'rotate-credential',
        accountId: 'acct-cf-01',
        accountIdentifier: 'cfaccount987654',
        credential: 'synthetic-cf-rotated-token',
      });
      assert.equal(goodCfRotateRes.status, 200, goodCfRotateRes.text);
      assert.equal(
        await encStore.read('provider-account:acct-cf-01'),
        'cfaccount987654:synthetic-cf-rotated-token',
      );

      // P2-4 Explicit quotaLimit: null on create honors unlimited without re-applying catalog default
      const unlimitedGroqRes = await createAccount({
        action: 'create',
        accountId: 'acct-groq-unlim',
        providerKind: 'groq',
        label: 'Groq Unlimited Override',
        origin: 'https://api.groq.com',
        enabled: true,
        credential: 'synthetic-groq-unlim',
        quotaLimit: null,
        quotaUnit: null,
        quotaResetPolicy: null,
      });
      assert.equal(unlimitedGroqRes.status, 201, unlimitedGroqRes.text);
      const unlimitedGroqBody = JSON.parse(unlimitedGroqRes.text) as {
        account: {
          quotaLimit: number | null;
          quotaUnit: string | null;
          quotaResetPolicy: string | null;
        };
      };
      assert.equal(unlimitedGroqBody.account.quotaLimit, null);
      assert.equal(unlimitedGroqBody.account.quotaUnit, null);
      assert.equal(unlimitedGroqBody.account.quotaResetPolicy, null);

      // P2-4 Updating unlimited PAYG with quotaLimit only defaults quotaUnit & quotaResetPolicy (never null)
      const capAnthropicRes = await createAccount({
        action: 'update',
        accountId: 'acct-anthropic-payg',
        label: 'Anthropic Capped',
        enabled: true,
        quotaLimit: 25_000,
      });
      assert.equal(capAnthropicRes.status, 200, capAnthropicRes.text);
      const capAnthropicBody = JSON.parse(capAnthropicRes.text) as {
        account: {
          billingTier: string;
          quotaLimit: number | null;
          quotaUnit: string | null;
          quotaResetPolicy: string | null;
        };
      };
      assert.equal(capAnthropicBody.account.billingTier, 'capped');
      assert.equal(capAnthropicBody.account.quotaLimit, 25_000);
      assert.equal(capAnthropicBody.account.quotaUnit, 'RPD');
      assert.equal(capAnthropicBody.account.quotaResetPolicy, 'midnight_utc');
      // Revert Anthropic back to unlimited PAYG for the remaining assertions below
      const revertAnthropicRes = await createAccount({
        action: 'update',
        accountId: 'acct-anthropic-payg',
        label: 'Anthropic Pay-as-you-go',
        enabled: true,
        quotaLimit: null,
        quotaUnit: null,
        quotaResetPolicy: null,
      });
      assert.equal(revertAnthropicRes.status, 200, revertAnthropicRes.text);

      // P3 multi-unit freePool reports otherUnitCount (Cloudflare NEURONS_DAY only) and does not count requests as neurons
      assert.equal(adminOverview.providerUsage.freePool.otherUnitCount, 1);
      const cfQuota = adminOverview.providerQuotas.find((q) => q.accountId === 'acct-cf-01');
      assert.ok(cfQuota);
      assert.equal(cfQuota.unit, 'NEURONS_DAY');
      assert.equal(cfQuota.used, 0);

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

      // P2-6 Scope mismatch guard: self-scoped principal with routing:ReadConfiguration (without usage:ReadAll) MUST NOT get org providerQuotas
      const routingReaderPrincipal = 'human:routing-reader';
      const routingReaderPassword = 'Routing-Reader-Password-12345!';
      await db.exec(`INSERT INTO iam_principals VALUES ('${routingReaderPrincipal}','human',true)`);
      await store.enroll(
        'quota.routing.reader',
        routingReaderPrincipal,
        await hashManagementPassword(routingReaderPassword),
        'v1',
      );
      await db.query('INSERT INTO iam_policies VALUES ($1,$2,$3::jsonb)', [
        'pol-routing-reader',
        'v1',
        JSON.stringify([
          {
            effect: 'Allow',
            actions: ['usage:ReadSelf', 'reservations:ReadSelf'],
            resources: [`principal:${routingReaderPrincipal}`],
          },
          {
            effect: 'Allow',
            actions: ['routing:ReadConfiguration'],
            resources: ['routing-configuration:organization'],
          },
        ]),
      ]);
      await db.query('INSERT INTO iam_principal_policies VALUES ($1,$2)', [
        routingReaderPrincipal,
        'pol-routing-reader',
      ]);
      const rrSession = await login(port, 'quota.routing.reader', routingReaderPassword);
      // Routing reader CAN read /providers/catalog (has routing:ReadConfiguration)
      const rrCatalogRes = await httpCall(port, '/management/v1/providers/catalog', {
        cookie: rrSession.cookie,
      });
      assert.equal(rrCatalogRes.status, 200);
      // Routing reader MUST NOT get org-wide providerQuotas mixed with self-scoped usage
      const rrOverviewRes = await httpCall(port, '/management/v1/overview', {
        cookie: rrSession.cookie,
      });
      assert.equal(rrOverviewRes.status, 200);
      const rrOverview = JSON.parse(rrOverviewRes.text) as typeof adminOverview;
      assert.equal(rrOverview.scope, 'self');
      assert.deepEqual(rrOverview.providerQuotas, []);
      assert.equal(rrOverview.providerUsage.freePool.totalCapacity, 0);

      // Historical closed/custom origins cannot be created or rebound; active accounts retain rotation and delete
      const customEncRes = await createAccount({
        action: 'create',
        accountId: 'custom-vllm-prod',
        providerKind: 'custom',
        label: 'Custom vLLM Cluster',
        origin: 'https://vllm.example.com',
        enabled: true,
        credential: 'synthetic-custom-vllm-secret',
        quotaUnit: 'TPM',
        quotaLimit: 120_000,
        quotaResetPolicy: 'rolling_1m',
      });
      assert.equal(customEncRes.status, 400);
      assert.ok(!customEncRes.text.includes('synthetic-custom-vllm-secret'));

      const pinnedOverrideRes = await createAccount({
        action: 'update',
        accountId: 'acct-groq-main',
        label: 'Groq Spoof',
        enabled: true,
        origin: 'https://evil.example.com',
      });
      assert.equal(pinnedOverrideRes.status, 400);

      // Rotation on an active provider account still works and remains write-only.
      const rotateGroqRes = await createAccount({
        action: 'rotate-credential',
        accountId: 'acct-groq-main',
        credential: 'synthetic-groq-rotated',
      });
      assert.equal(rotateGroqRes.status, 200, rotateGroqRes.text);
      assert.equal(
        await encStore.read('provider-account:acct-groq-main'),
        'synthetic-groq-rotated',
      );
      assert.ok(!rotateGroqRes.text.includes('synthetic-groq-rotated'));

      const tempRes = await createAccount({
        action: 'create',
        accountId: 'acct-groq-temp',
        providerKind: 'groq',
        label: 'Temporary Groq',
        origin: 'https://api.groq.com',
        enabled: true,
        credential: 'synthetic-groq-temp',
      });
      assert.equal(tempRes.status, 201, tempRes.text);
      assert.equal(await encStore.read('provider-account:acct-groq-temp'), 'synthetic-groq-temp');

      // Delete action: unauthorized member is denied (403)
      const memberDeleteRes = await httpCall(port, '/management/v1/provider-accounts/write', {
        method: 'POST',
        cookie: member.cookie,
        csrf: member.csrf,
        body: { action: 'delete', accountId: 'acct-groq-temp' },
      });
      assert.equal(memberDeleteRes.status, 403);

      // Authorized admin delete removes account AND encrypted envelope and records durable audit
      const deleteRes = await createAccount({
        action: 'delete',
        accountId: 'acct-groq-temp',
      });
      assert.equal(deleteRes.status, 200, deleteRes.text);
      assert.equal(await encStore.read('provider-account:acct-groq-temp'), undefined);
      const deleteAudit = await db.query(
        `SELECT operation, outcome, account_id FROM management_provider_account_audit WHERE operation = 'delete' AND account_id = 'acct-groq-temp' AND outcome = 'allowed'`,
      );
      assert.equal(deleteAudit.rows.length, 1);

      // Second delete returns 404 not_found
      const deleteAgainRes = await createAccount({
        action: 'delete',
        accountId: 'acct-groq-temp',
      });
      assert.equal(deleteAgainRes.status, 404);
    } finally {
      await runtime.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

const GOOGLE_OVERVIEW_NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

function overviewGoogleAccount(
  accountId: string,
  billingTier: 'free' | 'payg' | 'capped',
  quota: { unit?: string; limit?: string | null; resetPolicy?: string } = {},
  enabled = true,
) {
  return {
    account_id: accountId,
    provider_kind: 'google',
    label: accountId,
    enabled,
    billing_tier: billingTier,
    quota_unit: quota.unit ?? null,
    quota_limit: quota.limit ?? null,
    quota_reset_policy: quota.resetPolicy ?? null,
    cooldown_until_ms: null,
  };
}

function overviewGoogleUsage(input: {
  requestId: string;
  accountId: string;
  actualInferenceProviderId?: string;
  selectedCandidateId?: string;
}) {
  return buildUsageRecord({
    principalId: 'human:overview-admin',
    credentialId: 'cred-google-overview',
    policyVersions: [{ id: 'overview-admin', version: 'v1' }],
    requestId: input.requestId,
    attemptId: `${input.requestId}-att`,
    modelAlias: 'google/default',
    routeKind: 'managed',
    upstreamModelId: 'gemini-3-flash',
    selectedCandidateId: input.selectedCandidateId ?? input.accountId,
    actualInferenceProviderId: input.actualInferenceProviderId ?? input.accountId,
    occurredAt: GOOGLE_OVERVIEW_NOW - 60_000,
    latencyMs: 100,
    outcome: 'succeeded',
    possiblyBilled: false,
    possibleDuplicate: false,
    providerUsage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
  });
}

test('Google Overview usage tier follows contributing accounts across ID order and mixed traffic', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE management_provider_accounts (
    account_id text PRIMARY KEY, provider_kind text, label text, enabled boolean,
    billing_tier text, quota_unit text, quota_limit bigint, quota_reset_policy text,
    cooldown_until_ms bigint
  )`);
  const admin = {
    id: 'human:overview-admin',
    statements: [{ effect: 'Allow' as const, actions: ['*'], resources: ['*'] }],
    policyVersions: [],
  };
  const readGoogleOverview = async (
    accounts: readonly ReturnType<typeof overviewGoogleAccount>[],
    records: readonly ReturnType<typeof overviewGoogleUsage>[],
  ) => {
    await db.exec('TRUNCATE management_provider_accounts');
    await db.query(
      'INSERT INTO management_provider_accounts SELECT * FROM json_populate_recordset(NULL::management_provider_accounts, $1::json)',
      [JSON.stringify(accounts)],
    );
    const result = await readOverviewSummary(
      {
        async query(sql, params) {
          if (sql.includes('FROM usage_records'))
            return { rows: records.map((record) => ({ record })) };
          if (sql.includes('FROM reservation_principals')) return { rows: [] };
          return db.query(sql, [...params]);
        },
      },
      admin,
      GOOGLE_OVERVIEW_NOW,
    );
    assert.equal(result.status, 'ok');
    if (result.status !== 'ok') throw new Error('expected Overview success');
    const usage = result.body.providerUsage.providers.find((row) => row.providerId === 'google');
    assert.ok(usage);
    const legacyQuotas = result.body.providerQuotas.filter((row) => row.providerKind === 'google');
    const googlePool = result.body.providerUsage.freePool.providers.find(
      (row) => row.providerId === 'google',
    );
    return { body: result.body, usage, legacyQuotas, googlePool };
  };
  const payg = overviewGoogleAccount('google-b', 'payg');
  const legacyZ = overviewGoogleAccount('google-z', 'free', {
    unit: 'RPD',
    limit: '1500',
    resetPolicy: 'midnight_pt',
  });
  const legacy0 = overviewGoogleAccount('google-0', 'free', {
    unit: 'RPD',
    limit: '1500',
    resetPolicy: 'midnight_pt',
  });

  for (const count of [255, 256]) {
    await t.test(`enabled capacity after ${count} disabled accounts`, async () => {
      const disabled = Array.from({ length: count }, (_, i) =>
        overviewGoogleAccount(`google-a${i}`, 'payg', {}, false),
      );
      const result = await readGoogleOverview(
        [...disabled, legacyZ],
        [overviewGoogleUsage({ requestId: 'google-active', accountId: 'google-z' })],
      );
      assert.equal(result.usage.billingTier, 'free');
      assert.equal(result.usage.isFreeTier, true);
      assert.equal(result.googlePool?.used, 1);
      assert.equal(result.googlePool?.limit, 1500);
    });
  }

  const candidateOnly = await readGoogleOverview(
    [legacyZ],
    [
      overviewGoogleUsage({ requestId: 'google-explicit', accountId: 'google-z' }),
      {
        ...overviewGoogleUsage({ requestId: 'google-candidate', accountId: 'google-z' }),
        actualInferenceProviderId: null,
      },
    ],
  );
  assert.equal(candidateOnly.legacyQuotas[0]?.used, 2);

  const trailingLegacy = await readGoogleOverview(
    [payg, legacyZ],
    [overviewGoogleUsage({ requestId: 'google-payg-z', accountId: 'google-b' })],
  );
  assert.equal(trailingLegacy.usage.billingTier, 'payg');
  assert.equal(trailingLegacy.usage.isFreeTier, false);
  assert.equal(trailingLegacy.legacyQuotas.length, 1);
  assert.equal(trailingLegacy.legacyQuotas[0]?.accountId, 'google-z');
  assert.equal(trailingLegacy.legacyQuotas[0]?.kind, 'free');
  assert.equal(trailingLegacy.legacyQuotas[0]?.limit, 1500);
  assert.equal(trailingLegacy.legacyQuotas[0]?.used, 0);
  assert.equal(trailingLegacy.body.providerUsage.freePool.totalCapacity, 1500);
  assert.equal(trailingLegacy.googlePool?.limit, 1500);

  const leadingLegacy = await readGoogleOverview(
    [payg, legacy0],
    [
      overviewGoogleUsage({
        requestId: 'google-payg-0',
        accountId: 'google-b',
        actualInferenceProviderId: 'google',
        selectedCandidateId: 'google-b',
      }),
    ],
  );
  assert.equal(leadingLegacy.usage.billingTier, 'payg');
  assert.equal(leadingLegacy.usage.isFreeTier, false);
  assert.equal(leadingLegacy.legacyQuotas.length, 1);
  assert.equal(leadingLegacy.legacyQuotas[0]?.accountId, 'google-0');
  assert.equal(leadingLegacy.legacyQuotas[0]?.limit, 1500);
  assert.equal(leadingLegacy.body.providerUsage.freePool.totalCapacity, 1500);

  const mixed = await readGoogleOverview(
    [payg, legacyZ],
    [
      overviewGoogleUsage({ requestId: 'google-mixed-b', accountId: 'google-b' }),
      overviewGoogleUsage({ requestId: 'google-mixed-z', accountId: 'google-z' }),
    ],
  );
  assert.equal(mixed.usage.tokens, 20);
  assert.equal(mixed.usage.requests, 2);
  assert.equal(mixed.usage.billingTier, 'payg');
  assert.equal(mixed.usage.isFreeTier, false);
  assert.equal(mixed.legacyQuotas[0]?.limit, 1500);
  assert.equal(mixed.legacyQuotas[0]?.used, 1);
  assert.equal(mixed.body.providerUsage.freePool.totalCapacity, 1500);
  assert.equal(mixed.body.providerUsage.freePool.totalUsed, 1);

  const freeOnly = await readGoogleOverview(
    [payg, legacyZ],
    [overviewGoogleUsage({ requestId: 'google-free-z', accountId: 'google-z' })],
  );
  assert.equal(freeOnly.usage.billingTier, 'free');
  assert.equal(freeOnly.usage.isFreeTier, true);
  assert.equal(freeOnly.legacyQuotas[0]?.used, 1);

  const googleOrders = [
    { legacyId: 'google-z', legacy: legacyZ, accounts: [payg, legacyZ] },
    { legacyId: 'google-0', legacy: legacy0, accounts: [payg, legacy0] },
  ] as const;
  for (const { legacyId, legacy, accounts } of googleOrders) {
    const distinctFree = await readGoogleOverview(accounts, [
      overviewGoogleUsage({
        requestId: `google-distinct-free-${legacyId}`,
        accountId: legacyId,
        actualInferenceProviderId: legacyId,
        selectedCandidateId: `model/${legacyId}/gemini-3-flash`,
      }),
    ]);
    assert.equal(distinctFree.usage.billingTier, 'free');
    assert.equal(distinctFree.usage.isFreeTier, true);
    assert.equal(distinctFree.legacyQuotas.length, 1);
    assert.equal(distinctFree.legacyQuotas[0]?.accountId, legacyId);
    assert.equal(distinctFree.legacyQuotas[0]?.used, 1);
    assert.equal(distinctFree.legacyQuotas[0]?.remaining, 1499);
    assert.equal(distinctFree.legacyQuotas[0]?.limit, 1500);
    assert.equal(distinctFree.body.providerUsage.freePool.totalUsed, 1);
    assert.equal(distinctFree.body.providerUsage.freePool.totalCapacity, 1500);

    const distinctMixed = await readGoogleOverview(accounts, [
      overviewGoogleUsage({
        requestId: `google-distinct-mixed-payg-${legacyId}`,
        accountId: 'google-b',
        actualInferenceProviderId: 'google-b',
        selectedCandidateId: 'model/google-b/gemini-3-flash',
      }),
      overviewGoogleUsage({
        requestId: `google-distinct-mixed-free-${legacyId}`,
        accountId: legacyId,
        actualInferenceProviderId: legacyId,
        selectedCandidateId: `model/${legacyId}/gemini-3-flash`,
      }),
    ]);
    assert.equal(distinctMixed.usage.tokens, 20);
    assert.equal(distinctMixed.usage.requests, 2);
    assert.equal(distinctMixed.usage.billingTier, 'payg');
    assert.equal(distinctMixed.usage.isFreeTier, false);
    assert.equal(distinctMixed.legacyQuotas.length, 1);
    assert.equal(distinctMixed.legacyQuotas[0]?.accountId, legacyId);
    assert.equal(distinctMixed.legacyQuotas[0]?.used, 1);
    assert.equal(distinctMixed.legacyQuotas[0]?.remaining, 1499);
    assert.equal(distinctMixed.body.providerUsage.freePool.totalUsed, 1);
    assert.equal(distinctMixed.body.providerUsage.freePool.totalCapacity, 1500);

    await t.test(`removed google-b with model ID matching ${legacyId}`, async () => {
      const collision = await readGoogleOverview(
        [legacy],
        [
          overviewGoogleUsage({
            requestId: `google-collision-${legacyId}`,
            accountId: 'google-b',
            selectedCandidateId: legacyId,
          }),
        ],
      );
      assert.equal(collision.usage.billingTier, 'payg');
      assert.equal(collision.usage.isFreeTier, false);
      assert.equal(collision.legacyQuotas[0]?.accountId, legacyId);
      assert.equal(collision.legacyQuotas[0]?.used, 0);
      assert.equal(collision.legacyQuotas[0]?.limit, 1500);
    });

    const disabledPayg = await readGoogleOverview(
      [overviewGoogleAccount('google-b', 'payg', {}, false), legacy],
      [
        overviewGoogleUsage({
          requestId: `google-disabled-payg-${legacyId}`,
          accountId: 'google-b',
          actualInferenceProviderId: 'google-b',
          selectedCandidateId: 'model/google-b/gemini-3-flash',
        }),
      ],
    );
    assert.equal(disabledPayg.usage.billingTier, 'payg');
    assert.equal(disabledPayg.usage.isFreeTier, false);
    assert.equal(disabledPayg.legacyQuotas.length, 1);
    assert.equal(disabledPayg.legacyQuotas[0]?.accountId, legacyId);
    assert.equal(disabledPayg.legacyQuotas[0]?.used, 0);
    assert.equal(disabledPayg.body.providerUsage.freePool.totalUsed, 0);

    const unknownAccount = await readGoogleOverview(
      [legacy],
      [
        overviewGoogleUsage({
          requestId: `google-unknown-account-${legacyId}`,
          accountId: 'google-unknown',
          actualInferenceProviderId: 'google-unknown',
          selectedCandidateId: 'model/google-unknown/gemini-3-flash',
        }),
      ],
    );
    assert.equal(unknownAccount.usage.billingTier, 'payg');
    assert.equal(unknownAccount.usage.isFreeTier, false);
    assert.equal(unknownAccount.legacyQuotas.length, 1);
    assert.equal(unknownAccount.legacyQuotas[0]?.accountId, legacyId);
    assert.equal(unknownAccount.legacyQuotas[0]?.used, 0);
    assert.equal(unknownAccount.body.providerUsage.freePool.totalUsed, 0);

    const disabledFreeIdle = await readGoogleOverview(
      [
        overviewGoogleAccount(
          legacyId,
          'free',
          { unit: 'RPD', limit: '1500', resetPolicy: 'midnight_pt' },
          false,
        ),
      ],
      [
        overviewGoogleUsage({
          requestId: `google-disabled-free-${legacyId}`,
          accountId: legacyId,
          actualInferenceProviderId: legacyId,
          selectedCandidateId: `model/${legacyId}/gemini-3-flash`,
        }),
      ],
    );
    assert.equal(disabledFreeIdle.usage.billingTier, 'free');
    assert.equal(disabledFreeIdle.usage.isFreeTier, true);
    assert.equal(disabledFreeIdle.legacyQuotas.length, 0);
    assert.equal(disabledFreeIdle.body.providerUsage.freePool.totalCapacity, 0);
    assert.equal(disabledFreeIdle.body.providerUsage.freePool.totalUsed, 0);
  }
});
