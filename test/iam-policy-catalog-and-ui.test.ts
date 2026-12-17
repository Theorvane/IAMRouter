import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import type {
  BuiltinManagementProviderAccountsPort,
  RedactedProviderAccount,
} from '../src/gateway/builtin-management-provider-accounts.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import {
  bootstrapFirstOwner,
  createBuiltinManagementStore,
} from '../src/identity/postgres-builtin-management.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import {
  buildConditionBlock,
  buildConditionBlockChecked,
  canViewShadcnNavItem,
  flattenConditions,
  isPartialConditionDraft,
  pickNextUnusedConditionRow,
  pickUnusedOperatorForKey,
} from '../src/management/shadcn/lib/iam-builder.ts';
import { SUPPORTED_CONDITION_OPERATORS } from '../src/policy/conditions.ts';
import { evaluate } from '../src/policy/evaluate.ts';
import { MANAGED_POLICIES } from '../src/policy/managed-policies.ts';
import {
  getPolicyCatalog,
  IAM_ACTION_CATEGORIES,
  IAM_POLICY_TEMPLATES,
} from '../src/policy/policy-catalog.ts';
import { parsePolicyDocument } from '../src/policy/policy-document.ts';
import { applyPgliteTestMigrations } from './helpers/apply-test-migrations.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function content(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const flush = async () => {
  for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve));
};

test('managed policy presets and starter templates parse fail-closed and enforce DenyHighCostModels', () => {
  const managedIds = MANAGED_POLICIES.map((p) => p.id);
  for (const required of [
    'AdministratorAccess',
    'ReadOnlyAudit',
    'SelfService',
    'ModelInvokeAll',
    'RoutingOperator',
    'ProviderKeyManager',
    'UsageAnalyticsViewer',
  ]) {
    assert.ok(managedIds.includes(required), `missing managed preset ${required}`);
  }

  for (const policy of MANAGED_POLICIES) {
    const parsed = parsePolicyDocument(policy.document);
    assert.ok(parsed.statements.length > 0);
  }

  const catalog = getPolicyCatalog();
  assert.deepEqual(
    [...catalog.actionCategories],
    [
      'Routes & Models',
      'Providers & Keys',
      'Proxy Tokens',
      'IAM & Access',
      'Usage & Overview',
      'Audit & Logs',
    ],
  );
  assert.deepEqual(
    catalog.conditionOperators.map((o) => o.id),
    [...SUPPORTED_CONDITION_OPERATORS],
  );
  assert.equal(catalog.actionCategories.length, IAM_ACTION_CATEGORIES.length);
  assert.ok(IAM_POLICY_TEMPLATES.length >= 6);

  const denyHighCost = IAM_POLICY_TEMPLATES.find((t) => t.id === 'DenyHighCostModels');
  assert.ok(denyHighCost, 'missing DenyHighCostModels template');
  const modelInvokeAll = MANAGED_POLICIES.find((p) => p.id === 'ModelInvokeAll');
  assert.ok(modelInvokeAll);

  const combinedStatements = [
    ...parsePolicyDocument(modelInvokeAll.document).statements,
    ...parsePolicyDocument(denyHighCost.document).statements,
  ];
  // High-cost Opus model is explicitly denied even when ModelInvokeAll is attached
  const deniedOpus = evaluate({
    principalActive: true,
    statements: combinedStatements,
    action: 'model:Use',
    resource: 'arn:iamrouter::model/anthropic/claude-opus-4',
  });
  assert.equal(deniedOpus.effect, 'Deny');
  assert.equal(deniedOpus.reason, 'explicit-deny');

  // Standard fast model remains allowed
  const allowedFlash = evaluate({
    principalActive: true,
    statements: combinedStatements,
    action: 'model:Use',
    resource: 'arn:iamrouter::model/google/gemini-2.5-flash',
  });
  assert.equal(allowedFlash.effect, 'Allow');
});

