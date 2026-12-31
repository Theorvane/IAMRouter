import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import { createI18n } from '../src/management/i18n/index.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function content(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}
function byText(root: FakeNode, tag: string, label: string): FakeNode {
  const found = all(root).find((node) => node.tag === tag && node.textContent === label);
  assert.ok(found, `missing <${tag}> "${label}"`);
  return found;
}
function nav(root: FakeNode, view: string): FakeNode {
  const found = all(root).find((node) => node.attributes['data-view'] === view);
  assert.ok(found, `missing nav ${view}`);
  return found;
}
const flush = async () => {
  for (let index = 0; index < 8; index++) await new Promise((resolve) => setImmediate(resolve));
};

type Reply = { status: number; body?: unknown; rawJson?: string; text?: string };

function harness(
  routes: Record<string, Reply | ((body: unknown) => Reply | Promise<Reply>)>,
  capabilities: Partial<DashboardSession['capabilities']> = {},
  i18n?: DashboardEnv['i18n'],
) {
  const root = new FakeNode('div');
  const calls: { path: string; method: string; body: unknown }[] = [];
  const events: string[] = [];
  const downloads: { filename: string; text: string }[] = [];
  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (namespace, tag) => new FakeNode(tag, namespace),
    },
    root,
    async request(path, init) {
      calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
      const key = Object.keys(routes).find(
        (route) => path === route || path.startsWith(`${route}?`),
      );
      const route = key === undefined ? { status: 404 } : routes[key];
      const reply =
        typeof route === 'function' ? await route(init?.body) : (route ?? { status: 404 });
      return {
        status: reply.status,
        ok: reply.status >= 200 && reply.status < 300,
        json: async () => (reply.rawJson === undefined ? reply.body : JSON.parse(reply.rawJson)),
        text: async () => reply.text ?? '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 12),
    unauthorized: () => events.push('unauthorized'),
    signOut: () => events.push('signout'),
    download: (filename, text) => downloads.push({ filename, text }),
    copy: async () => {},
    ...(i18n ? { i18n } : {}),
  };
  const mount = new Function(
    `return (${mountManagementDashboard.toString()});`,
  )() as typeof mountManagementDashboard;
  const dashboard = mount(env);
  const session: DashboardSession = {
    principalId: 'human:ops',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      ...capabilities,
    },
  };
  return { root, calls, events, downloads, dashboard, session };
}

const usageRow = (provider: string, tokens: number | undefined, amount: string) => ({
  requestId: `req-${provider}-${tokens}`,
  occurredAt: Date.UTC(2026, 11, 1),
  modelAlias: 'chat',
  actualInferenceProviderId: provider,
  outcome: 'succeeded',
  usage: tokens === undefined ? { status: 'missing' } : { status: 'reported', totalTokens: tokens },
  estimatedCost: { amountDecimal: amount, currency: 'USD' },
  possiblyBilled: false,
  possibleDuplicate: false,
});

const baseRoutes = {
  '/management/v1/models': {
    status: 200,
    body: { object: 'list', data: [{ id: 'chat', name: 'Chat', context_length: 128000 }] },
  },
  '/management/v1/usage': {
    status: 200,
    body: {
      object: 'list',
      data: [
        usageRow('openai', 300, '0.10'),
        usageRow('anthropic', 100, '0.05'),
        usageRow('openai', undefined, '0.01'),
      ],
      has_more: false,
      next_cursor: null,
    },
  },
  '/management/v1/routing-configurations/read': {
    status: 200,
    body: { publication: { revision: 2, generation: 3 } },
  },
};

test('dashboard renders six sections, the principal, and honest capability boundaries', async () => {
  const h = harness(baseRoutes);
  h.dashboard.open(h.session);
  await flush();
  for (const view of ['overview', 'models', 'routing', 'tokens', 'history', 'account'])
    nav(h.root, view);
  const principal = all(h.root).find((node) => node.attributes.id === 'principal-name');
  assert.equal(principal?.textContent, 'human:ops');
  assert.ok(all(h.root).some((node) => node.attributes.id === 'signout-btn'));
  const visible = content(h.root);
  // #1194: Overview shows the KPI strip, one usage hero and the pulse cards; publication
  // is never presented as runtime activation.
  assert.match(visible, /24h requests/);
  assert.match(visible, /Token usage & free quota/);
  assert.match(visible, /Quota summary is not available for this session\./);
  assert.match(visible, /Published rev 2 · Publication ≠ activation/);
  assert.doesNotMatch(visible, /Loading…/);
});

