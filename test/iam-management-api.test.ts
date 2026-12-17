import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { createChatHandler } from '../src/gateway/chat-handler.ts';
import {
  createTokenManagementCoordinator,
  TokenManagementDenied,
} from '../src/gateway/token-management.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import {
  bootstrapFirstOwner,
  createBuiltinManagementStore,
} from '../src/identity/postgres-builtin-management.ts';
import { resolveOverviewPermissions } from '../src/management/overview-summary.ts';
import { POLICY_DOCUMENT_VERSION, parsePolicyDocument } from '../src/policy/policy-document.ts';
import { createPostgresUsageLedger } from '../src/usage/postgres-ledger.ts';
import { buildUsageRecord } from '../src/usage/record-usage.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';

const origin = 'https://management.synthetic.test';
const adminPassword = 'synthetic-admin-password-12345';
const userPassword = 'synthetic-regular-password-12345';

async function fixture() {
  const db = new PGlite();
  await applyPgliteTestMigrations(db);
  let clock = 1_700_000_000_000;
  const conn = {
    query: (sql: string, params: readonly unknown[]) => db.query(sql, [...params]),
    transaction: <T>(
      callback: (tx: {
        exec: (sql: string) => Promise<unknown>;
        query: (sql: string, params: readonly unknown[]) => Promise<{ rows: readonly unknown[] }>;
      }) => Promise<T>,
    ) =>
      db.transaction((tx) =>
        callback({
          exec: (sql) => tx.exec(sql),
          query: (sql, params) => tx.query(sql, [...params]),
        }),
      ),
  };

  // Bootstrap initial owner (gets AdministratorAccess + admins group + managed policies)
  const adminHash = await hashManagementPassword(adminPassword);
  const enrolled = await bootstrapFirstOwner(conn, 'owner', adminHash, 'boot-1');
  assert.equal(enrolled.status, 'enrolled');

  // Create a regular user with SelfService + route invoke allow
  await db.exec(`
    INSERT INTO iam_principals (principal_id, kind, active) VALUES ('human:alice', 'human', true);
    INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ('human:alice', 'SelfService');
  `);
  const store = createBuiltinManagementStore(conn);
  await store.enroll(
    'alice',
    'human:alice',
    await hashManagementPassword(userPassword),
    'enroll-2',
  );

  const handle = createBuiltinManagementHandler({
    client: conn,
    connection: conn,
    origin,
    now: () => clock,
    tokenWrites: { connection: conn },
    iamWrites: { connection: conn },
  });

  async function request(
    path: string,
    options: {
      method?: 'GET' | 'POST';
      cookie?: string;
      csrf?: string;
      body?: unknown;
    } = {},
  ) {
    const method = options.method ?? 'GET';
    const headers = new Headers({
      host: new URL(origin).host,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'same-origin',
      'sec-fetch-dest': 'empty',
      'x-iamrouter-management': '1',
      accept: 'application/json',
    });
    if (options.cookie) headers.set('cookie', options.cookie);
    if (options.csrf) headers.set('x-csrf-token', options.csrf);
    if (method === 'POST') {
      headers.set('origin', origin);
      headers.set('content-type', 'application/json');
    }
    return handle(
      new Request(`${origin}${path}`, {
        method,
        headers,
        ...(method === 'POST' ? { body: JSON.stringify(options.body ?? {}) } : {}),
      }),
    );
  }

  async function login(account: string, password: string) {
    const boot = await request('/management/auth/bootstrap');
    const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
    const bootBody = (await boot.json()) as { csrf: string };
    const res = await request('/management/auth/login', {
      method: 'POST',
      cookie: bootCookie,
      body: { account, password, csrf: bootBody.csrf },
    });
    assert.equal(res.status, 200);
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    const body = (await res.json()) as { principalId: string; csrf: string };
    return { cookie, csrf: body.csrf, principalId: body.principalId };
  }

  return { db, conn, request, login, advance: (ms: number) => (clock += ms), now: () => clock };
}