test('GET /management/v1/iam/catalog returns catalog for admin, 403 + durable audit for regular user, and 401 unauthenticated', async () => {
  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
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
    const ownerPw = 'synthetic-catalog-owner-pw-1234';
    const userPw = 'synthetic-catalog-alice-pw-1234';
    await bootstrapFirstOwner(conn, 'owner', await hashManagementPassword(ownerPw), 'boot-cat-1');
    await db.query(
      "INSERT INTO iam_principals (principal_id, kind, active) VALUES ('human:alice', 'human', true)",
    );
    await db.query(
      "INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES ('human:alice', 'SelfService')",
    );
    await db.query(
      'INSERT INTO management_credentials (account_name, principal_id, password_record, revision) VALUES ($1, $2, $3, $4)',
      ['alice', 'human:alice', await hashManagementPassword(userPw), 'rev-alice'],
    );

    const origin = 'https://management.synthetic.test';
    const handle = createBuiltinManagementHandler({
      client: conn,
      connection: conn,
      origin,
      now: () => 1_700_000_000_000,
      iamWrites: { connection: conn },
    });

    const req = async (path: string, method: 'GET' | 'POST', cookie?: string, body?: unknown) => {
      const headers = new Headers({
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-iamrouter-management': '1',
        accept: 'application/json',
      });
      if (cookie) headers.set('cookie', cookie);
      if (method === 'POST') {
        headers.set('origin', origin);
        headers.set('content-type', 'application/json');
      }
      return handle(
        new Request(`${origin}${path}`, {
          method,
          headers,
          ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        }),
      );
    };

    // Unauthenticated -> 401
    const unauth = await req('/management/v1/iam/catalog', 'GET');
    assert.equal(unauth.status, 401);

    const signIn = async (account: string, password: string) => {
      const boot = await req('/management/auth/bootstrap', 'GET');
      const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
      const bootBody = (await boot.json()) as { csrf: string };
      const login = await req('/management/auth/login', 'POST', bootCookie, {
        account,
        password,
        csrf: bootBody.csrf,
      });
      assert.equal(login.status, 200);
      return login.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    // Admin -> 200 with full catalog & templates
    const adminCookie = await signIn('owner', ownerPw);
    const adminRes = await req('/management/v1/iam/catalog', 'GET', adminCookie);
    assert.equal(adminRes.status, 200);
    const catalogBody = (await adminRes.json()) as {
      actions: { id: string; category: string }[];
      conditionOperators: { id: string }[];
      templates: { id: string }[];
      managedPolicies: { id: string }[];
    };
    assert.ok(catalogBody.actions.some((a) => a.id === 'route:Invoke'));
    assert.equal(catalogBody.conditionOperators.length, SUPPORTED_CONDITION_OPERATORS.length);
    assert.ok(catalogBody.templates.some((t) => t.id === 'DenyHighCostModels'));
    assert.ok(catalogBody.managedPolicies.some((m) => m.id === 'ModelInvokeAll'));

    // Regular user -> 403 + durable denial audit row
    const userCookie = await signIn('alice', userPw);
    const userRes = await req('/management/v1/iam/catalog', 'GET', userCookie);
    assert.equal(userRes.status, 403);
    const audits = await db.query<{ operation: string; outcome: string }>(
      "SELECT operation, outcome FROM iam_management_audit WHERE actor_id = 'human:alice' AND operation = 'iam.catalog.read'",
    );
    assert.deepEqual(audits.rows, [{ operation: 'iam.catalog.read', outcome: 'denied' }]);
  } finally {
    await db.close();
  }
});