test('overview provider bar uses SVG geometry with classes and excludes missing usage', async () => {
  const h = harness(baseRoutes);
  h.dashboard.open(h.session);
  await flush();
  const bar = all(h.root).find((node) => node.attributes.class === 'ov2-bar');
  assert.ok(bar);
  const rects = all(bar).filter((node) => node.tag === 'rect');
  assert.equal(rects.length, 2);
  for (const rect of rects) {
    assert.equal(rect.namespace, 'http://www.w3.org/2000/svg');
    assert.match(rect.attributes.class ?? '', /^ov2-seg ov2-seg-\d$/);
    assert.equal(rect.attributes.style, undefined);
  }
  assert.deepEqual(
    rects.map((rect) => rect.attributes.class),
    ['ov2-seg ov2-seg-1', 'ov2-seg ov2-seg-2'],
  );
  assert.equal(Number(rects[0]?.attributes.width) + Number(rects[1]?.attributes.width), 1000);
  const visible = content(h.root);
  assert.match(visible, /400 tokens/);
  assert.match(visible, /1 records without reported usage are excluded/);
});

test('a denied card stays isolated and a 401 hands control back to the login shell', async () => {
  const h = harness({ ...baseRoutes, '/management/v1/models': { status: 403 } });
  h.dashboard.open(h.session);
  await flush();
  const visible = content(h.root);
  assert.match(visible, /400 tokens/);
  nav(h.root, 'models').fire('click');
  await flush();
  assert.match(content(h.root), /Denied/);
  assert.deepEqual(h.events, []);

  const expired = harness({ ...baseRoutes, '/management/v1/usage': { status: 401 } });
  expired.dashboard.open(expired.session);
  await flush();
  assert.deepEqual(expired.events, ['unauthorized']);
});

test('missing backends render not-available states and never call their routes', async () => {
  const h = harness(baseRoutes, { usage: false, audit: false, routingConfiguration: false });
  h.dashboard.open(h.session);
  await flush();
  assert.deepEqual(
    h.calls.map((call) => call.path),
    ['/management/v1/models'],
  );
  nav(h.root, 'tokens').fire('click');
  assert.match(content(h.root), /Token issue and revoke need IAMROUTER_MANAGEMENT_TOKEN_WRITES=1/);
  assert.equal(
    all(h.root).some((node) => node.textContent === 'Review issuance'),
    false,
  );
  nav(h.root, 'routing').fire('click');
  assert.match(content(h.root), /Not available/);
  nav(h.root, 'history').fire('click');
  await flush();
  assert.match(content(h.root), /usage history is not configured on this runtime/);
});

test('a token is issued after confirmation and cleared when the view changes', async () => {
  const h = harness(
    {
      ...baseRoutes,
      '/management/v1/proxy-tokens': () => ({
        status: 201,
        body: { credentialId: 'cred-1', token: 'ogp_secret_value' },
      }),
    },
    { tokenWrites: true },
  );
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'tokens').fire('click');
  const principalInput = all(h.root).find(
    (node) =>
      node.tag === 'input' && node.attributes.placeholder === 'principal ID, e.g. service:ci',
  );
  assert.ok(principalInput);
  principalInput.value = 'service:ci';
  const form = all(h.root).find(
    (node) => node.tag === 'form' && content(node).includes('Review issuance'),
  );
  assert.ok(form);
  form.fire('submit');
  assert.equal(
    h.calls.some((call) => call.path === '/management/v1/proxy-tokens'),
    false,
  );
  byText(h.root, 'button', 'Confirm issuance').fire('click');
  await flush();
  const issue = h.calls.find((call) => call.path === '/management/v1/proxy-tokens');
  assert.deepEqual(issue?.body, {
    principalId: 'service:ci',
    expiresAt: Date.UTC(2026, 11, 12) + 7 * 86_400_000,
  });
  assert.match(content(h.root), /ogp_secret_value/);
  nav(h.root, 'overview').fire('click');
  nav(h.root, 'tokens').fire('click');
  assert.doesNotMatch(content(h.root), /ogp_secret_value/);
});