test('IAM admin APIs support full Users, Groups, Roles, versioned JSON Policies, Simulator, AssumeRole, and last-admin protection', async () => {
  const f = await fixture();
  try {
    const admin = await f.login('owner', adminPassword);
    const alice = await f.login('alice', userPassword);

    // Session reports admin vs regular user permissions accurately
    const adminSess = (await (
      await f.request('/management/auth/session', { cookie: admin.cookie })
    ).json()) as { permissions: { isAdmin: boolean; iamRead: boolean; iamWrite: boolean } };
    assert.equal(adminSess.permissions.isAdmin, true);
    assert.equal(adminSess.permissions.iamWrite, true);

    const aliceSess = (await (
      await f.request('/management/auth/session', { cookie: alice.cookie })
    ).json()) as {
      permissions: { isAdmin: boolean; iamRead: boolean; tokenManageSelf: boolean };
    };
    assert.equal(aliceSess.permissions.isAdmin, false);
    assert.equal(aliceSess.permissions.iamRead, false);
    assert.equal(aliceSess.permissions.tokenManageSelf, true);

    // Regular user denied on IAM read/write/simulate with 403
    assert.equal(
      (await f.request('/management/v1/iam/users', { cookie: alice.cookie })).status,
      403,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/simulate', {
          method: 'POST',
          cookie: alice.cookie,
          csrf: alice.csrf,
          body: {
            principalId: 'human:alice',
            action: 'route:Invoke',
            resource: 'arn:iamrouter::route/auto',
          },
        })
      ).status,
      403,
    );

    // Missing CSRF denied with 403
    assert.equal(
      (
        await f.request('/management/v1/iam/groups/write', {
          method: 'POST',
          cookie: admin.cookie,
          body: { action: 'create', groupId: 'developers', description: 'Developers' },
        })
      ).status,
      403,
    );

    // Create composable JSON policies (Allow + Conditional Deny)
    const createAllow = await f.request('/management/v1/iam/policies/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        policyId: 'RouteInvokeBase',
        description: 'Allow auto routes',
        document: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'AllowAuto',
              Effect: 'Allow',
              Action: ['route:Invoke', 'jev:Ask'],
              Resource: ['arn:iamrouter::route/auto', 'arn:iamrouter::route/auto:coding'],
            },
          ],
        },
      },
    });
    assert.equal(createAllow.status, 201);

    // Reject unknown policy field fail-closed (400)
    const badPolicy = await f.request('/management/v1/iam/policies/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        policyId: 'BrokenPolicy',
        document: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'Bad',
              Effect: 'Allow',
              Action: 'route:Invoke',
              Resource: '*',
              UnknownKey: true,
            },
          ],
        },
      },
    });
    assert.equal(badPolicy.status, 400);

    // Create DevLimits policy with numeric Condition Deny
    const createLimits = await f.request('/management/v1/iam/policies/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        policyId: 'DevLimits',
        description: 'Daily budget cap',
        document: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'StopAtBudget',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
            },
          ],
        },
      },
    });
    assert.equal(createLimits.status, 201);

    // Create Group and attach both policies + member human:alice
    const createGroup = await f.request('/management/v1/iam/groups/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        groupId: 'developers',
        description: 'Engineering team',
        policyIds: ['RouteInvokeBase', 'DevLimits'],
        memberIds: ['human:alice'],
      },
    });
    assert.equal(createGroup.status, 201);

    // Simulator: under budget -> Allow with exact deciding policy & statement
    const simAllow = await f.request('/management/v1/iam/simulate', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        principalId: 'human:alice',
        action: 'route:Invoke',
        resource: 'arn:iamrouter::route/auto:coding',
        context: { 'iam:SpendTodayUsd': 1.5 },
      },
    });
    assert.equal(simAllow.status, 200);
    const simAllowBody = (await simAllow.json()) as {
      effect: string;
      reason: string;
      decidingStatement?: { policyId: string; sid?: string; source: string };
    };
    assert.equal(simAllowBody.effect, 'Allow');
    assert.equal(simAllowBody.reason, 'allowed');
    assert.equal(simAllowBody.decidingStatement?.policyId, 'RouteInvokeBase');
    assert.equal(simAllowBody.decidingStatement?.sid, 'AllowAuto');
    assert.equal(simAllowBody.decidingStatement?.source, 'group:developers');

    // Simulator: over budget -> Explicit Deny overrides Allow
    const simDeny = await f.request('/management/v1/iam/simulate', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        principalId: 'human:alice',
        action: 'route:Invoke',
        resource: 'arn:iamrouter::route/auto:coding',
        context: { 'iam:SpendTodayUsd': 5.2 },
      },
    });
    assert.equal(simDeny.status, 200);
    const simDenyBody = (await simDeny.json()) as {
      effect: string;
      reason: string;
      decidingStatement?: { policyId: string; sid?: string };
    };
    assert.equal(simDenyBody.effect, 'Deny');
    assert.equal(simDenyBody.reason, 'explicit-deny');
    assert.equal(simDenyBody.decidingStatement?.policyId, 'DevLimits');
    assert.equal(simDenyBody.decidingStatement?.sid, 'StopAtBudget');

    // Policy versioning + dryRun impact preview + rollback via set-default
    const dryRun = await f.request('/management/v1/iam/policies/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create-version',
        policyId: 'DevLimits',
        dryRun: true,
        document: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'StopAtOneDollar',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 1 } },
            },
          ],
        },
      },
    });
    assert.equal(dryRun.status, 200);

    const v2 = await f.request('/management/v1/iam/policies/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create-version',
        policyId: 'DevLimits',
        setAsDefault: true,
        document: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'StopAtOneDollar',
              Effect: 'Deny',
              Action: 'route:Invoke',
              Resource: 'arn:iamrouter::route/*',
              Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 1 } },
            },
          ],
        },
      },
    });
    assert.equal(v2.status, 200);

    // Now $1.5 is denied under v2
    const simV2 = (await (
      await f.request('/management/v1/iam/simulate', {
        method: 'POST',
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: {
          principalId: 'human:alice',
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto:coding',
          context: { 'iam:SpendTodayUsd': 1.5 },
        },
      })
    ).json()) as { effect: string; decidingStatement?: { sid?: string } };
    assert.equal(simV2.effect, 'Deny');
    assert.equal(simV2.decidingStatement?.sid, 'StopAtOneDollar');

    // Roll back to v1 -> $1.5 allowed again
    assert.equal(
      (
        await f.request('/management/v1/iam/policies/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: { action: 'set-default', policyId: 'DevLimits', versionNumber: 1 },
        })
      ).status,
      200,
    );
    const simRolledBack = (await (
      await f.request('/management/v1/iam/simulate', {
        method: 'POST',
        cookie: admin.cookie,
        csrf: admin.csrf,
        body: {
          principalId: 'human:alice',
          action: 'route:Invoke',
          resource: 'arn:iamrouter::route/auto:coding',
          context: { 'iam:SpendTodayUsd': 1.5 },
        },
      })
    ).json()) as { effect: string };
    assert.equal(simRolledBack.effect, 'Allow');

    // Create Role with Trust Policy (only human:alice can assume)
    const createRole = await f.request('/management/v1/iam/roles/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        roleId: 'auditor',
        description: 'Temporary audit role',
        maxSessionSeconds: 3600,
        policyIds: ['ReadOnlyAudit'],
        trustPolicy: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'TrustAliceOnly',
              Effect: 'Allow',
              Principal: { IAM: ['arn:iamrouter::user/human:alice'] },
              Action: 'iam:AssumeRole',
            },
          ],
        },
      },
    });
    assert.equal(createRole.status, 201);

    // Owner is NOT in trust policy -> AssumeRole denied (403) even for AdministratorAccess!
    const ownerAssume = await f.request('/management/v1/iam/roles/assume', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { roleId: 'auditor', durationSeconds: 1800 },
    });
    assert.equal(ownerAssume.status, 403);

    // Grant alice iam:AssumeRole via inline policy and assume role cleanly
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:alice',
            name: 'allow-assume-auditor',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [
                {
                  Sid: 'AssumeAuditor',
                  Effect: 'Allow',
                  Action: 'iam:AssumeRole',
                  Resource: 'arn:iamrouter::role/auditor',
                },
              ],
            },
          },
        })
      ).status,
      200,
    );
    const aliceAssume = await f.request('/management/v1/iam/roles/assume', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { roleId: 'auditor', durationSeconds: 1800 },
    });
    assert.equal(aliceAssume.status, 201);
    const assumed = (await aliceAssume.json()) as {
      sessionToken: string;
      roleId: string;
      expiresAt: number;
    };
    assert.ok(assumed.sessionToken.length >= 32);
    assert.equal(assumed.roleId, 'auditor');

    // Last-admin protection: deactivating the sole admin fails with 409!
    const lockSelf = await f.request('/management/v1/iam/users/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: { action: 'set-active', principalId: 'human:owner', active: false },
    });
    assert.equal(lockSelf.status, 409);

    // Durable audit recorded all operations without leaking secrets
    const auditRows = await f.db.query('SELECT operation, outcome FROM iam_management_audit');
    assert.ok(auditRows.rows.length >= 6);
    assert.equal(JSON.stringify(auditRows.rows).includes(assumed.sessionToken), false);
  } finally {
    await f.db.close();
  }
});