test('built-in /iam UI supports Visual <-> JSON sync, template/clone creation, searchable policy picker, and policy detail simulator handoff', async () => {
  const root = new FakeNode('div');
  const mutations: { path: string; body: unknown }[] = [];
  const policiesData = [
    {
      policyId: 'AdministratorAccess',
      kind: 'managed',
      description: 'Full access',
      version: 'v1',
      defaultVersion: 1,
      document: {
        Version: '2026-12-17',
        Statement: [{ Sid: 'AllowAll', Effect: 'Allow', Action: '*', Resource: '*' }],
      },
      versions: [
        {
          versionNumber: 1,
          versionLabel: 'v1',
          createdBy: 'system:managed',
          createdAtMs: 1000,
          document: {
            Version: '2026-12-17',
            Statement: [{ Sid: 'AllowAll', Effect: 'Allow', Action: '*', Resource: '*' }],
          },
        },
      ],
      attachedTo: { users: ['human:owner'], groups: ['admins'], roles: [] },
    },
    {
      policyId: 'ModelInvokeAll',
      kind: 'managed',
      description: 'Invoke all approved routes and models',
      version: 'v1',
      defaultVersion: 1,
      document: {
        Version: '2026-12-17',
        Statement: [
          {
            Sid: 'InvokeRoutesAndModels',
            Effect: 'Allow',
            Action: ['route:Invoke', 'model:Use'],
            Resource: ['arn:iamrouter::route/*', 'arn:iamrouter::model/*'],
          },
        ],
      },
      versions: [],
      attachedTo: { users: [], groups: [], roles: [] },
    },
    {
      policyId: 'DevLimits',
      kind: 'custom',
      description: 'Budget guardrail',
      version: 'v1',
      defaultVersion: 1,
      document: {
        Version: '2026-12-17',
        Statement: [
          {
            Sid: 'StopAtBudget',
            Effect: 'Deny',
            Action: ['route:Invoke'],
            Resource: ['arn:iamrouter::route/*'],
            Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
          },
        ],
      },
      versions: [
        {
          versionNumber: 1,
          versionLabel: 'v1',
          createdBy: 'human:owner',
          createdAtMs: 1000,
          document: {
            Version: '2026-12-17',
            Statement: [
              {
                Sid: 'StopAtBudget',
                Effect: 'Deny',
                Action: ['route:Invoke'],
                Resource: ['arn:iamrouter::route/*'],
                Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 } },
              },
            ],
          },
        },
      ],
      attachedTo: { users: ['human:alice'], groups: ['developers'], roles: [] },
    },
  ];

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path, init) {
      if (init?.method === 'POST') {
        mutations.push({ path, body: init.body });
        return {
          status: 200,
          ok: true,
          json: async () => ({ ok: true, impacts: [] }),
          text: async () => '{}',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/catalog') {
        return {
          status: 200,
          ok: true,
          json: async () => getPolicyCatalog(),
          text: async () => JSON.stringify(getPolicyCatalog()),
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/users') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                principalId: 'human:owner',
                kind: 'human',
                active: true,
                groups: ['admins'],
                directPolicyIds: ['AdministratorAccess'],
                inlinePolicies: [],
                isAdmin: true,
              },
              {
                principalId: 'human:alice',
                kind: 'human',
                active: true,
                groups: ['developers'],
                directPolicyIds: ['DevLimits'],
                inlinePolicies: [],
                isAdmin: false,
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/groups') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                groupId: 'admins',
                description: 'Admins',
                members: ['human:owner'],
                policyIds: ['AdministratorAccess'],
              },
              {
                groupId: 'developers',
                description: 'Developers',
                members: ['human:alice'],
                policyIds: ['DevLimits'],
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/roles') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: [] }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/policies') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: policiesData }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/models') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [{ id: 'auto:coding', name: 'Auto Coding' }],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };

  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: true,
      usageReadSelf: true,
      tokenManage: true,
      tokenManageSelf: true,
      routingRead: true,
      routingWrite: true,
      auditRead: true,
    },
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open(session);
  await flush();

  // Navigate to IAM -> Users -> Select human:alice -> searchable multi-policy picker
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav);
  iamNav.click();
  await flush();

  const aliceBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'human:alice');
  assert.ok(aliceBtn);
  aliceBtn.click();
  await flush();

  // Verify searchable policy picker shows Managed vs Custom badges and allows attaching ModelInvokeAll
  const pickerSearch = all(root).find(
    (n) => n.tag === 'input' && n.attributes['data-iam-policy-search'] === 'user',
  );
  assert.ok(pickerSearch, 'missing searchable policy picker input on user detail');
  const attachModelInvoke = all(root).find(
    (n) => n.tag === 'button' && n.attributes['data-attach-policy'] === 'ModelInvokeAll',
  );
  assert.ok(attachModelInvoke, 'missing attach button for ModelInvokeAll');
  attachModelInvoke.click();
  await flush();
  assert.ok(
    mutations.some(
      (m) =>
        m.path === '/management/v1/iam/users/write' &&
        (m.body as Record<string, unknown>).action === 'attach-policy' &&
        (m.body as Record<string, unknown>).policyId === 'ModelInvokeAll',
    ),
  );

  // Navigate to Policies tab -> verify template cloning & Visual <-> JSON bidirectional sync
  const policiesTab = all(root).find((n) => n.attributes['data-iam-tab'] === 'policies');
  assert.ok(policiesTab);
  policiesTab.click();
  await flush();

  // Verify starter templates are presented
  assert.match(content(root), /DenyHighCostModels/);

  // Open DevLimits custom policy
  const devLimitsBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'DevLimits');
  assert.ok(devLimitsBtn);
  devLimitsBtn.click();
  await flush();

  // Verify attached entities & Test in Simulator button exist on policy detail
  const polDetailText = content(root);
  assert.match(polDetailText, /human:alice/);
  assert.match(polDetailText, /developers/);
  assert.ok(
    all(root).find(
      (n) => n.tag === 'button' && (n.textContent ?? '').includes('Test in Simulator'),
    ),
    'missing Test in Simulator button on policy detail',
  );

  // Duplicate statement in Visual Builder and verify JSON Editor reflects 2 statements
  const dupBtn = all(root).find(
    (n) => n.tag === 'button' && n.attributes['data-stmt-duplicate'] === '0',
  );
  assert.ok(dupBtn, 'missing Duplicate statement button in Visual Builder');
  dupBtn.click();
  await flush();

  const jsonModeBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'JSON Editor');
  assert.ok(jsonModeBtn);
  jsonModeBtn.click();
  await flush();

  const ta = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(ta);
  const parsedAfterDup = JSON.parse(ta.value) as { Statement: unknown[] };
  assert.equal(parsedAfterDup.Statement.length, 2);

  // Verify Format / Prettify button works
  ta.value = JSON.stringify(parsedAfterDup);
  ta.fire('input');
  const formatBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'Format JSON');
  assert.ok(formatBtn, 'missing Format JSON button');
  formatBtn.click();
  await flush();
  const taFormatted = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(taFormatted && taFormatted.value.includes('\n  "Statement"'));

  // Edit valid JSON -> switch back to Visual Builder -> verify visual reflects JSON edit
  taFormatted.value = JSON.stringify(
    {
      Version: '2026-12-17',
      Statement: [
        {
          Sid: 'SyncedFromJson',
          Effect: 'Allow',
          Action: ['model:Use'],
          Resource: ['arn:iamrouter::model/*'],
        },
      ],
    },
    null,
    2,
  );
  taFormatted.fire('input');
  const visModeBtn = all(root).find(
    (n) => n.tag === 'button' && n.textContent === 'Visual Rule Builder',
  );
  assert.ok(visModeBtn);
  visModeBtn.click();
  await flush();
  const sidInputs = all(root).filter((n) => n.tag === 'input' && n.value === 'SyncedFromJson');
  assert.equal(sidInputs.length, 1);

  // Clone managed policy ModelInvokeAll -> creates custom policy mutation
  const modelInvokeBtn = all(root).find(
    (n) => n.tag === 'button' && n.textContent === 'ModelInvokeAll',
  );
  assert.ok(modelInvokeBtn);
  modelInvokeBtn.click();
  await flush();
  const cloneBtn = all(root).find(
    (n) => n.tag === 'button' && n.attributes['data-clone-policy'] === 'ModelInvokeAll',
  );
  assert.ok(cloneBtn, 'missing Clone button on managed policy detail');
  cloneBtn.click();
  await flush();
  assert.ok(
    mutations.some(
      (m) =>
        m.path === '/management/v1/iam/policies/write' &&
        (m.body as Record<string, unknown>).action === 'create' &&
        String((m.body as Record<string, unknown>).policyId).startsWith('ModelInvokeAll'),
    ),
  );
});