for (const locale of ['en', 'ko'] as const) {
  test(`dashboard localized ${locale} presets, Never warning, immutable review and Never inventory display`, async () => {
    const controller = createI18n({ initialLocale: locale });
    const i18n = {
      getLocale: () => controller.getLocale(),
      setLocale: (next: 'en' | 'ko') => controller.setLocale(next),
      t: (key: string, fallback: string, vars?: Record<string, string | number>) =>
        controller.translateDynamic(key, fallback, vars),
      translateErrorCode: (code: string | undefined) => controller.translateErrorCode(code),
      subscribe: (fn: (next: 'en' | 'ko') => void) => controller.subscribe(fn),
    };
    let listCalls = 0;
    const h = harness(
      {
        ...baseRoutes,
        '/management/v1/proxy-tokens/list': () => {
          listCalls++;
          return {
            status: 200,
            body: {
              object: 'list',
              scope: 'all',
              data:
                listCalls === 1
                  ? [
                      {
                        credentialId: 'finite-cred',
                        principalId: 'service:ci',
                        createdAt: 1,
                        expiresAt: 2000,
                        revokedAt: null,
                        status: 'expired',
                      },
                    ]
                  : [
                      {
                        credentialId: 'never-cred',
                        principalId: 'service:ci',
                        createdAt: 1,
                        expiresAt: null,
                        revokedAt: null,
                        status: 'active',
                      },
                      {
                        credentialId: 'revoked-cred',
                        principalId: 'service:ci',
                        createdAt: 1,
                        expiresAt: null,
                        revokedAt: 2,
                        status: 'revoked',
                      },
                    ],
            },
          };
        },
        '/management/v1/proxy-tokens': () => ({
          status: 201,
          body: { credentialId: 'never-cred', token: 'ogp_never_secret' },
        }),
        '/management/v1/proxy-tokens/revoke': () => ({
          status: 200,
          body: { revoked: true },
        }),
      },
      { tokenWrites: true, overview: true },
      i18n,
    );
    h.dashboard.open(h.session);
    await flush();
    nav(h.root, 'tokens').fire('click');
    await flush();
    const select = all(h.root).find((node) => node.tag === 'select');
    assert.ok(select);
    assert.equal(select.value, '7d', 'Never must not be selected by default');
    const options = all(h.root).filter((node) => node.tag === 'option');
    assert.ok(
      options.some(
        (node) =>
          node.attributes.value === 'never' &&
          node.textContent === controller.translateDynamic('tokens.ttlNever', 'Never expires'),
      ),
    );
    const reviewLabel = controller.translateDynamic('tokens.reviewIssuance', 'Review issuance');
    const confirmLabel = controller.translateDynamic('tokens.confirmIssuance', 'Confirm issuance');
    const principal = all(h.root).find(
      (node) => node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
    );
    assert.ok(principal);
    principal.value = 'service:ci';
    select.value = 'never';
    all(h.root)
      .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
      ?.fire('submit');
    assert.equal(listCalls, 1);
    assert.equal(
      all(h.root).some((node) => node.tag === 'form' && content(node).includes(reviewLabel)),
      false,
      'review snapshot hides editable issuance fields',
    );
    const warning = controller.translateDynamic(
      'tokens.neverWarning',
      'Valid until manually revoked.',
    );
    assert.ok(content(h.root).includes('service:ci'));
    assert.ok(content(h.root).includes(warning));
    assert.equal(
      h.calls.some((call) => call.path === '/management/v1/proxy-tokens'),
      false,
    );
    byText(h.root, 'button', confirmLabel).fire('click');
    await flush();
    const issue = h.calls.find((call) => call.path === '/management/v1/proxy-tokens');
    assert.deepEqual(issue?.body, { principalId: 'service:ci', expiresAt: 'never' });
    assert.equal(listCalls, 2, 'inventory refreshes after issuance');
    const neverLabel = controller.translateDynamic('tokens.neverShort', 'Never');
    assert.ok(content(h.root).includes(neverLabel));
    assert.doesNotMatch(content(h.root), /Unknown|unknown/);
    assert.match(content(h.root), /never-cred/);
    assert.match(content(h.root), /revoked/);
    // Both mutations refresh inventory: revoke now triggers another list read.
    const revokeInput = all(h.root).find(
      (node) =>
        node.tag === 'input' &&
        node.attributes.placeholder ===
          controller.translateDynamic('tokens.credentialIdPlaceholder', 'credential ID'),
    );
    assert.ok(revokeInput);
    revokeInput.value = 'never-cred';
    const reviewRevokeLabel = controller.translateDynamic(
      'tokens.reviewRevocation',
      'Review revocation',
    );
    all(h.root)
      .find((node) => node.tag === 'form' && content(node).includes(reviewRevokeLabel))
      ?.fire('submit');
    byText(
      h.root,
      'button',
      controller.translateDynamic('tokens.confirmRevocation', 'Confirm revocation'),
    ).fire('click');
    await flush();
    assert.equal(listCalls, 3, 'inventory refreshes after revocation');
    assert.match(content(h.root), /revoked/);
  });
}