test('Overview API enforces Admin global aggregate vs Regular User strictly personal stats & quota, and token:ManageSelf scopes keys', async () => {
  const f = await fixture();
  try {
    const admin = await f.login('owner', adminPassword);
    const alice = await f.login('alice', userPassword);

    // Seed reservation quotas for both owner and alice
    const now = f.now();
    await f.db.query(
      `INSERT INTO reservation_principals (principal_id, version, currency, window_ms, request_limit, budget, valid_until_ms, blocked)
       VALUES
         ('human:owner', 'q1', 'USD', 86400000, 1000, 50.00, $1, false),
         ('human:alice', 'q1', 'USD', 86400000, 200, 5.00, $1, false)`,
      [now + 86_400_000 * 7],
    );

    // Seed usage records for BOTH owner and alice
    const appendUsage = createPostgresUsageLedger(f.conn);
    await appendUsage(
      buildUsageRecord({
        requestId: 'req-owner-1',
        attemptId: 'att-owner-1',
        principalId: 'human:owner',
        credentialId: 'cred-owner',
        policyVersions: [{ id: 'AdministratorAccess', version: 'v1' }],
        modelAlias: 'claude-sonnet',
        routeKind: 'managed',
        upstreamModelId: 'claude-sonnet-4',
        selectedCandidateId: 'cand-anthropic',
        actualInferenceProviderId: 'anthropic',
        occurredAt: now - 5000,
        latencyMs: 1200,
        outcome: 'succeeded',
        providerUsage: { prompt_tokens: 400, completion_tokens: 600, total_tokens: 1000 },
        possiblyBilled: true,
        possibleDuplicate: false,
      }),
    );
    await appendUsage(
      buildUsageRecord({
        requestId: 'req-alice-1',
        attemptId: 'att-alice-1',
        principalId: 'human:alice',
        credentialId: 'cred-alice',
        policyVersions: [{ id: 'SelfService', version: 'v1' }],
        modelAlias: 'gpt-mini',
        routeKind: 'managed',
        upstreamModelId: 'gpt-4o-mini',
        selectedCandidateId: 'cand-openai',
        actualInferenceProviderId: 'openai',
        occurredAt: now - 3000,
        latencyMs: 400,
        outcome: 'succeeded',
        providerUsage: { prompt_tokens: 100, completion_tokens: 150, total_tokens: 250 },
        possiblyBilled: true,
        possibleDuplicate: false,
      }),
    );
    await appendUsage(
      buildUsageRecord({
        requestId: 'req-alice-2',
        attemptId: 'att-alice-2',
        principalId: 'human:alice',
        credentialId: 'cred-alice',
        policyVersions: [{ id: 'SelfService', version: 'v1' }],
        modelAlias: 'gpt-mini',
        routeKind: 'managed',
        upstreamModelId: 'gpt-4o-mini',
        selectedCandidateId: 'cand-openai',
        actualInferenceProviderId: 'openai',
        occurredAt: now - 1000,
        latencyMs: 800,
        outcome: 'failed',
        possiblyBilled: false,
        possibleDuplicate: false,
      }),
    );

    // Admin overview sees global aggregate (3 requests, 1250 tokens, 1200 total request limit across 2 principals)
    const adminOvRes = await f.request('/management/v1/overview', { cookie: admin.cookie });
    assert.equal(adminOvRes.status, 200);
    const adminOv = (await adminOvRes.json()) as {
      scope: string;
      kpis: {
        totalRequests: number;
        totalTokens: number;
        succeededRequests: number;
        failedRequests: number;
      };
      quota: { mode: string; requestsLimit: number | null; configuredPrincipals: number };
      topModels: { modelAlias: string; requests: number }[];
    };
    assert.equal(adminOv.scope, 'admin');
    assert.equal(adminOv.kpis.totalRequests, 3);
    assert.equal(adminOv.kpis.totalTokens, 1250);
    assert.equal(adminOv.quota.mode, 'configured');
    assert.equal(adminOv.quota.requestsLimit, 1200);
    assert.equal(adminOv.quota.configuredPrincipals, 2);

    // Regular user overview sees ONLY alice's own stats (2 requests, 250 tokens, 50% success, 200 request limit)
    const aliceOvRes = await f.request('/management/v1/overview', { cookie: alice.cookie });
    assert.equal(aliceOvRes.status, 200);
    const aliceOvText = await aliceOvRes.text();
    assert.equal(aliceOvText.includes('human:owner'), false);
    assert.equal(aliceOvText.includes('claude-sonnet'), false);
    assert.equal(aliceOvText.includes('req-owner-1'), false);
    const aliceOv = JSON.parse(aliceOvText) as {
      scope: string;
      kpis: {
        totalRequests: number;
        succeededRequests: number;
        failedRequests: number;
        successRatePct: number;
        avgLatencyMs: number;
        p95LatencyMs: number;
        totalTokens: number;
        promptTokens: number;
        completionTokens: number;
      };
      quota: { mode: string; requestsLimit: number | null };
      topModels: { modelAlias: string; requests: number }[];
    };
    assert.equal(aliceOv.scope, 'self');
    assert.equal(aliceOv.kpis.totalRequests, 2);
    assert.equal(aliceOv.kpis.succeededRequests, 1);
    assert.equal(aliceOv.kpis.failedRequests, 1);
    assert.equal(aliceOv.kpis.successRatePct, 50);
    assert.equal(aliceOv.kpis.avgLatencyMs, 600);
    assert.ok(aliceOv.kpis.p95LatencyMs >= 400 && aliceOv.kpis.p95LatencyMs <= 800);
    assert.equal(aliceOv.kpis.totalTokens, 250);
    assert.equal(aliceOv.kpis.promptTokens, 100);
    assert.equal(aliceOv.kpis.completionTokens, 150);
    assert.equal(aliceOv.quota.mode, 'configured');
    assert.equal(aliceOv.quota.requestsLimit, 200);
    assert.deepEqual(
      aliceOv.topModels.map((m) => m.modelAlias),
      ['gpt-mini'],
    );

    // Self-service API keys via token:ManageSelf
    const selfIssue = await f.request('/management/v1/proxy-tokens', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { principalId: 'human:alice', expiresAt: now + 7 * 86_400_000 },
    });
    assert.equal(selfIssue.status, 201);
    const selfIssued = (await selfIssue.json()) as { credentialId: string; token: string };

    // Regular user CANNOT issue a token for owner (403)
    const otherIssue = await f.request('/management/v1/proxy-tokens', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { principalId: 'human:owner', expiresAt: now + 7 * 86_400_000 },
    });
    assert.equal(otherIssue.status, 403);

    // Regular user CAN list only their own tokens and revoke their own token
    const listSelf = (await (
      await f.request('/management/v1/proxy-tokens/list', { cookie: alice.cookie })
    ).json()) as { data: { credentialId: string; principalId: string }[] };
    assert.equal(listSelf.data.length, 1);
    assert.equal(listSelf.data[0]?.credentialId, selfIssued.credentialId);

    const revokeSelf = await f.request('/management/v1/proxy-tokens/revoke', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { credentialId: selfIssued.credentialId },
    });
    assert.equal(revokeSelf.status, 200);
  } finally {
    await f.db.close();
  }
});