test('P1 regression: RoutingOperator and ProviderKeyManager authorize live routing and provider-account endpoints without 403', async () => {
  const catalog = getPolicyCatalog();
  for (const actionId of [
    'routing:ReadConfiguration',
    'routing:WriteConfiguration',
    'routing:PublishConfiguration',
  ]) {
    const def = catalog.actions.find((a) => a.id === actionId);
    assert.equal(
      def?.resourcePrefix,
      'routing-configuration:organization',
      `expected ${actionId} resourcePrefix to match live routing-configuration:organization`,
    );
  }
  assert.ok(
    catalog.resourcePresets.some((p) => p.value === 'routing-configuration:organization'),
    'expected IAM_RESOURCE_PRESETS to include routing-configuration:organization',
  );

  const db = new PGlite();
  try {
    await applyPgliteTestMigrations(db);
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

    const ownerPw = 'synthetic-p1-owner-password-1234';
    const routerPw = 'synthetic-p1-router-password-1234';
    const keyMgrPw = 'synthetic-p1-keymgr-password-1234';
    assert.equal(
      (await bootstrapFirstOwner(conn, 'owner', await hashManagementPassword(ownerPw), 'boot-p1'))
        .status,
      'enrolled',
    );

    const store = createBuiltinManagementStore(conn);
    await db.exec(`
      INSERT INTO iam_principals (principal_id, kind, active) VALUES
        ('human:router', 'human', true),
        ('human:keymgr', 'human', true);
      INSERT INTO iam_principal_policies (principal_id, policy_id) VALUES
        ('human:router', 'RoutingOperator'),
        ('human:keymgr', 'ProviderKeyManager');
    `);
    await store.enroll('router', 'human:router', await hashManagementPassword(routerPw), 'enr-1');
    await store.enroll('keymgr', 'human:keymgr', await hashManagementPassword(keyMgrPw), 'enr-2');

    const accounts = new Map<string, RedactedProviderAccount>();
    const providerAccountsPort: BuiltinManagementProviderAccountsPort = {
      async list() {
        return [...accounts.values()];
      },
      async write(_ctx, mutation) {
        if (mutation.action === 'create') {
          const acc: RedactedProviderAccount = {
            accountId: mutation.accountId,
            providerKind: mutation.providerKind,
            origin: mutation.origin,
            label: mutation.label,
            enabled: mutation.enabled,
            credentialConfigured: true,
            credentialKeyVersion: 'v1',
            credentialUpdatedAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_000_000,
          };
          accounts.set(mutation.accountId, acc);
          return { status: 'ok', account: acc };
        }
        return { status: 'not_found' };
      },
    };

    const registry = {
      version: 'registry-p1-v1',
      providers: [
        {
          id: 'openai-primary',
          kind: 'openai' as const,
          origin: 'https://api.openai.com',
          credentialRef: 'secret:synthetic-openai-ref',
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
      ],
    };

    const origin = 'https://management.synthetic.test';
    const handle = createBuiltinManagementHandler({
      client: conn,
      connection: conn,
      origin,
      now: () => 1_700_000_000_000,
      monotonic: () => 1_700_000_000_000,
      iamWrites: { connection: conn },
      routingWrites: { connection: conn, loadRegistry: async () => registry },
      providerAccounts: providerAccountsPort,
    });

    const req = async (
      path: string,
      opts: { method?: 'GET' | 'POST'; cookie?: string; csrf?: string; body?: unknown } = {},
    ) => {
      const method = opts.method ?? 'GET';
      const headers = new Headers({
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-dest': 'empty',
        'x-iamrouter-management': '1',
        accept: 'application/json',
      });
      if (opts.cookie) headers.set('cookie', opts.cookie);
      if (opts.csrf) headers.set('x-csrf-token', opts.csrf);
      if (method === 'POST') {
        headers.set('origin', origin);
        headers.set('content-type', 'application/json');
      }
      return handle(
        new Request(`${origin}${path}`, {
          method,
          headers,
          ...(method === 'POST' ? { body: JSON.stringify(opts.body ?? {}) } : {}),
        }),
      );
    };

    const signIn = async (account: string, password: string) => {
      const boot = await req('/management/auth/bootstrap');
      const bootCookie = boot.headers.get('set-cookie')?.split(';')[0] ?? '';
      const bootBody = (await boot.json()) as { csrf: string };
      const login = await req('/management/auth/login', {
        method: 'POST',
        cookie: bootCookie,
        body: { account, password, csrf: bootBody.csrf },
      });
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
      const body = (await login.json()) as { csrf: string };
      return { cookie, csrf: body.csrf };
    };

    // RoutingOperator can read, create, and publish routing configurations, and session exposes routingRead/routingWrite
    const routerAuth = await signIn('router', routerPw);
    const routerSessionRes = await req('/management/auth/session', { cookie: routerAuth.cookie });
    assert.equal(routerSessionRes.status, 200);
    const routerSession = (await routerSessionRes.json()) as {
      permissions: { routingRead: boolean; routingWrite: boolean; isAdmin: boolean };
    };
    assert.equal(routerSession.permissions.routingRead, true);
    assert.equal(routerSession.permissions.routingWrite, true);
    assert.equal(routerSession.permissions.isAdmin, false);

    const createRoutingRes = await req('/management/v1/routing-configurations/create', {
      method: 'POST',
      cookie: routerAuth.cookie,
      csrf: routerAuth.csrf,
      body: {
        configuration: {
          schemaVersion: 1,
          providers: [{ id: 'openai-primary', kind: 'openai', origin: 'https://api.openai.com' }],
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
                  priority: 10,
                },
              ],
              research: { enabled: false, environment: 'research', sharePrompt: false },
            },
          ],
        },
      },
    });
    assert.equal(
      createRoutingRes.status,
      201,
      'RoutingOperator must be allowed to create routing revision',
    );
    const createdBody = (await createRoutingRes.json()) as { revision: number };
    assert.equal(createdBody.revision, 1);

    const readRoutingRes = await req('/management/v1/routing-configurations/read', {
      method: 'POST',
      cookie: routerAuth.cookie,
      csrf: routerAuth.csrf,
      body: { revision: createdBody.revision },
    });
    assert.equal(
      readRoutingRes.status,
      200,
      'RoutingOperator must be allowed to read routing config',
    );

    const publishRoutingRes = await req('/management/v1/routing-configurations/publish', {
      method: 'POST',
      cookie: routerAuth.cookie,
      csrf: routerAuth.csrf,
      body: { revision: createdBody.revision, expectedRevision: null, expectedGeneration: 0 },
    });
    assert.equal(
      publishRoutingRes.status,
      200,
      'RoutingOperator must be allowed to publish routing revision',
    );

    // Least privilege: RoutingOperator cannot read IAM users
    const routerIamRes = await req('/management/v1/iam/users', { cookie: routerAuth.cookie });
    assert.equal(routerIamRes.status, 403);

    // ProviderKeyManager can list and write provider accounts, and session exposes routingRead/routingWrite
    const keyMgrAuth = await signIn('keymgr', keyMgrPw);
    const keyMgrSessionRes = await req('/management/auth/session', { cookie: keyMgrAuth.cookie });
    assert.equal(keyMgrSessionRes.status, 200);
    const keyMgrSession = (await keyMgrSessionRes.json()) as {
      permissions: { routingRead: boolean; routingWrite: boolean; isAdmin: boolean };
    };
    assert.equal(keyMgrSession.permissions.routingRead, true);
    assert.equal(keyMgrSession.permissions.routingWrite, true);
    assert.equal(keyMgrSession.permissions.isAdmin, false);

    const listProvidersRes = await req('/management/v1/provider-accounts', {
      cookie: keyMgrAuth.cookie,
    });
    assert.equal(
      listProvidersRes.status,
      200,
      'ProviderKeyManager must be allowed to list provider accounts',
    );

    const writeProviderRes = await req('/management/v1/provider-accounts/write', {
      method: 'POST',
      cookie: keyMgrAuth.cookie,
      csrf: keyMgrAuth.csrf,
      body: {
        action: 'create',
        accountId: 'openai-prod',
        providerKind: 'openai',
        origin: 'https://api.openai.com',
        label: 'OpenAI Production',
        enabled: true,
        credential: 'sk-synthetic-provider-key-for-p1-regression-test',
      },
    });
    assert.equal(
      writeProviderRes.status,
      201,
      'ProviderKeyManager must be allowed to write provider accounts',
    );

    // Least privilege: ProviderKeyManager cannot publish routing revisions
    const keyMgrPublishRes = await req('/management/v1/routing-configurations/publish', {
      method: 'POST',
      cookie: keyMgrAuth.cookie,
      csrf: keyMgrAuth.csrf,
      body: { revision: createdBody.revision, expectedRevision: 1, expectedGeneration: 1 },
    });
    assert.equal(keyMgrPublishRes.status, 403);
  } finally {
    await db.close();
  }
});