for (const locale of ['en', 'ko'] as const) {
  test(`dashboard ${locale} custom UTC/Unix-ms review, invalid/out-of-cap and preset switch`, async () => {
    const controller = createI18n({ initialLocale: locale });
    const i18n = {
      getLocale: () => controller.getLocale(),
      setLocale: (next: 'en' | 'ko') => controller.setLocale(next),
      t: (key: string, fallback: string, vars?: Record<string, string | number>) =>
        controller.translateDynamic(key, fallback, vars),
      translateErrorCode: (code: string | undefined) => controller.translateErrorCode(code),
      subscribe: (fn: (next: 'en' | 'ko') => void) => controller.subscribe(fn),
    };
    const reviewLabel = controller.translateDynamic('tokens.reviewIssuance', 'Review issuance');
    const confirmLabel = controller.translateDynamic('tokens.confirmIssuance', 'Confirm issuance');
    const lifetimeLabel = controller.translateDynamic('tokens.lifetimeLabel', 'Lifetime');
    const customLabel = controller.translateDynamic('tokens.expiryMsLabel', 'Custom expiry');
    const setup = (mode: 'exact' | 'invalid' | 'out-of-cap' | 'switch') => {
      const issueCalls: unknown[] = [];
      const h = harness(
        {
          ...baseRoutes,
          '/management/v1/proxy-tokens/list': () => ({
            status: 200,
            body: { object: 'list', scope: 'all', data: [] },
          }),
          '/management/v1/proxy-tokens': (body) => {
            issueCalls.push(body);
            if (mode === 'out-of-cap') return { status: 400 };
            return {
              status: 201,
              body: { credentialId: 'custom-cred', token: 'ogp_custom_secret' },
            };
          },
        },
        { tokenWrites: true, overview: true },
        i18n,
      );
      h.dashboard.open(h.session);
      return { h, issueCalls };
    };
    const fieldInput = (root: FakeNode, placeholder: string) =>
      all(root).find((node) => node.tag === 'input' && node.attributes.placeholder === placeholder);

    // Exact ISO and exact Unix-ms review both preserve reviewed milliseconds.
    for (const [input, expected] of [
      ['8640000000000000', 8640000000000000],
      ['2027-01-02T03:04:05.678Z', Date.UTC(2027, 0, 2, 3, 4, 5, 678)],
      [String(Date.UTC(2028, 4, 6, 7, 8, 9, 10)), Date.UTC(2028, 4, 6, 7, 8, 9, 10)],
    ] as const) {
      const { h, issueCalls } = setup('exact');
      await flush();
      nav(h.root, 'tokens').fire('click');
      await flush();
      const select = all(h.root).find((node) => node.tag === 'select');
      assert.ok(select);
      assert.equal(select.value, '7d');
      const custom = fieldInput(h.root, customLabel);
      assert.ok(custom);
      assert.equal(custom.disabled, true, 'custom field stays disabled unless Custom is selected');
      select.value = 'custom';
      select.fire('change');
      assert.equal(custom.disabled, false);
      const principal = all(h.root).find(
        (node) =>
          node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
      );
      assert.ok(principal);
      principal.value = 'service:ci';
      custom.value = input;
      all(h.root)
        .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
        ?.fire('submit');
      assert.equal(issueCalls.length, 0);
      assert.ok(content(h.root).includes(`(${expected} ms)`));
      byText(h.root, 'button', confirmLabel).fire('click');
      await flush();
      assert.deepEqual(issueCalls, [{ principalId: 'service:ci', expiresAt: expected }]);
      h.dashboard.close();
    }

    // Invalid dates never reach review or dispatch.
    for (const input of ['2027-02-30T00:00:00Z', '8640000000000001', '9007199254740991']) {
      const { h, issueCalls } = setup('invalid');
      await flush();
      nav(h.root, 'tokens').fire('click');
      await flush();
      const select = all(h.root).find((node) => node.tag === 'select');
      assert.ok(select);
      select.value = 'custom';
      select.fire('change');
      const custom = fieldInput(h.root, customLabel);
      assert.ok(custom);
      custom.value = input;
      const principal = all(h.root).find(
        (node) =>
          node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
      );
      assert.ok(principal);
      principal.value = 'service:ci';
      all(h.root)
        .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
        ?.fire('submit');
      assert.equal(issueCalls.length, 0);
      assert.equal(
        all(h.root).some((node) => node.tag === 'button' && node.textContent === confirmLabel),
        false,
      );
      h.dashboard.close();
    }

    // Out-of-cap exact UTC reaches the server once and surfaces rejection without reveal.
    {
      const { h, issueCalls } = setup('out-of-cap');
      await flush();
      nav(h.root, 'tokens').fire('click');
      await flush();
      const select = all(h.root).find((node) => node.tag === 'select');
      assert.ok(select);
      select.value = 'custom';
      select.fire('change');
      const custom = fieldInput(h.root, customLabel);
      assert.ok(custom);
      custom.value = '2030-01-01T00:00:00Z';
      const principal = all(h.root).find(
        (node) =>
          node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
      );
      assert.ok(principal);
      principal.value = 'service:ci';
      all(h.root)
        .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
        ?.fire('submit');
      byText(h.root, 'button', confirmLabel).fire('click');
      await flush();
      assert.deepEqual(issueCalls, [
        { principalId: 'service:ci', expiresAt: Date.UTC(2030, 0, 1) },
      ]);
      assert.doesNotMatch(content(h.root), /ogp_custom_secret|custom-cred/);
      h.dashboard.close();
    }

    // Switching back to a preset clears and disables custom input and uses the preset instant.
    {
      const { h, issueCalls } = setup('switch');
      await flush();
      nav(h.root, 'tokens').fire('click');
      await flush();
      const select = all(h.root).find((node) => node.tag === 'select');
      assert.ok(select);
      select.value = 'custom';
      select.fire('change');
      const custom = fieldInput(h.root, customLabel);
      assert.ok(custom);
      custom.value = '2027-01-02T03:04:05.678Z';
      select.value = '1d';
      select.fire('change');
      assert.equal(custom.disabled, true);
      assert.equal(custom.value, '');
      const principal = all(h.root).find(
        (node) =>
          node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
      );
      assert.ok(principal);
      principal.value = 'service:ci';
      all(h.root)
        .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
        ?.fire('submit');
      byText(h.root, 'button', confirmLabel).fire('click');
      await flush();
      assert.deepEqual(issueCalls, [
        { principalId: 'service:ci', expiresAt: Date.UTC(2026, 11, 12) + 86_400_000 },
      ]);
      h.dashboard.close();
    }
  });
}

