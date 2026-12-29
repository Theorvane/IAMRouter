import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { build as esbuild } from 'esbuild';
import {
  type DashboardEnv,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import {
  classifyProviderRowType,
  isValidPublicHttpsOriginClient,
  parseQuotaLimitInput,
  slugifyCustomAccountId,
} from '../src/management/provider-account-helpers.ts';
import { PROVIDER_CATALOG } from '../src/providers/provider-catalog.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

function textOf(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);

test('provider-account-helpers validates SSRF origins, auto-slugs custom IDs, classifies row types, and parses quota caps', () => {
  // Slugify custom provider display names
  assert.equal(slugifyCustomAccountId('My vLLM Cluster'), 'custom-my-vllm-cluster');
  assert.equal(slugifyCustomAccountId('  Together / EU-West #1 '), 'custom-together-eu-west-1');
  assert.equal(slugifyCustomAccountId('사내 추론 서버'), 'custom-provider');
  assert.ok(slugifyCustomAccountId('a'.repeat(100)).length <= 64);

  // Public HTTPS origin client validator (SSRF blocking)
  assert.equal(isValidPublicHttpsOriginClient('https://api.example.com'), true);
  assert.equal(isValidPublicHttpsOriginClient('https://vllm.example.org:8443'), true);
  for (const bad of [
    'http://api.example.com',
    'https://api.example.com/v1',
    'https://api.example.com/',
    'https://user:pass@api.example.com',
    'https://localhost',
    'https://sub.localhost',
    'https://vllm.local',
    'https://service.internal',
    'https://intranet',
    'https://127.0.0.1',
    'https://10.0.0.1',
    'https://172.16.0.1',
    'https://192.168.1.5',
    'https://169.254.169.254',
    'https://[::1]',
    'https://[fe80::1]',
    'https://[fc00::1]',
    'https://2130706433',
    '',
  ]) {
    assert.equal(isValidPublicHttpsOriginClient(bad), false, `expected reject for ${bad}`);
  }

  // Row type classification
  assert.equal(
    classifyProviderRowType({
      providerKind: 'custom',
      billingTier: 'payg',
      authMechanism: 'keyless_or_api_key',
      credentialConfigured: false,
    }),
    'unavailable',
  );
  assert.equal(
    classifyProviderRowType({
      providerKind: 'kilo',
      billingTier: 'free',
      authMechanism: 'keyless_or_api_key',
      credentialConfigured: false,
    }),
    'unavailable',
  );
  assert.equal(
    classifyProviderRowType({
      providerKind: 'groq',
      billingTier: 'free',
      authMechanism: 'api_key',
      credentialConfigured: true,
    }),
    'general',
  );
  assert.equal(
    classifyProviderRowType({
      providerKind: 'openai',
      billingTier: 'payg',
      authMechanism: 'api_key',
      credentialConfigured: true,
    }),
    'general',
  );

  // Quota input parsing
  assert.deepEqual(parseQuotaLimitInput(''), { ok: true, value: null });
  assert.deepEqual(parseQuotaLimitInput('1500'), { ok: true, value: 1500 });
  assert.deepEqual(parseQuotaLimitInput('0'), { ok: false });
  assert.deepEqual(parseQuotaLimitInput('-5'), { ok: false });
  assert.deepEqual(parseQuotaLimitInput('12.5'), { ok: false });
});

test('built-in /providers list-first UX: active settings, closed-row unavailable state, delete confirm, and supported catalog picker', async () => {
  const root = new FakeNode('div');
  const i18n = createI18n({ navigator: { language: 'en-US' } });
  const writes: Record<string, unknown>[] = [];
  let accounts: Record<string, unknown>[] = [
    {
      accountId: 'acct-google-01',
      providerKind: 'google',
      label: 'Google AI Studio',
      origin: 'https://generativelanguage.googleapis.com',
      enabled: true,
      authMechanism: 'api_key',
      billingTier: 'free',
      quotaUnit: 'RPD',
      quotaLimit: 1500,
      quotaResetPolicy: 'midnight_pt',
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
    {
      accountId: 'acct-openai-disabled',
      providerKind: 'openai',
      label: 'OpenAI Backup',
      origin: 'https://api.openai.com',
      enabled: false,
      authMechanism: 'api_key',
      billingTier: 'payg',
      quotaUnit: null,
      quotaLimit: null,
      quotaResetPolicy: null,
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
    {
      accountId: 'acct-kilo-keyless',
      providerKind: 'kilo',
      label: 'Kilo Public',
      origin: 'https://api.kilo.ai',
      enabled: true,
      authMechanism: 'keyless_or_api_key',
      billingTier: 'free',
      quotaUnit: 'RPH',
      quotaLimit: 200,
      quotaResetPolicy: 'rolling_1h',
      cooldownUntilMs: null,
      credentialConfigured: false,
      credentialKeyVersion: null,
      credentialUpdatedAtMs: null,
      updatedAtMs: NOW,
    },
    {
      accountId: 'custom-vllm-eu',
      providerKind: 'custom',
      label: 'EU vLLM Endpoint',
      origin: 'https://vllm-eu.example.com',
      enabled: true,
      authMechanism: 'keyless_or_api_key',
      billingTier: 'payg',
      quotaUnit: 'TPM',
      quotaLimit: 80_000,
      quotaResetPolicy: 'rolling_1m',
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
  ];

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    now: () => NOW,
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    i18n: {
      getLocale: () => i18n.getLocale(),
      setLocale: (loc) => i18n.setLocale(loc),
      t: (key, fallback, vars) => i18n.translateDynamic(key, fallback, vars),
      translateErrorCode: (code) => i18n.translateErrorCode(code),
      subscribe: (fn) => i18n.subscribe(fn),
    },
    async request(path, init) {
      if (path === '/management/v1/providers/catalog') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: PROVIDER_CATALOG }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/provider-accounts') {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: accounts }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path === '/management/v1/provider-accounts/write') {
        const body = (init?.body ?? {}) as Record<string, unknown>;
        writes.push(body);
        if (body.action === 'delete') {
          accounts = accounts.filter((a) => a.accountId !== body.accountId);
          return {
            status: 200,
            ok: true,
            json: async () => ({ account: { accountId: body.accountId } }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        if (body.action === 'create') {
          const created = {
            accountId: body.accountId,
            providerKind: body.providerKind,
            label: body.label,
            origin: body.origin,
            enabled: body.enabled === true,
            authMechanism: body.keyless === true ? 'keyless_or_api_key' : 'api_key',
            billingTier: body.quotaLimit ? 'capped' : 'payg',
            quotaUnit: body.quotaUnit ?? null,
            quotaLimit: body.quotaLimit ?? null,
            quotaResetPolicy: body.quotaResetPolicy ?? null,
            cooldownUntilMs: null,
            credentialConfigured: body.keyless !== true,
            credentialKeyVersion: body.keyless === true ? null : 'wk-1',
            credentialUpdatedAtMs: body.keyless === true ? null : NOW,
            updatedAtMs: NOW,
          };
          accounts = [...accounts, created];
          return {
            status: 201,
            ok: true,
            json: async () => ({ account: created }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        if (body.action === 'update') {
          accounts = accounts.map((a) =>
            a.accountId === body.accountId
              ? {
                  ...a,
                  label: body.label,
                  enabled: body.enabled,
                  quotaLimit: body.quotaLimit ?? null,
                  quotaUnit: body.quotaUnit ?? null,
                  quotaResetPolicy: body.quotaResetPolicy ?? null,
                }
              : a,
          );
          return {
            status: 200,
            ok: true,
            json: async () => ({ account: accounts.find((a) => a.accountId === body.accountId) }),
            text: async () => '',
            headers: { get: () => null },
          };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ account: { credentialKeyVersion: 'wk-2' } }),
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
  };

  const dashboard = mountManagementDashboard(env);
  dashboard.open({
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      providerAccounts: true,
    },
  });
  await flush();

  const provNav = all(root).find((n) => n.attributes['data-view'] === 'providers');
  assert.ok(provNav);
  provNav.fire('click');
  await flush();

  // 1. Strict CSP: zero inline style attributes anywhere
  assert.equal(
    all(root).some((n) => 'style' in n.attributes),
    false,
    'zero inline style attributes allowed',
  );

  // 2. Main surface renders all four historical/active rows without a catalog wall or custom shortcut
  assert.equal(
    all(root).filter((n) => (n.attributes['data-action'] ?? '').startsWith('pa-catalog-connect:'))
      .length,
    0,
  );
  assert.equal(all(root).filter((n) => 'data-account-row' in n.attributes).length, 4);
  const initialText = textOf(root);
  assert.match(initialText, /1,500 RPD/u);
  assert.match(initialText, /Unlimited/u);
  assert.match(initialText, /Encrypted · wk-1/u);
  assert.match(initialText, /Unavailable/u);
  assert.match(initialText, /\+ Add Provider/u);
  assert.doesNotMatch(initialText, /\+ Custom Provider|Pay-as-you-go/u);
  assert.equal(
    all(root).some((n) => n.attributes['data-action'] === 'pa-open-custom'),
    false,
  );
  assert.equal(
    all(root).some((n) => n.attributes['data-provider-tab'] === 'custom'),
    false,
  );

  // 3. Compact filter pills (Enabled, Disabled, All)
  all(root)
    .find((n) => n.attributes['data-provider-tab'] === 'disabled')
    ?.fire('click');
  await flush();
  assert.equal(all(root).filter((n) => 'data-account-row' in n.attributes).length, 1);
  assert.match(textOf(root), /OpenAI Backup/u);
  all(root)
    .find((n) => n.attributes['data-provider-tab'] === 'all')
    ?.fire('click');
  await flush();

  // 4. Search by origin filters in-place without losing input
  const listSearch = all(root).find((n) => n.attributes['data-field'] === 'pa-list-search');
  assert.ok(listSearch);
  listSearch.value = 'vllm-eu.example.com';
  listSearch.fire('input');
  assert.equal(all(root).filter((n) => 'data-account-row' in n.attributes).length, 1);
  listSearch.value = '';
  listSearch.fire('input');
  assert.equal(all(root).filter((n) => 'data-account-row' in n.attributes).length, 4);

  // 5. Closed rows expose only disable/delete history actions; active providers keep settings.
  assert.equal(
    all(root).some((n) => n.attributes['data-action'] === 'pa-settings:custom-vllm-eu'),
    false,
  );
  assert.equal(
    all(root).some((n) => n.attributes['data-action'] === 'pa-rotate:custom-vllm-eu'),
    false,
  );
  all(root)
    .find((n) => n.attributes['data-action'] === 'pa-settings:acct-google-01')
    ?.fire('click');
  await flush();
  assert.ok(all(root).some((n) => n.attributes['data-settings-panel'] === 'acct-google-01'));
  assert.equal(
    all(root).some((n) => n.attributes['data-field'] === 'pa-edit-origin'),
    false,
    'active provider origin stays pinned and read-only',
  );
  const editLabel = all(root).find((n) => n.attributes['data-field'] === 'pa-edit-label');
  const settingsForm = all(root).find((n) => n.attributes['data-form'] === 'pa-settings-update');
  const clearQuotaBtn = all(root).find((n) => n.attributes['data-action'] === 'pa-clear-quota');
  assert.ok(editLabel && settingsForm && clearQuotaBtn);
  editLabel.value = 'Google Renamed';
  editLabel.fire('input');
  clearQuotaBtn.fire('click');
  settingsForm.fire('submit');
  await flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], {
    action: 'update',
    accountId: 'acct-google-01',
    label: 'Google Renamed',
    enabled: true,
    quotaLimit: null,
    quotaUnit: null,
    quotaResetPolicy: null,
  });

  // 6. Quick Delete with 2-step confirmation on a historical row
  all(root)
    .find((n) => n.attributes['data-action'] === 'pa-delete:acct-openai-disabled')
    ?.fire('click');
  await flush();
  const confirmDel = all(root).find(
    (n) => n.attributes['data-action'] === 'pa-delete-confirm:acct-openai-disabled',
  );
  assert.ok(confirmDel);
  confirmDel.fire('click');
  await flush();
  assert.ok(
    writes.some((write) => write.action === 'delete' && write.accountId === 'acct-openai-disabled'),
  );
  assert.equal(all(root).filter((n) => 'data-account-row' in n.attributes).length, 3);

  // 7. + Add Provider modal lists only active selectable catalog entries and connects cleanly.
  all(root)
    .find((n) => n.attributes['data-action'] === 'pa-open-catalog')
    ?.fire('click');
  await flush();
  const catSearch = all(root).find((n) => n.attributes['data-field'] === 'pa-catalog-search');
  assert.ok(catSearch);
  assert.equal(
    all(root).filter((n) => (n.attributes['data-action'] ?? '').startsWith('pa-catalog-connect:'))
      .length,
    PROVIDER_CATALOG.length,
  );
  assert.equal(
    all(root).some((n) => n.attributes['data-modal'] === 'pa-custom'),
    false,
  );
  catSearch.value = 'cerebras';
  catSearch.fire('input');
  const matched = all(root).filter((n) =>
    (n.attributes['data-action'] ?? '').startsWith('pa-catalog-connect:'),
  );
  assert.equal(matched.length, 1);
  assert.equal(matched[0]?.attributes['data-action'], 'pa-catalog-connect:cerebras');
  matched[0]?.fire('click');
  await flush();
  assert.ok(all(root).some((n) => n.attributes['data-modal'] === 'pa-catalog-connect'));
  const createForm = all(root).find((n) => n.attributes['data-form'] === 'pa-create');
  const secret = all(root).find((n) => n.attributes['data-field'] === 'pa-credential');
  assert.ok(createForm && secret);
  secret.value = 'synthetic-cerebras-secret';
  createForm.fire('submit');
  await flush();
  const createdWrite = writes.find((write) => write.action === 'create');
  assert.equal(createdWrite?.providerKind, 'cerebras');
  assert.equal(createdWrite?.accountId, 'acct-cerebras-01');
  assert.equal(createdWrite?.origin, 'https://api.cerebras.ai');
  assert.doesNotMatch(textOf(root), /synthetic-cerebras-secret/u);
});

test('built-in Providers joins Models account issues, filters with search/tabs, and clears on session events', async () => {
  const root = new FakeNode('div');
  const i18n = createI18n({ navigator: { language: 'en-US' } });
  let accounts: Record<string, unknown>[] = [
    {
      accountId: 'groq-main',
      providerKind: 'groq',
      label: 'Groq',
      origin: 'https://api.groq.com',
      enabled: true,
      authMechanism: 'api_key',
      billingTier: 'free',
      quotaUnit: 'RPD',
      quotaLimit: 1000,
      quotaResetPolicy: 'rolling_24h',
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
    {
      accountId: 'google-main',
      providerKind: 'google',
      label: 'Google',
      origin: 'https://generativelanguage.googleapis.com',
      enabled: true,
      authMechanism: 'api_key',
      billingTier: 'free',
      quotaUnit: 'RPD',
      quotaLimit: 1500,
      quotaResetPolicy: 'midnight_pt',
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
    {
      accountId: 'off-main',
      providerKind: 'custom',
      label: 'Off One',
      origin: 'https://off.example.com',
      enabled: false,
      authMechanism: 'api_key',
      billingTier: 'payg',
      quotaUnit: null,
      quotaLimit: null,
      quotaResetPolicy: null,
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
    {
      accountId: 'custom-vllm',
      providerKind: 'custom',
      label: 'Private vLLM',
      origin: 'https://vllm.example.com',
      enabled: true,
      authMechanism: 'api_key',
      billingTier: 'payg',
      quotaUnit: null,
      quotaLimit: null,
      quotaResetPolicy: null,
      cooldownUntilMs: null,
      credentialConfigured: true,
      credentialKeyVersion: 'wk-1',
      credentialUpdatedAtMs: NOW,
      updatedAtMs: NOW,
    },
  ];
  const callbacks: ((issues: readonly Record<string, unknown>[]) => void)[] = [];
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    now: () => NOW,
    initialView: 'models',
    unauthorized: () => {},
    signOut: () => {},
    download: () => {},
    copy: async () => {},
    mountSelfService: (node, _mode, _canWrite, options) => {
      if (options.onAccountIssues) callbacks.push(options.onAccountIssues as never);
      node.textContent = 'models-panel';
      return { dispose: () => {} };
    },
    i18n: {
      getLocale: () => i18n.getLocale(),
      setLocale: (loc) => i18n.setLocale(loc),
      t: (key, fallback, vars) => i18n.translateDynamic(key, fallback, vars),
      translateErrorCode: (code) => i18n.translateErrorCode(code),
      subscribe: (fn) => i18n.subscribe(fn),
    },
    async request(path, init) {
      if (path === '/management/v1/providers/catalog')
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: PROVIDER_CATALOG }),
          text: async () => '',
          headers: { get: () => null },
        };
      if (path === '/management/v1/provider-accounts')
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: accounts }),
          text: async () => '',
          headers: { get: () => null },
        };
      if (path === '/management/v1/provider-accounts/write') {
        const body = (init?.body ?? {}) as Record<string, unknown>;
        if (body.action === 'set-enabled') {
          accounts = accounts.map((acct) =>
            acct.accountId === body.accountId ? { ...acct, enabled: body.enabled === true } : acct,
          );
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({ account: { accountId: body.accountId } }),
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
  };
  const dashboard = mountManagementDashboard(env);
  const session = {
    principalId: 'human:owner',
    authMethod: 'standard' as const,
    capabilities: {
      usage: false,
      audit: false,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: true,
      providerAccounts: true,
      selfServiceModels: true,
    },
    permissions: {
      isAdmin: false,
      iamRead: false,
      iamWrite: false,
      usageReadAll: false,
      usageReadSelf: false,
      tokenManage: false,
      tokenManageSelf: false,
      routingRead: true,
      routingWrite: true,
      auditRead: false,
    },
  };
  const nav = (view: string) => {
    const button = all(root).find((node) => node.attributes['data-view'] === view);
    assert.ok(button, `missing nav ${view}`);
    button.fire('click');
  };
  const accountRows = () => all(root).filter((node) => 'data-account-row' in node.attributes);
  const issuePill = (key: string) =>
    all(root).find((node) => node.attributes['data-provider-issue'] === key);
  const triggerModelsIssues = (issues: readonly Record<string, unknown>[]) => {
    nav('models');
    const callbacksBefore = callbacks.length;
    assert.ok(callbacks.at(-1));
    assert.ok(callbacks.length >= callbacksBefore);
    callbacks.at(-1)?.(issues);
    nav('providers');
  };

  dashboard.open(session);
  await flush();
  assert.equal(callbacks.length, 1);
  nav('providers');
  await flush();
  assert.equal(accountRows().length, 4);
  assert.ok(textOf(root).includes('Open Models to check account issues'));
  assert.ok(!textOf(root).includes('Last checked in Models'));

  const issues = [
    { accountId: 'groq-main', code: 'discovery_unauthorized', title: 'Key rejected' },
    { accountId: 'google-main', code: 'discovery_rate_limited', title: 'Rate limited' },
    { accountId: 'ghost', code: 'discovery_unauthorized', title: 'Ghost issue' },
  ];
  triggerModelsIssues(issues);
  await flush();
  assert.ok(textOf(root).includes('Last checked in Models'));
  assert.ok(textOf(root).includes('All issues'));
  assert.ok(textOf(root).includes('Key rejected 1'));
  assert.ok(textOf(root).includes('Rate limited 1'));
  assert.ok(!textOf(root).includes('Ghost issue'));
  assert.ok(textOf(root).includes('Key rejected'));
  assert.equal(
    all(root)
      .find((node) => node.attributes['data-account-row'] === 'groq-main')
      ?.children.flatMap((child) => (typeof child === 'string' ? [] : all(child as FakeNode)))
      .some((node) => node.textContent === 'Key rejected'),
    true,
  );
  assert.equal(
    all(root)
      .find((node) => node.attributes['data-account-row'] === 'custom-vllm')
      ?.children.flatMap((child) => (typeof child === 'string' ? [] : all(child as FakeNode)))
      .some((node) => node.textContent === 'Key rejected' || node.textContent === 'Rate limited'),
    false,
  );

  issuePill('discovery_unauthorized')?.fire('click');
  await flush();
  assert.deepEqual(
    accountRows().map((node) => node.attributes['data-account-row']),
    ['groq-main'],
  );
  const search = () => all(root).find((node) => node.attributes['data-field'] === 'pa-list-search');
  search()!.value = 'Google';
  search()!.fire('input');
  assert.equal(accountRows().length, 0);
  search()!.value = '';
  search()!.fire('input');
  assert.deepEqual(
    accountRows().map((node) => node.attributes['data-account-row']),
    ['groq-main'],
  );
  all(root)
    .find((node) => node.attributes['data-provider-tab'] === 'disabled')
    ?.fire('click');
  await flush();
  assert.equal(accountRows().length, 0);
  issuePill('all')?.fire('click');
  await flush();
  assert.deepEqual(
    accountRows().map((node) => node.attributes['data-account-row']),
    ['off-main'],
  );
  all(root)
    .find((node) => node.attributes['data-provider-tab'] === 'all')
    ?.fire('click');
  await flush();
  issuePill('discovery_rate_limited')?.fire('click');
  await flush();
  assert.deepEqual(
    accountRows().map((node) => node.attributes['data-account-row']),
    ['google-main'],
  );
  search()!.value = 'groq';
  search()!.fire('input');
  assert.equal(accountRows().length, 0);
  issuePill('all')?.fire('click');
  await flush();
  search()!.value = '';
  search()!.fire('input');
  assert.equal(accountRows().length, 4);

  // Provider account mutation clears the Models snapshot and selected issue filter.
  all(root)
    .find((node) => node.attributes['data-action'] === 'pa-toggle:google-main')
    ?.fire('click');
  await flush();
  assert.ok(textOf(root).includes('Open Models to check account issues'));
  assert.ok(!textOf(root).includes('Last checked in Models'));
  assert.ok(!textOf(root).includes('Key rejected 1'));

  triggerModelsIssues(issues);
  await flush();
  assert.ok(textOf(root).includes('Key rejected 1'));
  issuePill('discovery_unauthorized')?.fire('click');
  await flush();
  assert.equal(accountRows().length, 1);
  i18n.setLocale('ko');
  await flush();
  assert.ok(textOf(root).includes('계정 문제를 확인하려면 모델을 여세요'));
  assert.ok(!textOf(root).includes('모델에서 마지막으로 확인한 결과'));
  assert.equal(accountRows().length, 4);
  i18n.setLocale('en');
  await flush();

  // A new session or a permission change starts cold and never claims healthy accounts.
  dashboard.open({
    ...session,
    capabilities: { ...session.capabilities, selfServiceModels: false },
  });
  nav('providers');
  await flush();
  assert.ok(!textOf(root).includes('Open Models to check account issues'));
  assert.ok(!textOf(root).includes('Last checked in Models'));
  assert.ok(!/healthy|all good|no issues/iu.test(textOf(root)));
  dashboard.close();
  dashboard.open(session);
  nav('providers');
  await flush();
  assert.ok(textOf(root).includes('Open Models to check account issues'));
  dashboard.close();
});

test('shadcn ProvidersView SSR renders list view cleanly in en and ko with zero inline style attributes', async () => {
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { ProvidersView } from './src/management/shadcn/views/ProvidersView.tsx';

        export function renderView(locale: 'en' | 'ko') {
          const noop = async () => new Response('{}', { status: 200 });
          return renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale, initialTheme: 'dark' },
              React.createElement(ProvidersView, {
                request: noop,
                providerAccountsEnabled: true,
                onUnauthenticated: () => {},
                initialAccounts: [
                  {
                    accountId: 'acct-google-01',
                    providerKind: 'google',
                    label: 'Gemini Free',
                    origin: 'https://generativelanguage.googleapis.com',
                    enabled: true,
                    authMechanism: 'api_key',
                    billingTier: 'free',
                    quotaUnit: 'RPD',
                    quotaLimit: 1500,
                    quotaResetPolicy: 'midnight_pt',
                    cooldownUntilMs: null,
                    credentialConfigured: true,
                    credentialKeyVersion: 'wk-1',
                    credentialUpdatedAtMs: 1700000000000,
                    updatedAtMs: 1700000000000,
                  },
                  {
                    accountId: 'custom-vllm-01',
                    providerKind: 'custom',
                    label: 'Private vLLM',
                    origin: 'https://vllm.example.com',
                    enabled: false,
                    authMechanism: 'keyless_or_api_key',
                    billingTier: 'payg',
                    quotaUnit: null,
                    quotaLimit: null,
                    quotaResetPolicy: null,
                    cooldownUntilMs: null,
                    credentialConfigured: false,
                    credentialKeyVersion: null,
                    credentialUpdatedAtMs: null,
                    updatedAtMs: 1700000000000,
                  },
                ],
              }),
            ),
          );
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });

  const code = ssrBuild.outputFiles[0]?.text ?? '';
  const modObj: { exports: { renderView?: (locale: 'en' | 'ko') => string } } = { exports: {} };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    modObj.exports,
    modObj,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  const renderView = modObj.exports.renderView;
  assert.ok(renderView);

  const enHtml = renderView('en');
  assert.doesNotMatch(enHtml, /\bstyle=/iu);
  assert.match(enHtml, /\+ Add Provider/u);
  assert.doesNotMatch(enHtml, /\+ Custom Provider|Custom \(1\)/u);
  assert.match(enHtml, /All \(2\)/u);
  assert.match(enHtml, /Enabled \(1\)/u);
  assert.match(enHtml, /Disabled \(1\)/u);
  assert.match(enHtml, /Unavailable/u);
  assert.match(enHtml, /1,500 RPD/u);
  assert.match(enHtml, /Encrypted · wk-1/u);
  assert.match(enHtml, /Settings/u);
  assert.match(enHtml, /Delete/u);

  const koHtml = renderView('ko');
  assert.doesNotMatch(koHtml, /\bstyle=/iu);
  assert.match(koHtml, /\+ 공급자 추가/u);
  assert.doesNotMatch(koHtml, /\+ 커스텀 공급자|커스텀 \(1\)/u);
  assert.match(koHtml, /전체 \(2\)/u);
  assert.match(koHtml, /활성 \(1\)/u);
  assert.match(koHtml, /비활성 \(1\)/u);
  assert.match(koHtml, /사용 불가/u);
  assert.match(koHtml, /암호화됨 · wk-1/u);
  assert.match(koHtml, /설정/u);
  assert.match(koHtml, /삭제/u);
});