test('P2 #1 regression: DenyHighCostModels and RouteInvokeScoped align with live gateway llm:InvokeModel and llm:UseProvider resources', () => {
  const modelInvokeAll = MANAGED_POLICIES.find((p) => p.id === 'ModelInvokeAll');
  const denyHighCost = IAM_POLICY_TEMPLATES.find((t) => t.id === 'DenyHighCostModels');
  const routeScoped = IAM_POLICY_TEMPLATES.find((t) => t.id === 'RouteInvokeScoped');
  assert.ok(modelInvokeAll && denyHighCost && routeScoped);

  const combinedStatements = [
    ...parsePolicyDocument(modelInvokeAll.document).statements,
    ...parsePolicyDocument(denyHighCost.document).statements,
  ];
  for (const highCostAlias of [
    'model:anthropic/claude-opus-4',
    'model:claude-opus-4',
    'model:openai/o1',
    'model:openai/o3-pro',
  ]) {
    const decision = evaluate({
      principalActive: true,
      statements: combinedStatements,
      action: 'llm:InvokeModel',
      resource: highCostAlias,
    });
    assert.equal(decision.effect, 'Deny', `expected DenyHighCostModels to deny ${highCostAlias}`);
    assert.equal(decision.reason, 'explicit-deny');
  }
  assert.equal(
    evaluate({
      principalActive: true,
      statements: combinedStatements,
      action: 'llm:InvokeModel',
      resource: 'model:google/gemini-2.5-flash',
    }).effect,
    'Allow',
  );

  // RouteInvokeScoped alone must allow live gateway invocation of auto and auto:coding + provider:*
  const scopedStatements = parsePolicyDocument(routeScoped.document).statements;
  assert.equal(
    evaluate({
      principalActive: true,
      statements: scopedStatements,
      action: 'llm:InvokeModel',
      resource: 'model:auto',
    }).effect,
    'Allow',
  );
  assert.equal(
    evaluate({
      principalActive: true,
      statements: scopedStatements,
      action: 'llm:InvokeModel',
      resource: 'model:auto:coding',
    }).effect,
    'Allow',
  );
  assert.equal(
    evaluate({
      principalActive: true,
      statements: scopedStatements,
      action: 'llm:UseProvider',
      resource: 'provider:openai',
    }).effect,
    'Allow',
  );
  assert.equal(
    evaluate({
      principalActive: true,
      statements: scopedStatements,
      action: 'llm:InvokeModel',
      resource: 'model:anthropic/claude-opus-4',
    }).effect,
    'Deny',
  );
});