for (const locale of ['en', 'ko'] as const) {
  test(`dashboard ${locale} rejects malformed issuance successes as uncertain without reveal`, async () => {
    const controller = createI18n({ initialLocale: locale });
    const i18n = {
      getLocale: () => controller.getLocale(),
      setLocale: (next: 'en' | 'ko') => controller.setLocale(next),
      t: (key: string, fallback: string, vars?: Record<string, string | number>) =>
        controller.translateDynamic(key, fallback, vars),
      translateErrorCode: (code: string | undefined) => controller.translateErrorCode(code),
      subscribe: (fn: (next: 'en' | 'ko') => void) => controller.subscribe(fn),
    };
    const reviewLabel = controller.translateDynamic('tokens.reviewIssuance', 'Review issuance');
    const confirmLabel = controller.translateDynamic('tokens.confirmIssuance', 'Confirm issuance');
    const uncertain = controller.translateDynamic(
      'tokens.unexpectedTokenResponse',
      'Issuance outcome unknown.',
    );
    for (const reply of [
      {
        status: 200,
        body: { credentialId: 'cred-200', token: 'ogp_200_secret', extra: 'private' },
      },
      {
        status: 201,
        body: { credentialId: 'cred-extra', token: 'ogp_extra_secret', extra: 'private' },
      },
      { status: 201, body: { credentialId: 'cred-missing-token' } },
      { status: 201, rawJson: '' },
      { status: 204, rawJson: '' },
      { status: 201, rawJson: '{"token":"ogp_partial",' },
      { status: 201, rawJson: 'unavailable' },
      ...['x'.repeat(257), 'x\0', '\ud800'].map((credentialId) => ({
        status: 201,
        body: { credentialId, token: 'ogp_invalid' },
      })),
      ...['x'.repeat(16385), 'x\0', '\udfff'].map((token) => ({
        status: 201,
        body: { credentialId: 'cred-invalid', token },
      })),
    ]) {
      const previous = 'rawJson' in reply && reply.rawJson === '';
      const h = harness(
        {
          ...baseRoutes,
          '/management/v1/proxy-tokens/list': () => ({
            status: 200,
            body: { object: 'list', scope: 'all', data: [] },
          }),
          '/management/v1/proxy-tokens': (body) =>
            (body as { principalId: string }).principalId === 'service:previous'
              ? { status: 201, body: { credentialId: 'old-id', token: 'ogp_previous' } }
              : reply,
        },
        { tokenWrites: true, overview: true },
        i18n,
      );
      h.dashboard.open(h.session);
      await flush();
      nav(h.root, 'tokens').fire('click');
      await flush();
      async function issue(target: string) {
        const principal = all(h.root).find(
          (node) =>
            node.tag === 'input' && (node.attributes.placeholder ?? '').includes('service:ci'),
        );
        assert.ok(principal);
        principal.value = target;
        all(h.root)
          .find((node) => node.tag === 'form' && content(node).includes(reviewLabel))
          ?.fire('submit');
        byText(h.root, 'button', confirmLabel).fire('click');
        await flush();
      }
      const copy = controller.translateDynamic('tokens.copyToken', 'Copy token');
      if (previous) {
        await issue('service:previous');
        assert.match(content(h.root), /ogp_previous/);
        byText(h.root, 'button', copy);
      }
      await issue('service:ci');
      assert.doesNotMatch(content(h.root), /ogp_previous/);
      assert.equal(
        all(h.root).some((node) => node.tag === 'button' && node.textContent === copy),
        false,
      );
      assert.deepEqual(
        h.calls
          .filter((call) => call.path === '/management/v1/proxy-tokens')
          .map((call) => call.method),
        previous ? ['POST', 'POST'] : ['POST'],
        'malformed success never auto-retries',
      );
      assert.equal(
        all(h.root).some((node) => node.attributes.class === 'dash-secret-value'),
        false,
      );
      assert.doesNotMatch(
        content(h.root),
        /ogp_invalid|cred-invalid|ogp_partial|ogp_200_secret|ogp_extra_secret|cred-200|cred-extra/,
      );
      assert.ok(content(h.root).includes(uncertain));
      h.dashboard.close();
    }
  });
}