test('security regressions: assumeRole untrusted context, Explicit Deny OR-loops, delegated escalation, SelfService parity, set-quota, overview window & 403 audit', async () => {
  const f = await fixture();
  try {
    const admin = await f.login('owner', adminPassword);
    const alice = await f.login('alice', userPassword);

    // P2 #6: Built-in SelfService policy allows /management/v1/usage (200) and /management/v1/reservations (200 once quota exists, never 403)
    const aliceUsageRes = await f.request('/management/v1/usage', { cookie: alice.cookie });
    assert.equal(aliceUsageRes.status, 200);
    const aliceReservationsBeforeQuota = await f.request('/management/v1/reservations', {
      cookie: alice.cookie,
    });
    assert.notEqual(aliceReservationsBeforeQuota.status, 403);

    // P1 #1: assumeRole rejects caller-supplied context and cannot spoof Condition checks
    const createCondRole = await f.request('/management/v1/iam/roles/write', {
      method: 'POST',
      cookie: admin.cookie,
      csrf: admin.csrf,
      body: {
        action: 'create',
        roleId: 'sso-only-role',
        maxSessionSeconds: 3600,
        trustPolicy: {
          Version: POLICY_DOCUMENT_VERSION,
          Statement: [
            {
              Sid: 'RequireSsoAndMfa',
              Effect: 'Allow',
              Principal: { IAM: 'arn:iamrouter::user/human:alice' },
              Action: 'iam:AssumeRole',
              Condition: {
                StringEquals: { 'iam:authMethod': 'sso' },
                Bool: { 'iam:mfa': true },
              },
            },
          ],
        },
      },
    });
    assert.equal(createCondRole.status, 201);
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:alice',
            name: 'allow-assume-sso-role',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [
                {
                  Sid: 'AllowAssume',
                  Effect: 'Allow',
                  Action: 'iam:AssumeRole',
                  Resource: 'arn:iamrouter::role/sso-only-role',
                },
              ],
            },
          },
        })
      ).status,
      200,
    );

    // Spoofing context in request body is rejected with 400
    const spoofedAssume = await f.request('/management/v1/iam/roles/assume', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: {
        roleId: 'sso-only-role',
        context: { 'iam:authMethod': 'sso', 'iam:mfa': true },
      },
    });
    assert.equal(spoofedAssume.status, 400);

    // Without context, server-derived context has iam:authMethod='standard' and no iam:mfa -> denied (403)
    const deniedAssume = await f.request('/management/v1/iam/roles/assume', {
      method: 'POST',
      cookie: alice.cookie,
      csrf: alice.csrf,
      body: { roleId: 'sso-only-role' },
    });
    assert.equal(deniedAssume.status, 403);

    // P1 #3: Explicit Deny on iam:Write cannot be bypassed by iam:Manage in Allow *
    const store = createBuiltinManagementStore(f.conn);
    const opsPw = 'synthetic-ops-password-12345';
    await f.db.exec(`
      INSERT INTO iam_principals VALUES ('human:opsdeny', 'human', true) ON CONFLICT DO NOTHING;
      INSERT INTO iam_principal_policies VALUES ('human:opsdeny', 'AdministratorAccess') ON CONFLICT DO NOTHING;
    `);
    await store.enroll(
      'opsdeny',
      'human:opsdeny',
      await hashManagementPassword(opsPw),
      'enroll-opsdeny',
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:opsdeny',
            name: 'deny-iam-write-and-read',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [
                { Sid: 'DenyIamWrite', Effect: 'Deny', Action: 'iam:Write', Resource: '*' },
                { Sid: 'DenyIamRead', Effect: 'Deny', Action: 'iam:Read', Resource: '*' },
              ],
            },
          },
        })
      ).status,
      200,
    );
    const opsDeny = await f.login('opsdeny', opsPw);
    const opsSession = (await (
      await f.request('/management/auth/session', { cookie: opsDeny.cookie })
    ).json()) as { permissions: { isAdmin: boolean; iamRead: boolean; iamWrite: boolean } };
    assert.equal(opsSession.permissions.isAdmin, false);
    assert.equal(opsSession.permissions.iamWrite, false);
    assert.equal(opsSession.permissions.iamRead, false);

    assert.equal(
      (await f.request('/management/v1/iam/users', { cookie: opsDeny.cookie })).status,
      403,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/groups/write', {
          method: 'POST',
          cookie: opsDeny.cookie,
          csrf: opsDeny.csrf,
          body: { action: 'create', groupId: 'should-be-denied' },
        })
      ).status,
      403,
    );

    // P1 #3 (overview): Explicit Deny on usage:ReadSelf must NOT be bypassed by reservations:ReadSelf to leak usage_records
    const denyUsagePerms = resolveOverviewPermissions({
      id: 'human:alice',
      policyVersions: [],
      statements: parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Sid: 'AllowReservations',
            Effect: 'Allow',
            Action: 'reservations:ReadSelf',
            Resource: 'principal:human:alice',
          },
          {
            Sid: 'DenyUsage',
            Effect: 'Deny',
            Action: 'usage:ReadSelf',
            Resource: '*',
          },
        ],
      }).statements,
    });
    assert.equal(denyUsagePerms.canReadUsage, false);
    assert.equal(denyUsagePerms.canReadQuota, true);

    // P2 #7: Delegated iam:Write scoped to one user CANNOT escalate by attaching AdministratorAccess,
    // adding that user to admins, or putting an inline admin policy.
    const delPw = 'synthetic-delegate-password-12345';
    await f.db.exec(
      "INSERT INTO iam_principals VALUES ('human:delegate', 'human', true) ON CONFLICT DO NOTHING",
    );
    await store.enroll(
      'delegate',
      'human:delegate',
      await hashManagementPassword(delPw),
      'enroll-delegate',
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:delegate',
            name: 'scoped-user-admin',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [
                {
                  Sid: 'WriteAliceOnly',
                  Effect: 'Allow',
                  Action: 'iam:Write',
                  Resource: 'arn:iamrouter::user/human:alice',
                },
              ],
            },
          },
        })
      ).status,
      200,
    );
    const delegate = await f.login('delegate', delPw);
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: delegate.cookie,
          csrf: delegate.csrf,
          body: {
            action: 'attach-policy',
            principalId: 'human:alice',
            policyId: 'AdministratorAccess',
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: delegate.cookie,
          csrf: delegate.csrf,
          body: {
            action: 'set-groups',
            principalId: 'human:alice',
            groupIds: ['admins'],
          },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: delegate.cookie,
          csrf: delegate.csrf,
          body: {
            action: 'put-inline-policy',
            principalId: 'human:alice',
            name: 'escalate',
            document: {
              Version: POLICY_DOCUMENT_VERSION,
              Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }],
            },
          },
        })
      ).status,
      403,
    );

    // P2 #11: set-quota rejects null and empty string (never coerces to 0); clear-quota restores unlimited
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'set-quota',
            principalId: 'human:alice',
            requestLimit: null,
            budget: '10',
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'set-quota',
            principalId: 'human:alice',
            requestLimit: '',
            budget: '10',
          },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: {
            action: 'set-quota',
            principalId: 'human:alice',
            requestLimit: 50,
            budget: '12.50',
          },
        })
      ).status,
      200,
    );

    // P2 #6: With quota configured, SelfService returns 200 on /management/v1/reservations
    const aliceReservationsRes = await f.request('/management/v1/reservations', {
      cookie: alice.cookie,
    });
    assert.equal(aliceReservationsRes.status, 200);

    // P2 #10: Overview current-window quota must NOT be inflated by all-time usage_records
    const appendUsage = createPostgresUsageLedger(f.conn);
    await appendUsage(
      buildUsageRecord({
        requestId: 'req-historic-1',
        attemptId: 'att-historic-1',
        principalId: 'human:alice',
        credentialId: 'cred-alice',
        policyVersions: [{ id: 'SelfService', version: 'v1' }],
        modelAlias: 'gpt-mini',
        routeKind: 'managed',
        upstreamModelId: 'gpt-4o-mini',
        selectedCandidateId: 'cand-openai',
        actualInferenceProviderId: 'openai',
        occurredAt: f.now() - 10 * 86_400_000,
        latencyMs: 250,
        outcome: 'succeeded',
        providerUsage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        possiblyBilled: true,
        possibleDuplicate: false,
      }),
    );
    const aliceOvConfigured = (await (
      await f.request('/management/v1/overview', { cookie: alice.cookie })
    ).json()) as {
      kpis: { totalRequests: number };
      quota: {
        mode: string;
        requestsLimit: number | null;
        requestsUsed: number;
        requestsRemaining: number | null;
        budgetByCurrency: { currency: string; used: string; limit: string }[];
      };
    };
    assert.equal(aliceOvConfigured.kpis.totalRequests, 1);
    assert.equal(aliceOvConfigured.quota.mode, 'configured');
    assert.equal(aliceOvConfigured.quota.requestsLimit, 50);
    // Current window has 0 reservations even though all-time usage has 1 record
    assert.equal(aliceOvConfigured.quota.requestsUsed, 0);
    assert.equal(aliceOvConfigured.quota.requestsRemaining, 50);
    assert.equal(aliceOvConfigured.quota.budgetByCurrency[0]?.used, '0');

    // clear-quota restores explicit unlimited semantics
    assert.equal(
      (
        await f.request('/management/v1/iam/users/write', {
          method: 'POST',
          cookie: admin.cookie,
          csrf: admin.csrf,
          body: { action: 'clear-quota', principalId: 'human:alice' },
        })
      ).status,
      200,
    );
    const aliceOvUnlimited = (await (
      await f.request('/management/v1/overview', { cookie: alice.cookie })
    ).json()) as { quota: { mode: string; requestsLimit: number | null } };
    assert.equal(aliceOvUnlimited.quota.mode, 'unlimited');
    assert.equal(aliceOvUnlimited.quota.requestsLimit, null);

    // P2 #10: 403 on /management/v1/overview and /management/v1/proxy-tokens/list writes denied auth audit + domain audit
    const noPermsPw = 'synthetic-noperms-password-12345';
    await f.db.exec(
      "INSERT INTO iam_principals VALUES ('human:noperms', 'human', true) ON CONFLICT DO NOTHING",
    );
    await store.enroll(
      'noperms',
      'human:noperms',
      await hashManagementPassword(noPermsPw),
      'enroll-noperms',
    );
    const noPerms = await f.login('noperms', noPermsPw);
    assert.equal(
      (await f.request('/management/v1/overview', { cookie: noPerms.cookie })).status,
      403,
    );
    assert.equal(
      (await f.request('/management/v1/proxy-tokens/list', { cookie: noPerms.cookie })).status,
      403,
    );
    const authDenials = await f.db.query<{ operation: string; outcome: string }>(
      `SELECT operation, outcome FROM management_auth_audit
       WHERE principal_id = 'human:noperms' AND operation = 'session'
       ORDER BY outcome`,
    );
    assert.deepEqual(authDenials.rows, [
      { operation: 'session', outcome: 'denied' },
      { operation: 'session', outcome: 'denied' },
    ]);
    const domainDenials = await f.db.query<{ operation: string; outcome: string }>(
      `SELECT operation, outcome FROM iam_management_audit
       WHERE actor_id = 'human:noperms' AND operation IN ('overview:read', 'token:list')
       ORDER BY operation`,
    );
    assert.deepEqual(domainDenials.rows, [
      { operation: 'overview:read', outcome: 'denied' },
      { operation: 'token:list', outcome: 'denied' },
    ]);
  } finally {
    await f.db.close();
  }
});