test('P2 #3 & P3 regressions: built-in Set as default clears stale editor state, validateClientPolicyDoc rejects invalid Sid/Id/Condition types, and comma in StringEquals is preserved', async () => {
  const root = new FakeNode('div');
  let activeVersion = 2;
  const v1Doc = {
    Version: '2026-12-17',
    Statement: [
      {
        Sid: 'OriginalV1Rule',
        Effect: 'Allow',
        Action: ['route:Invoke'],
        Resource: ['arn:iamrouter::route/auto'],
      },
    ],
  };
  const v2Doc = {
    Version: '2026-12-17',
    Statement: [
      {
        Sid: 'LatestV2Rule',
        Effect: 'Deny',
        Action: ['route:Invoke'],
        Resource: ['arn:iamrouter::route/*'],
        Condition: {
          StringEquals: { 'sso:Group': 'eng, core' },
          NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 },
        },
      },
    ],
  };

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path, init) {
      if (init?.method === 'POST' && path === '/management/v1/iam/policies/write') {
        const body = init.body as { action?: string; versionNumber?: number };
        if (body.action === 'set-default' && body.versionNumber) {
          activeVersion = body.versionNumber;
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ ok: true }),
          text: async () => '{}',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/catalog') {
        return {
          status: 200,
          ok: true,
          json: async () => getPolicyCatalog(),
          text: async () => JSON.stringify(getPolicyCatalog()),
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/policies') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                policyId: 'RollbackPolicy',
                kind: 'custom',
                description: 'Versioned custom policy',
                version: `v${activeVersion}`,
                defaultVersion: activeVersion,
                document: activeVersion === 1 ? v1Doc : v2Doc,
                versions: [
                  {
                    versionNumber: 2,
                    versionLabel: 'v2',
                    createdBy: 'human:owner',
                    createdAtMs: 2000,
                    document: v2Doc,
                  },
                  {
                    versionNumber: 1,
                    versionLabel: 'v1',
                    createdBy: 'human:owner',
                    createdAtMs: 1000,
                    document: v1Doc,
                  },
                ],
                attachedTo: { users: [], groups: [], roles: [] },
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };

  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: true,
      usageReadSelf: true,
      tokenManage: true,
      tokenManageSelf: true,
      routingRead: true,
      routingWrite: true,
      auditRead: true,
    },
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open(session);
  await flush();

  all(root)
    .find((n) => n.attributes['data-view'] === 'iam')
    ?.click();
  await flush();
  all(root)
    .find((n) => n.attributes['data-iam-tab'] === 'policies')
    ?.click();
  await flush();
  all(root)
    .find((n) => n.tag === 'button' && n.textContent === 'RollbackPolicy')
    ?.click();
  await flush();

  // P3 comma preservation: edit the numeric condition row (5 -> 10) and verify untouched StringEquals "eng, core" stays a single string
  const numInput = all(root).find((n) => n.tag === 'input' && n.value === '5');
  assert.ok(numInput, 'missing numeric condition input');
  numInput.value = '10';
  numInput.fire('change');
  await flush();

  all(root)
    .find((n) => n.tag === 'button' && n.textContent === 'JSON Editor')
    ?.click();
  await flush();
  const taAfterCond = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(taAfterCond);
  const parsedCondDoc = JSON.parse(taAfterCond.value) as {
    Statement: [{ Condition: { StringEquals: Record<string, unknown> } }];
  };
  assert.equal(
    parsedCondDoc.Statement[0].Condition.StringEquals['sso:Group'],
    'eng, core',
    'editing another condition must not split an untouched single StringEquals value containing a comma',
  );

  // P3 client validation parity: invalid Sid, Id, condition key, numeric, bool, and IP/CIDR operands must fail validation
  const invalidDocs = [
    {
      Version: '2026-12-17',
      Id: '',
      Statement: [{ Effect: 'Allow', Action: 'route:Invoke', Resource: '*' }],
    },
    {
      Version: '2026-12-17',
      Statement: [{ Sid: '', Effect: 'Allow', Action: 'route:Invoke', Resource: '*' }],
    },
    {
      Version: '2026-12-17',
      Statement: [
        {
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: '*',
          Condition: { NumericGreaterThan: { 'bad key': 5 } },
        },
      ],
    },
    {
      Version: '2026-12-17',
      Statement: [
        {
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: '*',
          Condition: { NumericGreaterThan: { 'iam:SpendTodayUsd': 'not-a-number' } },
        },
      ],
    },
    {
      Version: '2026-12-17',
      Statement: [
        {
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: '*',
          Condition: { Bool: { 'jev:PromptShared': 'maybe' } },
        },
      ],
    },
    {
      Version: '2026-12-17',
      Statement: [
        {
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: '*',
          Condition: { IpAddress: { 'iam:SourceIp': '999.999.999.999/99' } },
        },
      ],
    },
  ];
  for (const bad of invalidDocs) {
    taAfterCond.value = JSON.stringify(bad, null, 2);
    taAfterCond.fire('input');
    const text = content(root);
    assert.match(
      text,
      /validation error\(s\)/,
      `expected client validator to reject ${JSON.stringify(bad)}`,
    );
  }

  // P2 #3 regression: click "Set as default" on v1 and verify editor reloads v1 (not stale v2!)
  const setDefaultBtn = all(root).find(
    (n) => n.tag === 'button' && n.textContent === 'Set as default',
  );
  assert.ok(setDefaultBtn, 'missing Set as default button');
  setDefaultBtn.click();
  await flush();

  const taAfterRollback = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(taAfterRollback);
  assert.match(
    taAfterRollback.value,
    /OriginalV1Rule/,
    'Set as default must sync editor document to the newly active rolled-back version',
  );
  assert.doesNotMatch(taAfterRollback.value, /LatestV2Rule/);
  assert.doesNotMatch(content(root), /Unsaved policy changes/);
});