test('history exports the current page through the host download', async () => {
  const h = harness({
    ...baseRoutes,
    '/management/v1/usage': (body) =>
      body === undefined
        ? { status: 200, body: baseRoutes['/management/v1/usage'].body, text: 'a,b\n1,2\n' }
        : { status: 400 },
  });
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'history').fire('click');
  await flush();
  byText(h.root, 'button', 'Export current page CSV').fire('click');
  await flush();
  assert.deepEqual(h.downloads, [{ filename: 'usage-current-page.csv', text: 'a,b\n1,2\n' }]);
  assert.ok(h.calls.some((call) => call.path.includes('format=csv')));
  h.dashboard.close();
  assert.deepEqual(h.root.children, []);
});

test('the dashboard source serializes to plain JavaScript without unsafe DOM sinks', () => {
  const source = mountManagementDashboard.toString();
  assert.doesNotThrow(() => new Function(`return (${source});`));
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|\.style\b|eval\(/);
  // Exact supported origins are local eligibility comparisons, never browser transports.
  const allowed = new Set([
    'http://www.w3.org/2000/svg',
    'https://api.openai.com',
    'https://api.anthropic.com',
    'https://generativelanguage.googleapis.com',
    'https://openrouter.ai',
  ]);
  for (const match of source.matchAll(/https?:\/\/[^'"\s]+/gu))
    assert.ok(allowed.has(match[0]), match[0]);
  assert.doesNotMatch(source, /\bfetch\s*\(|XMLHttpRequest|WebSocket/);
});

const issuedReply = { status: 201, body: { credentialId: 'cred-late', token: 'ogp_late_secret' } };

/** Confirms an issuance whose response (or whose JSON body) stays pending until `release`. */
async function pendingIssuance(stage: 'response' | 'decode') {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const h = harness(
    {
      ...baseRoutes,
      '/management/v1/proxy-tokens': async () => {
        if (stage === 'decode') return { status: 201, body: gate.then(() => issuedReply.body) };
        await gate;
        return issuedReply;
      },
    },
    { tokenWrites: true },
  );
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'tokens').fire('click');
  const principal = all(h.root).find(
    (node) => node.attributes.placeholder === 'principal ID, e.g. service:ci',
  );
  assert.ok(principal);
  principal.value = 'service:ci';
  all(h.root)
    .find((node) => node.tag === 'form' && content(node).includes('Review issuance'))
    ?.fire('submit');
  byText(h.root, 'button', 'Confirm issuance').fire('click');
  await flush();
  assert.ok(h.calls.some((call) => call.path === '/management/v1/proxy-tokens'));
  return { ...h, release };
}

for (const stage of ['response', 'decode'] as const) {
  test(`navigation discards a one-time token still pending at ${stage}`, async () => {
    const h = await pendingIssuance(stage);
    nav(h.root, 'overview').fire('click');
    nav(h.root, 'tokens').fire('click');
    h.release();
    await flush();
    assert.doesNotMatch(content(h.root), /ogp_late_secret/);
    // The credential is live, so its non-secret ID stays visible for revocation.
    assert.match(content(h.root), /cred-late/);
  });

  test(`pagehide clearing discards a one-time token still pending at ${stage}`, async () => {
    const h = await pendingIssuance(stage);
    h.dashboard.clearSecrets();
    h.release();
    await flush();
    assert.doesNotMatch(content(h.root), /ogp_late_secret/);
    assert.match(content(h.root), /cred-late/);
  });

  test(`a new session never receives issuance state pending at ${stage}`, async () => {
    const h = await pendingIssuance(stage);
    h.dashboard.close();
    h.dashboard.open(h.session);
    nav(h.root, 'tokens').fire('click');
    h.release();
    await flush();
    assert.doesNotMatch(content(h.root), /ogp_late_secret|cred-late/);
  });
}

test('a late issuance result seen from another view leaves the credential ID for revocation', async () => {
  const h = await pendingIssuance('response');
  nav(h.root, 'overview').fire('click');
  h.release();
  await flush();
  nav(h.root, 'tokens').fire('click');
  assert.doesNotMatch(content(h.root), /ogp_late_secret/);
  assert.match(content(h.root), /cred-late/);
});

test('Models retains supported parameters while removing legacy modality filters, column, and detail fields', async () => {
  const model = {
    id: 'vision/chat',
    name: 'Vision Chat',
    context_length: 128000,
    architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] },
    supported_parameters: ['tools', 'temperature'],
    pricing: { prompt: '0.000001', completion: '0.000002' },
  };
  const h = harness({
    ...baseRoutes,
    '/management/v1/models': { status: 200, body: { object: 'list', data: [model] } },
    '/management/v1/models/vision%2Fchat': { status: 200, body: model },
  });
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'models').fire('click');
  await flush();
  const visible = content(h.root);
  assert.match(visible, /Supported parameter/);
  assert.doesNotMatch(
    visible,
    /Input modality|Output modality|Any input modality|Any output modality|Modalities/u,
  );
  assert.doesNotMatch(visible, /text\+image|text → text/u);
  const headers = all(h.root)
    .filter((node) => node.tag === 'th')
    .map((node) => node.textContent);
  assert.deepEqual(headers, [
    'Alias',
    'Name',
    'Route settings',
    'Context',
    'Base price in / out',
    'Health',
  ]);
  byText(h.root, 'button', 'vision/chat').fire('click');
  await flush();
  const detail = content(h.root);
  assert.match(detail, /Supported parameters/);
  assert.match(detail, /tools, temperature/);
  assert.doesNotMatch(detail, /Input modalities|Output modalities|text, image/u);
});

