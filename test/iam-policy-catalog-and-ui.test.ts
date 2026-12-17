import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createBuiltinManagementHandler } from '../src/gateway/builtin-management-http.ts';
import { hashManagementPassword } from '../src/identity/builtin-management-password.ts';
import { bootstrapFirstOwner } from '../src/identity/postgres-builtin-management.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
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