test('P2 #2 & P3 shadcn regressions: stable statement keys, loadAll deps, Policy Versions table, JSON Editor guard, and routingRead nav gating', async () => {
  const iamViewSrc = await readFile(
    new URL('../src/management/shadcn/views/IamView.tsx', import.meta.url),
    'utf8',
  );
  const appSrc = await readFile(
    new URL('../src/management/shadcn/App.tsx', import.meta.url),
    'utf8',
  );

  // Statement card key must not depend on mutable stmt.Sid or stmt.Effect
  assert.doesNotMatch(
    iamViewSrc,
    /key=\{`\$\{selectedPolicy\.policyId\}-\$\{stmt\.Sid/,
    'Statement card key must not include mutable stmt.Sid/stmt.Effect',
  );
  // loadAll must not depend on selectedPolicyId
  assert.doesNotMatch(
    iamViewSrc,
    /\[request,\s*onUnauthenticated,\s*selectedPolicyId\]/,
    'loadAll must not refetch all 4 IAM endpoints when selectedPolicyId changes',
  );
  // Policy Versions table & Set as default rollback rendered in shadcn
  assert.match(iamViewSrc, /Policy Versions/);
  assert.match(iamViewSrc, /Set as default/);
  // Clicking JSON Editor while already in JSON mode must not overwrite editorJson
  assert.match(iamViewSrc, /if \(editorMode === 'visual'\)/);
  // Routing nav gated on routingRead in shadcn App.tsx
  assert.match(appSrc, /routingRead/);

  // Unit tests for shadcn iam-builder helpers (decimals, multi-CIDRs, comma preservation, routingRead nav gating)
  assert.equal(isPartialConditionDraft('number', '5.'), true);
  assert.equal(isPartialConditionDraft('number', '5.5'), false);
  assert.equal(isPartialConditionDraft('cidr', '10.0.0.0/8,'), true);
  assert.equal(isPartialConditionDraft('cidr', '10.0.0.0/8, 192.168.0.0/16'), false);

  const builtMulti = buildConditionBlock([
    {
      op: 'NumericGreaterThanEquals',
      key: 'iam:SpendTodayUsd',
      val: '5.5',
      edited: true,
    },
    {
      op: 'NotIpAddress',
      key: 'iam:SourceIp',
      val: '10.0.0.0/8, 192.168.0.0/16',
      edited: true,
    },
  ]);
  assert.deepEqual(builtMulti, {
    NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5.5 },
    NotIpAddress: { 'iam:SourceIp': ['10.0.0.0/8', '192.168.0.0/16'] },
  });

  // Untouched single StringEquals with literal comma is preserved when another condition is edited
  const flattened = flattenConditions({
    StringEquals: { 'sso:Group': 'eng, core' },
    NumericGreaterThan: { 'iam:RequestsLastMinute': 30 },
  });
  const rebuilt = buildConditionBlock(
    flattened.map((row) =>
      row.key === 'iam:RequestsLastMinute' ? { ...row, val: '60', edited: true } : row,
    ),
  );
  assert.deepEqual(rebuilt, {
    StringEquals: { 'sso:Group': 'eng, core' },
    NumericGreaterThan: { 'iam:RequestsLastMinute': 60 },
  });

  // Non-admin RoutingOperator can see /routing but not /iam
  assert.equal(
    canViewShadcnNavItem('routing', { isAdmin: false, iamRead: false, routingRead: true }),
    true,
  );
  assert.equal(
    canViewShadcnNavItem('iam', { isAdmin: false, iamRead: false, routingRead: true }),
    false,
  );
  // Fail-closed default hides both /routing and /iam
  assert.equal(canViewShadcnNavItem('routing', {}), false);
  assert.equal(canViewShadcnNavItem('iam', {}), false);
});

test('review 6392490295 regressions: colliding (op, key) conditions never overwrite/delete and Clone is disabled when editorErrors > 0', async () => {
  // 1) Built-in dashboard DOM test for condition collision protection & Clone button disabled state
  const root = new FakeNode('div');
  const policyDoc = {
    Version: '2026-12-17',
    Statement: [
      {
        Sid: 'RangeGuard',
        Effect: 'Deny',
        Action: ['route:Invoke'],
        Resource: ['arn:iamrouter::route/*'],
        Condition: {
          NumericEquals: { 'iam:SpendTodayUsd': 5 },
          NumericLessThan: { 'iam:SpendTodayUsd': 10 },
        },
      },
    ],
  };

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    async request(path) {
      if (path === '/management/v1/iam/catalog') {
        return {
          status: 200,
          ok: true,
          json: async () => getPolicyCatalog(),
          text: async () => JSON.stringify(getPolicyCatalog()),
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/iam/policies') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            object: 'list',
            data: [
              {
                policyId: 'CollisionTestPolicy',
                kind: 'custom',
                description: 'Condition collision regression policy',
                version: 'v1',
                defaultVersion: 1,
                document: policyDoc,
                versions: [
                  {
                    versionNumber: 1,
                    versionLabel: 'v1',
                    createdBy: 'human:owner',
                    createdAtMs: 1000,
                    document: policyDoc,
                  },
                ],
                attachedTo: { users: [], groups: [], roles: [] },
              },
            ],
          }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ object: 'list', data: [] }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 17),
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
  };

  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: true,
      routingWrites: false,
      iam: true,
      iamWrites: true,
      overview: true,
    },
    permissions: {
      isAdmin: true,
      iamRead: true,
      iamWrite: true,
      usageReadAll: true,
      usageReadSelf: true,
      tokenManage: true,
      tokenManageSelf: true,
      routingRead: true,
      routingWrite: true,
      auditRead: true,
    },
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open(session);
  await flush();

  all(root)
    .find((n) => n.attributes['data-view'] === 'iam')
    ?.click();
  await flush();
  all(root)
    .find((n) => n.attributes['data-iam-tab'] === 'policies')
    ?.click();
  await flush();
  all(root)
    .find((n) => n.tag === 'button' && n.textContent === 'CollisionTestPolicy')
    ?.click();
  await flush();

  // Attempt to change the second condition row's operator (NumericLessThan -> NumericEquals) to collide with row 0
  const lessThanSelect = all(root).find((n) => n.tag === 'select' && n.value === 'NumericLessThan');
  assert.ok(lessThanSelect, 'missing NumericLessThan operator select');
  lessThanSelect.value = 'NumericEquals';
  lessThanSelect.fire('change');
  await flush();

  // Must show collision feedback and preserve BOTH original clauses without overwriting/deleting!
  assert.match(content(root), /already exists/i);
  all(root)
    .find((n) => n.tag === 'button' && n.textContent === 'JSON Editor')
    ?.click();
  await flush();
  const ta = all(root).find(
    (n) => n.tag === 'textarea' && n.attributes['aria-label'] === 'Policy JSON editor',
  );
  assert.ok(ta);
  const parsedDoc = JSON.parse(ta.value) as {
    Statement: [{ Condition: Record<string, Record<string, unknown>> }];
  };
  assert.deepEqual(parsedDoc.Statement[0].Condition, {
    NumericEquals: { 'iam:SpendTodayUsd': 5 },
    NumericLessThan: { 'iam:SpendTodayUsd': 10 },
  });

  // P3 regression: invalid JSON disables Clone as Custom Policy in built-in dashboard, valid JSON re-enables it
  const cloneBtn = all(root).find(
    (n) => n.tag === 'button' && n.attributes['data-clone-policy'] === 'CollisionTestPolicy',
  );
  assert.ok(cloneBtn, 'missing Clone as Custom Policy button');
  assert.equal(cloneBtn.disabled, false);
  ta.value = '{ broken json';
  ta.fire('input');
  assert.equal(cloneBtn.disabled, true, 'Clone button must be disabled when JSON has errors');
  ta.value = JSON.stringify(policyDoc, null, 2);
  ta.fire('input');
  assert.equal(cloneBtn.disabled, false, 'Clone button must re-enable when JSON becomes valid');

  // 2) Shadcn iam-builder & IamView collision + Clone-disabled checks
  const checkedCollision = buildConditionBlockChecked([
    { op: 'NumericEquals', key: 'iam:SpendTodayUsd', val: '5', edited: true },
    { op: 'NumericEquals', key: 'iam:SpendTodayUsd', val: '10', edited: true },
  ]);
  assert.equal(checkedCollision.ok, false);
  if (!checkedCollision.ok) {
    assert.deepEqual(checkedCollision.collision, {
      op: 'NumericEquals',
      key: 'iam:SpendTodayUsd',
    });
    assert.match(checkedCollision.error, /already exists/i);
  }
  assert.throws(
    () =>
      buildConditionBlock([
        { op: 'NumericEquals', key: 'iam:SpendTodayUsd', val: '5', edited: true },
        { op: 'NumericEquals', key: 'iam:SpendTodayUsd', val: '10', edited: true },
      ]),
    /already exists/i,
  );

  // pickUnusedOperatorForKey picks a non-colliding operator for numeric range, and returns undefined for exhausted Bool
  assert.equal(
    pickUnusedOperatorForKey(
      [{ op: 'NumericEquals', key: 'iam:SpendTodayUsd', val: '5' }],
      'iam:SpendTodayUsd',
      'number',
    ),
    'NumericNotEquals',
  );
  assert.equal(
    pickUnusedOperatorForKey(
      [{ op: 'Bool', key: 'jev:PromptShared', val: 'true' }],
      'jev:PromptShared',
      'boolean',
    ),
    undefined,
  );

  // pickNextUnusedConditionRow picks a 9th non-colliding (op, key) even when all 8 catalog keys are already used
  const allEightRows = getPolicyCatalog().conditionKeys.map((k) => {
    const op = getPolicyCatalog().conditionOperators.find((o) => o.valueType === k.valueType);
    return {
      op: op?.id ?? ('StringEquals' as const),
      key: k.id,
      val: k.placeholder,
    };
  });
  const ninth = pickNextUnusedConditionRow(allEightRows);
  assert.ok(ninth, 'expected non-colliding 9th condition row');
  const builtNine = buildConditionBlockChecked([...allEightRows, ninth]);
  assert.equal(builtNine.ok, true);

  const iamViewSrc = await readFile(
    new URL('../src/management/shadcn/views/IamView.tsx', import.meta.url),
    'utf8',
  );
  const cloneIdx = iamViewSrc.indexOf('Clone as Custom');
  assert.ok(cloneIdx > 0, 'missing Clone as Custom button in shadcn IamView');
  assert.match(
    iamViewSrc.slice(Math.max(0, cloneIdx - 700), cloneIdx),
    /disabled=\{busy \|\| editorErrors\.length > 0\}/,
    'shadcn Clone as Custom button must be disabled when editorErrors.length > 0',
  );
});