test('Providers shows Observed quota separate from configured limits using the authenticated read API', async () => {
  const h = harness(
    {
      ...baseRoutes,
      '/management/v1/providers/catalog': { status: 200, body: { data: [] } },
      '/management/v1/provider-accounts': {
        status: 200,
        body: {
          data: [
            {
              accountId: 'acct-one',
              providerKind: 'cerebras',
              label: 'Main',
              enabled: true,
              origin: 'https://api.cerebras.ai',
            },
          ],
        },
      },
      '/management/v1/provider-accounts/quota-observations': {
        status: 200,
        body: {
          available: true,
          observations: [
            {
              unit: 'requests',
              scope: 'model',
              upstreamModelId: 'gpt-4o-mini',
              remaining: 9,
              limitUnits: 10,
              resetAtMs: Date.UTC(2026, 11, 12, 0, 1),
              observedAtMs: Date.UTC(2026, 11, 12),
              expiresAtMs: Date.UTC(2026, 11, 12, 0, 0, 30),
            },
          ],
        },
      },
    },
    { providerAccounts: true },
  );
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'providers').fire('click');
  await flush();
  const section = all(h.root).find((node) => node.attributes['data-section'] === 'observed-quota');
  assert.ok(section, 'missing observed quota panel');
  const visible = content(section);
  assert.match(visible, /Observed quota/);
  assert.match(visible, /separate from configured limits/);
  assert.match(visible, /requests · model · gpt-4o-mini/u);
  assert.match(visible, /Remaining 9\/10/u);
  assert.ok(
    h.calls.some((call) =>
      call.path.startsWith(
        '/management/v1/provider-accounts/quota-observations?accountId=acct-one',
      ),
    ),
  );
});