test('P1 #2 regression: runtime Condition blocks are preserved in token management and live chat handler', async () => {
  const conditionalTokenStatements = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'ConditionalTokenAllow',
        Effect: 'Allow',
        Action: 'iam:Manage',
        Resource: 'principal:*',
        Condition: { Bool: { 'iam:mfa': true } },
      },
    ],
  }).statements;

  const coordinator = createTokenManagementCoordinator({
    findOwner: async () => 'service:bot',
    issueToken: async () => ({ credentialId: 'cred-1', token: 'tok-1' }),
    revokeToken: async () => true,
    writeAudit: async () => {},
  });

  // Without Condition context, conditional Allow MUST fail closed (TokenManagementDenied), not strip Condition
  await assert.rejects(
    () =>
      coordinator.issue({
        actor: {
          id: 'human:ops',
          active: true,
          statements: conditionalTokenStatements,
          policyVersions: [{ id: 'cond-pol', version: 'v1' }],
        },
        requestId: 'req-cond-tok-1',
        principalId: 'service:bot',
        expiresAt: 2_000_000_000_000,
      }),
    TokenManagementDenied,
  );

  // Live chat handler snapshotPrincipal MUST preserve statement.condition so conditional Allow fails closed
  const conditionalChatStatements = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'ConditionalModelAllow',
        Effect: 'Allow',
        Action: ['llm:InvokeModel', 'llm:UseProvider'],
        Resource: ['model:chat', 'provider:openrouter'],
        Condition: { IpAddress: { 'aws:SourceIp': '10.0.0.0/8' } },
      },
    ],
  }).statements;

  let upstreamCalled = false;
  const chatHandler = createChatHandler({
    newRequestId: () => 'req-cond-chat-1',
    resolveSecret: async () => 'synthetic-upstream-secret',
    invokeDirect: async () => {
      upstreamCalled = true;
      throw new Error('unexpected direct invoke');
    },
    authenticate: async () => ({
      id: 'service:bot',
      active: true,
      credentialId: 'cred-bot',
      statements: conditionalChatStatements,
      policyVersions: [{ id: 'cond-chat', version: 'v1' }],
    }),
    resolveRoute: async () => ({
      version: 'v1',
      modelAlias: 'chat',
      kind: 'delegated' as const,
      credentialRef: 'secret://openrouter-main',
      candidates: [
        {
          id: 'cand-1',
          kind: 'delegated' as const,
          upstreamModelId: 'openai/gpt-4o-mini',
          providerId: 'openrouter',
        },
      ],
    }),
    checkLimit: async () => false,
    writeAudit: async () => {},
    writeUsage: async () => {},
    invokeOpenRouter: async () => {
      upstreamCalled = true;
      return {
        status: 200,
        body: { id: 'resp-1', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
      } as never;
    },
  });

  const chatRes = await chatHandler(
    new Request('https://gateway.synthetic.test/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer synthetic-token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'chat',
        messages: [{ role: 'user', content: 'hello' }],
      }),
    }),
  );
  assert.equal(chatRes.status, 403);
  assert.equal(upstreamCalled, false);
});