test('shadcn ProvidersView SSR renders joined account issues, cold-start hint gating, and no healthy claims', async () => {
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider } from './src/management/shadcn/lib/preferences.tsx';
        import { ProvidersView } from './src/management/shadcn/views/ProvidersView.tsx';

        const accounts = [
          {
            accountId: 'groq-main',
            providerKind: 'groq',
            label: 'Groq Main',
            origin: 'https://api.groq.com',
            enabled: true,
            authMechanism: 'api_key',
            billingTier: 'free',
            quotaUnit: 'RPD',
            quotaLimit: 1000,
            quotaResetPolicy: 'rolling_24h',
            cooldownUntilMs: null,
            credentialConfigured: true,
            credentialKeyVersion: 'wk-1',
            credentialUpdatedAtMs: 1700000000000,
            updatedAtMs: 1700000000000,
          },
          {
            accountId: 'google-main',
            providerKind: 'google',
            label: 'Google Main',
            origin: 'https://generativelanguage.googleapis.com',
            enabled: true,
            authMechanism: 'api_key',
            billingTier: 'free',
            quotaUnit: 'RPD',
            quotaLimit: 1500,
            quotaResetPolicy: 'midnight_pt',
            cooldownUntilMs: null,
            credentialConfigured: true,
            credentialKeyVersion: 'wk-1',
            credentialUpdatedAtMs: 1700000000000,
            updatedAtMs: 1700000000000,
          },
        ];

        export function renderIssues(
          locale: 'en' | 'ko',
          accountIssues: readonly { accountId: string; code: string; title: string }[] | undefined,
          canOpenModels: boolean,
        ) {
          const noop = async () => new Response('{}', { status: 200 });
          return renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: locale, initialTheme: 'dark' },
              React.createElement(ProvidersView, {
                request: noop,
                providerAccountsEnabled: true,
                onUnauthenticated: () => {},
                initialAccounts: accounts,
                ...(accountIssues === undefined ? {} : { accountIssues }),
                canOpenModels,
              }),
            ),
          );
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const code = ssrBuild.outputFiles[0]?.text ?? '';
  const modObj: {
    exports: {
      renderIssues?: (
        locale: 'en' | 'ko',
        issues: readonly { accountId: string; code: string; title: string }[] | undefined,
        canOpenModels: boolean,
      ) => string;
    };
  } = { exports: {} };
  new Function('exports', 'module', 'require', 'process', 'Buffer', code)(
    modObj.exports,
    modObj,
    createRequire(import.meta.url),
    process,
    Buffer,
  );
  const renderIssues = modObj.exports.renderIssues;
  assert.ok(renderIssues);
  const issues = [
    { accountId: 'groq-main', code: 'discovery_unauthorized', title: 'Key rejected' },
    { accountId: 'google-main', code: 'discovery_rate_limited', title: 'Rate limited' },
    { accountId: 'ghost', code: 'discovery_timeout', title: 'Ghost issue' },
  ];
  const withIssues = renderIssues('en', issues, true);
  assert.doesNotMatch(withIssues, /\bstyle=/iu);
  assert.match(withIssues, /Last checked in Models/u);
  assert.match(withIssues, /All issues/u);
  assert.match(withIssues, /Key rejected 1/u);
  assert.match(withIssues, /Rate limited 1/u);
  assert.ok(withIssues.includes('Key rejected</span>') || withIssues.includes('Key rejected'));
  assert.equal(withIssues.includes('Ghost issue'), false);
  assert.ok((withIssues.match(/Key rejected/gu) ?? []).length >= 2);
  assert.equal(withIssues.includes('Open Models to check account issues'), false);

  const emptySnapshot = renderIssues('en', [], true);
  assert.match(emptySnapshot, /Last checked in Models/u);
  assert.match(emptySnapshot, /All issues/u);
  assert.doesNotMatch(emptySnapshot, /Open Models to check account issues|healthy|all good/iu);

  const coldHint = renderIssues('en', undefined, true);
  assert.match(coldHint, /Open Models to check account issues/u);
  assert.doesNotMatch(coldHint, /Last checked in Models/u);

  const coldNoModels = renderIssues('en', undefined, false);
  assert.doesNotMatch(coldNoModels, /Open Models to check account issues|Last checked in Models/u);
  assert.doesNotMatch(coldNoModels, /healthy|all good|no issues/iu);

  const koHtml = renderIssues(
    'ko',
    [
      { accountId: 'groq-main', code: 'discovery_unauthorized', title: '키 거부됨' },
      { accountId: 'google-main', code: 'discovery_rate_limited', title: '요청 한도 초과' },
    ],
    true,
  );
  assert.match(koHtml, /모델에서 마지막으로 확인한 결과/u);
  assert.match(koHtml, /모든 문제/u);
  assert.match(koHtml, /키 거부됨 1/u);
  assert.match(koHtml, /요청 한도 초과 1/u);
});