for (const pending of [false, true]) {
  test(`Removing the last provider account clears ${pending ? 'pending' : 'loaded'} quota`, async () => {
    let removed = false;
    let resolveQuota: (reply: Reply) => void = () => {};
    const quota = new Promise<Reply>((resolve) => {
      resolveQuota = resolve;
    });
    const h = harness(
      {
        ...baseRoutes,
        '/management/v1/providers/catalog': { status: 200, body: { data: [] } },
        '/management/v1/provider-accounts': () => ({
          status: 200,
          body: {
            data: removed
              ? []
              : [{ accountId: 'acct-one', providerKind: 'cerebras', label: 'One', enabled: true }],
          },
        }),
        '/management/v1/provider-accounts/quota-observations': () => quota,
      },
      { providerAccounts: true },
    );
    h.dashboard.open(h.session);
    await flush();
    nav(h.root, 'providers').fire('click');
    await flush();
    const quotaCalls = () =>
      h.calls.filter(({ path }) => path.endsWith('quota-observations?accountId=acct-one')).length;
    assert.equal(quotaCalls(), 1);
    const reply = {
      status: 200,
      body: {
        available: true,
        observations: [{ upstreamModelId: 'old-model', remaining: 9, limitUnits: 10 }],
      },
    };
    if (!pending) {
      resolveQuota(reply);
      await flush();
      assert.match(content(h.root), /old-model.*Remaining 9\/10/u);
    }
    removed = true;
    byText(h.root, 'button', 'Refresh accounts').fire('click');
    await flush();
    if (pending) {
      resolveQuota(reply);
      await flush();
    }
    assert.doesNotMatch(content(h.root), /old-model|Remaining 9\/10/u);
    assert.match(content(h.root), /No fresh observations/u);
    assert.equal(
      all(h.root).find((node) => node.attributes['data-field'] === 'observed-quota-account')?.value,
      '',
    );
    // Restoring the same ID must fetch again, even if a late response arrived while empty.
    removed = false;
    byText(h.root, 'button', 'Refresh accounts').fire('click');
    await flush();
    assert.equal(quotaCalls(), 2);
  });
}

test('Providers observed quota discards a late response after account selection changes', async () => {
  let resolveA: ((reply: Reply) => void) | undefined;
  let quotaCalls = 0;
  const h = harness(
    {
      ...baseRoutes,
      '/management/v1/providers/catalog': { status: 200, body: { data: [] } },
      '/management/v1/provider-accounts': {
        status: 200,
        body: {
          data: [
            { accountId: 'acct-a', providerKind: 'cerebras', label: 'A', enabled: true },
            { accountId: 'acct-b', providerKind: 'cerebras', label: 'B', enabled: true },
          ],
        },
      },
      '/management/v1/provider-accounts/quota-observations': () => {
        quotaCalls++;
        if (quotaCalls === 1)
          return new Promise<Reply>((resolve) => {
            resolveA = resolve;
          });
        return {
          status: 200,
          body: {
            available: true,
            observations: [
              {
                unit: 'requests',
                scope: 'model',
                upstreamModelId: 'account-b-model',
                remaining: 8,
                limitUnits: 10,
                resetAtMs: Date.UTC(2026, 11, 12, 0, 1),
                observedAtMs: Date.UTC(2026, 11, 12),
                expiresAtMs: Date.UTC(2026, 11, 12, 0, 0, 30),
              },
            ],
          },
        };
      },
    },
    { providerAccounts: true },
  );
  h.dashboard.open(h.session);
  await flush();
  nav(h.root, 'providers').fire('click');
  await flush();
  assert.equal(quotaCalls, 1);
  const picker = all(h.root).find(
    (node) => node.attributes['data-field'] === 'observed-quota-account',
  );
  assert.ok(picker);
  picker.value = 'acct-b';
  picker.fire('change', {});
  await flush();
  assert.equal(quotaCalls, 2);
  const section = () =>
    all(h.root).find((node) => node.attributes['data-section'] === 'observed-quota');
  assert.match(content(section()!), /account-b-model/u);
  resolveA?.({
    status: 200,
    body: {
      available: true,
      observations: [
        {
          unit: 'requests',
          scope: 'model',
          upstreamModelId: 'account-a-model',
          remaining: 1,
          limitUnits: 10,
          resetAtMs: Date.UTC(2026, 11, 12, 0, 1),
          observedAtMs: Date.UTC(2026, 11, 12),
          expiresAtMs: Date.UTC(2026, 11, 12, 0, 0, 30),
        },
      ],
    },
  });
  await flush();
  assert.match(content(section()!), /account-b-model/u);
  assert.doesNotMatch(content(section()!), /account-a-model/u);
});
