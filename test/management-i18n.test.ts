import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { build as esbuild } from 'esbuild';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import {
  type DashboardEnv,
  type DashboardSession,
  mountManagementDashboard,
} from '../src/management/builtin-management-dashboard.ts';
import {
  createI18n,
  DICTIONARIES,
  en,
  interpolate,
  ko,
  LOCALE_STORAGE_KEY,
  type Locale,
  normalizeLocale,
  resolveLocale,
  type TranslationKey,
  translate,
  translateDynamicKey,
  translateErrorCode,
} from '../src/management/i18n/index.ts';
import type { createPlaygroundSession } from '../src/management/playground-panel.ts';
import {
  createThemeController,
  normalizeTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
} from '../src/management/theme/index.ts';
import { all, FakeNode } from './helpers/management-dashboard-dom.ts';

function extractPlaceholders(value: string): string[] {
  return [...new Set([...value.matchAll(/\{\{(\w+)\}\}/gu)].map((m) => m[1] ?? ''))].sort();
}

function content(root: FakeNode): string {
  return all(root)
    .flatMap((node) => [
      node.textContent ?? '',
      ...node.children.filter((c): c is string => typeof c === 'string'),
    ])
    .join(' ');
}

function createFakeStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function createFakeDocEl() {
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  return {
    lang: 'en',
    attrs,
    classes,
    setAttribute(name: string, value: string) {
      attrs[name] = value;
    },
    classList: {
      add(token: string) {
        classes.add(token);
      },
      remove(token: string) {
        classes.delete(token);
      },
      toggle(token: string, force?: boolean) {
        if (force === undefined) {
          if (classes.has(token)) classes.delete(token);
          else classes.add(token);
        } else if (force) {
          classes.add(token);
        } else {
          classes.delete(token);
        }
      },
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve));
};

test('i18n dictionaries maintain 100% key parity, non-empty values, placeholder parity, and CSP-safe text', () => {
  const enKeys = Object.keys(en).sort();
  const koKeys = Object.keys(ko).sort();
  assert.deepEqual(koKeys, enKeys, 'ko dictionary keys must match en dictionary keys exactly');
  assert.ok(enKeys.length > 300, 'dictionary should cover the full management UI surface');

  const forbidden =
    /innerHTML|outerHTML|insertAdjacentHTML|sessionStorage|issuer|keycloak|eval\(|document\.write/iu;

  for (const key of enKeys as (keyof typeof en)[]) {
    const enVal = en[key];
    const koVal = ko[key];
    assert.equal(typeof enVal, 'string', `en[${key}] must be string`);
    assert.equal(typeof koVal, 'string', `ko[${key}] must be string`);
    assert.ok(enVal.trim().length > 0, `en[${key}] must be non-empty`);
    assert.ok(koVal.trim().length > 0, `ko[${key}] must be non-empty`);
    assert.deepEqual(
      extractPlaceholders(koVal),
      extractPlaceholders(enVal),
      `placeholder variables for "${key}" must match between en and ko`,
    );
    assert.doesNotMatch(enVal, forbidden, `en[${key}] contains forbidden token`);
    assert.doesNotMatch(koVal, forbidden, `ko[${key}] contains forbidden token`);
  }

  assert.equal(DICTIONARIES.en, en);
  assert.equal(DICTIONARIES.ko, ko);
});

test('Option A deferred UI cleanup removes obsolete modality keys and keeps embedding copy localized', () => {
  for (const key of [
    'models.fieldInputModalities',
    'models.fieldOutputModalities',
    'models.anyInputModality',
    'models.anyOutputModality',
    'models.colModalities',
    'models.filterInputModality',
    'models.filterOutputModality',
  ]) {
    assert.equal(Object.hasOwn(en, key), false, `en must not define ${key}`);
    assert.equal(Object.hasOwn(ko, key), false, `ko must not define ${key}`);
  }
  for (const [key, enValue, koValue] of [
    [
      'models.embedding.catalogEndpoints',
      'Catalog: GET /v1/embeddings/models · Execution: POST /v1/embeddings',
      '카탈로그: GET /v1/embeddings/models · 실행: POST /v1/embeddings',
    ],
    [
      'models.embedding.loadedBindingHint',
      'Selecting a loaded binding appends it; manual entry remains available.',
      '불러온 바인딩을 선택하면 추가됩니다. 직접 입력도 가능합니다.',
    ],
    ['models.embedding.selectLoadedBinding', 'Select a loaded binding', '불러온 바인딩 선택'],
  ] as const) {
    assert.equal((en as Record<string, string>)[key], enValue, key);
    assert.equal((ko as Record<string, string>)[key], koValue, key);
  }
});

test('locale normalization, resolution precedence, interpolation, persistence, and error-code mapping', () => {
  assert.equal(normalizeLocale('ko'), 'ko');
  assert.equal(normalizeLocale('ko-KR'), 'ko');
  assert.equal(normalizeLocale('KO_kr'), 'ko');
  assert.equal(normalizeLocale('en'), 'en');
  assert.equal(normalizeLocale('en-US'), 'en');
  assert.equal(normalizeLocale('ja-JP'), undefined);
  assert.equal(normalizeLocale(''), undefined);
  assert.equal(normalizeLocale(null), undefined);

  // Precedence: stored -> navigatorLanguages -> navigatorLanguage -> fallback en
  assert.equal(
    resolveLocale({ stored: 'en', navigatorLanguages: ['ko-KR'], navigatorLanguage: 'ko-KR' }),
    'en',
  );
  assert.equal(
    resolveLocale({ stored: 'ko', navigatorLanguages: ['en-US'], navigatorLanguage: 'en-US' }),
    'ko',
  );
  assert.equal(
    resolveLocale({
      stored: null,
      navigatorLanguages: ['ja-JP', 'ko-KR'],
      navigatorLanguage: 'en-US',
    }),
    'ko',
  );
  assert.equal(resolveLocale({ stored: null, navigatorLanguage: 'ko-KR' }), 'ko');
  assert.equal(resolveLocale({ stored: null, navigatorLanguage: 'fr-FR' }), 'en');
  assert.equal(resolveLocale(), 'en');

  assert.equal(
    interpolate('Hello {{name}} ({{count}})', { name: 'ops', count: 3 }),
    'Hello ops (3)',
  );
  assert.equal(translate('ko', 'iam.tabUsers', { count: 4 }), '사용자 (4)');
  assert.equal(translate('en', 'iam.tabUsers', { count: 4 }), 'Users (4)');
  assert.ok(translateErrorCode('ko', 'forbidden'));
  assert.ok(translateErrorCode('en', 'forbidden'));
  assert.equal(translateErrorCode('ko', 'nonexistent_code'), undefined);

  // Persistence & documentElement.lang sync
  const storage = createFakeStorage();
  const docEl = createFakeDocEl();
  const events: string[] = [];
  const i18n = createI18n({
    storage,
    navigator: { language: 'ko-KR' },
    documentElement: docEl,
  });
  assert.equal(i18n.getLocale(), 'ko');
  assert.equal(docEl.lang, 'ko');

  const unsub = i18n.subscribe((loc) => events.push(loc));
  i18n.setLocale('en');
  assert.equal(i18n.getLocale(), 'en');
  assert.equal(docEl.lang, 'en');
  assert.equal(storage.getItem(LOCALE_STORAGE_KEY), 'en');
  assert.deepEqual(events, ['en']);
  unsub();

  // Throwing storage degrades gracefully
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('SecurityError');
    },
  };
  const safeI18n = createI18n({
    storage: throwingStorage,
    navigator: { language: 'ko-KR' },
    documentElement: docEl,
  });
  assert.equal(safeI18n.getLocale(), 'ko');
  assert.doesNotThrow(() => safeI18n.setLocale('en'));
  assert.equal(safeI18n.getLocale(), 'en');
});

test('theme controller resolves system/light/dark, persists iamrouter.theme, and tracks prefers-color-scheme', () => {
  assert.equal(normalizeTheme('system'), 'system');
  assert.equal(normalizeTheme('LIGHT'), 'light');
  assert.equal(normalizeTheme('Dark'), 'dark');
  assert.equal(normalizeTheme('sepia'), undefined);
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');

  const storage = createFakeStorage();
  const docEl = createFakeDocEl();
  let mediaListener: ((ev: { readonly matches: boolean }) => void) | undefined;
  let mediaMatches = true;
  const ctrl = createThemeController({
    storage,
    documentElement: docEl,
    matchMedia: () => ({
      get matches() {
        return mediaMatches;
      },
      addEventListener(_type, fn) {
        mediaListener = fn;
      },
      removeEventListener() {
        mediaListener = undefined;
      },
    }),
  });

  // Default system + prefersDark=true -> dark
  assert.equal(ctrl.getPreference(), 'system');
  assert.equal(ctrl.getResolved(), 'dark');
  assert.equal(docEl.attrs['data-theme'], 'dark');
  assert.equal(docEl.attrs['data-theme-preference'], 'system');
  assert.equal(docEl.classes.has('dark'), true);

  // OS switches to light while in system mode
  mediaMatches = false;
  mediaListener?.({ matches: false });
  assert.equal(ctrl.getResolved(), 'light');
  assert.equal(docEl.attrs['data-theme'], 'light');
  assert.equal(docEl.classes.has('dark'), false);

  // Explicit dark persists and ignores OS light
  ctrl.setPreference('dark');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'dark');
  assert.equal(ctrl.getResolved(), 'dark');
  assert.equal(docEl.attrs['data-theme'], 'dark');
  assert.equal(docEl.classes.has('dark'), true);

  // Explicit light persists
  ctrl.setPreference('light');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'light');
  assert.equal(ctrl.getResolved(), 'light');
  assert.equal(docEl.attrs['data-theme'], 'light');
  assert.equal(docEl.classes.has('dark'), false);

  ctrl.dispose();
});

test('built-in dashboard keeps header/sidebar clean and switches locale and theme live inside Settings without losing state', async () => {
  const root = new FakeNode('div');
  const storage = createFakeStorage();
  const docEl = createFakeDocEl();
  const i18n = createI18n({ storage, navigator: { language: 'en-US' }, documentElement: docEl });
  const theme = createThemeController({
    storage,
    documentElement: docEl,
    prefersDark: false,
  });

  const env: DashboardEnv = {
    document: {
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (ns, tag) => new FakeNode(tag, ns),
    },
    root,
    request: async (path) => {
      if (path.startsWith('/management/v1/models')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: [{ id: 'chat/primary', name: 'Chat' }] }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      if (path.startsWith('/management/v1/usage')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ object: 'list', data: [], has_more: false, next_cursor: null }),
          text: async () => '',
          headers: { get: () => null },
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ publication: { revision: 1, generation: 1 } }),
        text: async () => '',
        headers: { get: () => null },
      };
    },
    now: () => Date.UTC(2026, 11, 18),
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
    theme: {
      getPreference: () => theme.getPreference(),
      getResolved: () => theme.getResolved(),
      setPreference: (pref) => theme.setPreference(pref),
      subscribe: (fn) => theme.subscribe(fn),
    },
  };

  const dashboard = mountManagementDashboard(env);
  const session: DashboardSession = {
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      usage: true,
      audit: true,
      routingConfiguration: true,
      approvedRegistry: false,
      tokenWrites: false,
      routingWrites: false,
      iam: true,
      iamWrites: true,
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

  dashboard.open(session);
  await flush();

  // Header & sidebar must NOT contain language or theme toggles
  const topbar = all(root).find((n) => n.attributes.class === 'console-topbar');
  const rail = all(root).find((n) => n.attributes.class === 'console-rail');
  assert.ok(topbar);
  assert.ok(rail);
  assert.equal(
    all(topbar).some(
      (n) => n.attributes['data-locale-option'] || n.attributes['data-theme-option'],
    ),
    false,
    'console header must stay clean without inline language or theme toggles',
  );
  assert.equal(
    all(rail).some((n) => n.attributes['data-locale-option'] || n.attributes['data-theme-option']),
    false,
    'console sidebar must stay clean without inline language or theme toggles',
  );

  // Settings navigation entry exists and opens Settings screen
  const settingsNav = all(root).find((n) => n.attributes['data-view'] === 'settings');
  assert.ok(settingsNav, 'Settings nav item must exist');
  settingsNav.fire('click');
  await flush();

  assert.match(content(root), /Settings/);
  const koBtn = all(root).find((n) => n.attributes['data-locale-option'] === 'ko');
  const darkBtn = all(root).find((n) => n.attributes['data-theme-option'] === 'dark');
  assert.ok(koBtn, 'Korean locale button must exist in Settings');
  assert.ok(darkBtn, 'Dark theme button must exist in Settings');

  // Switch to Korean and Dark theme live without losing session/view
  koBtn.fire('click');
  darkBtn.fire('click');
  await flush();

  assert.equal(i18n.getLocale(), 'ko');
  assert.equal(docEl.lang, 'ko');
  assert.equal(storage.getItem(LOCALE_STORAGE_KEY), 'ko');
  assert.equal(theme.getPreference(), 'dark');
  assert.equal(
    all(root).find((node) => node.attributes['data-theme-option'] === 'dark')?.focused,
    true,
    'the replacement mode control retains keyboard focus after rendering',
  );
  assert.equal(docEl.attrs['data-theme'], 'dark');
  assert.equal(storage.getItem(THEME_STORAGE_KEY), 'dark');
  assert.match(content(root), /설정/);
  assert.match(content(root), /다크/);
  assert.equal(
    all(root).find((n) => n.attributes.id === 'principal-name')?.textContent,
    'human:owner',
    'session principal state must be preserved across locale and theme switching',
  );

  // Switch to Overview in Korean and verify localized labels
  const overviewNav = all(root).find((n) => n.attributes['data-view'] === 'overview');
  assert.ok(overviewNav);
  overviewNav.fire('click');
  await flush();
  assert.match(content(root), /개요/);
  assert.match(content(root), /토큰 사용량 및 무료 할당량/);
});

test('served /management preserves login input across locale changes and scopes Playground to the signed-in account', async (t) => {
  const origin = 'https://management.synthetic.test';
  const htmlRes = managementBrowserResponse(
    new Request(`${origin}/management`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    origin,
  );
  const cssRes = managementBrowserResponse(
    new Request(`${origin}/management.css`, {
      headers: {
        host: new URL(origin).host,
        'sec-fetch-site': 'same-origin',
        'sec-fetch-mode': 'no-cors',
        'sec-fetch-dest': 'style',
      },
    }),
    origin,
  );
  const jsRes = managementBrowserResponse(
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

  assert.equal(htmlRes?.status, 200);
  assert.equal(cssRes?.status, 200);
  assert.equal(jsRes?.status, 200);

  const html = (await htmlRes?.text()) ?? '';
  const css = (await cssRes?.text()) ?? '';
  const js = (await jsRes?.text()) ?? '';

  assert.match(html, /id="login-lang-ko"/u);
  assert.match(html, /id="login-lang-en"/u);
  assert.match(css, /:root\[data-theme="dark"\]/u);
  assert.doesNotMatch(css, /@import|url\(/iu);
  assert.ok(Buffer.byteLength(js) < 1024 * 1024, '/management.js must stay under 1 MiB');

  // Execute /management.js in a fake DOM and verify login locale toggle preserves typed input
  const elements = new Map<string, FakeNode>();
  const getEl = (id: string) => {
    let node = elements.get(id);
    if (!node) {
      node = new FakeNode('div');
      node.setAttribute('id', id);
      elements.set(id, node);
    }
    return node;
  };
  const storage = createFakeStorage();
  const docEl = createFakeDocEl();

  const browser = {
    document: {
      title: '',
      documentElement: docEl,
      body: new FakeNode('body'),
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
      createTextNode: (value: string) => value,
      getElementById: getEl,
    },
    window: {
      addEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
    localStorage: storage,
    navigator: { language: 'en-US' },
    TextEncoder,
    Blob,
    setTimeout,
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    fetch: async (path: string) => {
      if (path === '/management/auth/session') {
        return new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 });
      }
      return new Response(
        JSON.stringify({
          csrf: 'csrf-token',
          methods: { standard: { enabled: true }, sso: { enabled: false } },
          signup: { enabled: false },
        }),
        { status: 200 },
      );
    },
  };
  runInNewContext(js, browser);
  await flush();
  const accountInput = getEl('account-input');
  const passwordInput = getEl('password-input');
  accountInput.value = 'ops.admin';
  passwordInput.value = 'typed-secret-value';

  getEl('login-lang-ko').fire('click');
  await flush();

  assert.equal(docEl.lang, 'ko');
  assert.equal(storage.getItem(LOCALE_STORAGE_KEY), 'ko');
  assert.equal(accountInput.value, 'ops.admin', 'switching locale must preserve typed account');
  assert.equal(
    passwordInput.value,
    'typed-secret-value',
    'switching locale must preserve typed password',
  );
  assert.equal(getEl('signin-btn').textContent, '로그인');

  // Expose the session after each refresh without changing the production bundle.
  const refresh = runInNewContext(
    js.replace(
      /refresh\(\)\.catch\(showUnavailable\);\s*\}\)\(\);\s*$/u,
      'return async () => { await refresh(); return playgroundSession; }; })();',
    ),
    browser,
  ) as () => Promise<ReturnType<typeof createPlaygroundSession>>;
  browser.fetch = async () => Response.json({ principalId: 'alice' });
  const alice = await refresh();
  assert.equal(alice.scope, 'alice');
  storage.setItem(alice.memoryKey(), 'saved');
  browser.fetch = async () => Response.json({ principalId: 'bob' });
  assert.equal((await refresh()).scope, 'bob');
  assert.equal(storage.getItem(alice.memoryKey()), null);
  for (const principalId of [null, undefined, 123, '  ']) {
    browser.fetch = async () => Response.json({ principalId });
    const session = await refresh();
    assert.equal(session.scope, '');
    assert.equal(session.memoryKey(), '');
  }

  for (const action of [
    'sign-out',
    'send 401',
    'sign-out without Playground',
    'session 401 without Playground',
  ]) {
    await t.test(action, async () => {
      const mounted = !action.includes('without');
      elements.clear();
      let signedOut = false;
      let restorePage: (() => void) | undefined;
      const local = createFakeStorage();
      local.setItem('iamrouter.playground.v2::alice', savedChat);
      local.removeItem = local.setItem = () => {};
      runInNewContext(js, {
        ...browser,
        Response,
        AbortController,
        setInterval,
        clearInterval,
        localStorage: local,
        window: {
          ...browser.window,
          location: { hash: mounted ? '#playground' : '#settings' },
          addEventListener(name: string, handler: (event: { persisted: boolean }) => void) {
            if (name === 'pageshow') restorePage = () => handler({ persisted: true });
          },
        },
        fetch: async (path: string) => {
          if (path.endsWith('/logout') || path.endsWith('/playground/test')) {
            signedOut = true;
            return new Response(null, { status: path.endsWith('/logout') ? 204 : 401 });
          }
          if (path.endsWith('/auth/session'))
            return signedOut
              ? new Response(null, { status: 401 })
              : Response.json({
                  principalId: 'alice',
                  permissions: { routingWrite: true },
                  capabilities: { selfServiceModels: true, livePlayground: true },
                });
          if (path.includes('/registered-models'))
            return Response.json({
              accounts: [{ accountId: 'a', eligible: true }],
              data: [
                {
                  id: 'one',
                  accountId: 'a',
                  upstreamModelId: 'one',
                  enabled: true,
                  modality: 'chat',
                  maxInputTokens: 32768,
                  maxOutputTokens: 4096,
                },
              ],
            });
          return Response.json({ routers: [], generation: 1, data: [{ id: 'one' }] });
        },
      });
      await flush();
      const root = getEl('dashboard-root');
      const control = (key: string) =>
        all(root).find((node) => node.attributes['data-key'] === key || node.attributes.id === key);
      assert.ok(root.children.length);
      assert.equal(content(root).includes('Private transcript'), mounted);
      if (action === 'send 401') {
        const input = control('input');
        assert.ok(input);
        input.value = 'Next';
        input.fire('input');
        control('send')?.click();
      } else if (action.startsWith('session')) {
        signedOut = true;
        restorePage?.();
      } else control('signout-btn')?.click();
      await flush();
      assert.ok(signedOut);
      assert.equal(root.children.length, 0);
      assert.equal(getEl('memory-warning').textContent, en['playground.memoryErase']);
      assert.match(html, /id="login-view".*id="memory-warning" role="alert".*id="auth-tabs"/su);
      getEl('login-lang-ko').click();
      assert.equal(getEl('memory-warning').textContent, ko['playground.memoryErase']);
    });
  }
});

const savedChat = JSON.stringify({
  optIn: true,
  activeId: 'c1',
  conversations: [
    {
      id: 'c1',
      title: 'Private transcript',
      target: 'one',
      systemPrompt: '',
      turns: [{ role: 'user', text: 'Private transcript' }],
    },
  ],
});

test('Shadcn signed-out boundary reports unconfirmed erasure without mounting Playground', async () => {
  // SSR skips effects. Seed the authenticated identity and invoke the shell's real
  // 401 handler during render so React renders its final, cleared state.
  const dir = join(process.cwd(), 'src/management/shadcn');
  const app = (await readFile(join(dir, 'App.tsx'), 'utf8'))
    .replace(
      "setCurrentPrincipalId] = useState<string>('')",
      "setCurrentPrincipalId] = useState<string>('alice')",
    )
    .replace(
      'if (unauthenticated) {',
      'if (currentPrincipalId) handleUnauthenticated(); if (unauthenticated) {',
    );
  const build = await esbuild({
    stdin: {
      resolveDir: dir,
      loader: 'tsx',
      contents: `${app}
      import { renderToStaticMarkup } from 'react-dom/server';
      export function render() {
        return renderToStaticMarkup(<ManagementShadcnApp initialLocale="ko" initialTheme="light" request={async () => new Response(null,{status:401})} />);
      }`,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const local = createFakeStorage();
  const mod = { exports: {} as { render: () => string } };
  new Function('module', 'require', 'localStorage', build.outputFiles[0]?.text ?? '')(
    mod,
    createRequire(import.meta.url),
    local,
  );
  const key = 'iamrouter.playground.v2::alice';
  local.setItem(key, savedChat);
  assert.ok(!mod.exports.render().includes(ko['playground.memoryErase']));
  assert.equal(local.getItem(key), null);
  local.setItem(key, savedChat);
  local.removeItem = local.setItem = () => {};
  const html = mod.exports.render();
  assert.ok(html.includes(ko['boundary.unauthenticated.title']));
  assert.doesNotMatch(html, /Private transcript/u);
  assert.ok(html.includes(ko['playground.memoryErase']));
});

test('shadcn management bundle builds cleanly with zero external URLs and includes dark theme + Settings', async () => {
  const assets = await buildManagementShadcnAssets();
  assert.ok(assets.javascript.length > 0);
  assert.ok(assets.stylesheet.length > 0);
  assert.doesNotMatch(assets.stylesheet, /url\(\s*['"]?https?:|@import\s+url\s*\(/iu);
  assert.match(assets.stylesheet, /\.dark|data-theme="dark"/u);
  assert.match(assets.javascript, /iamrouter\.locale/u);
  assert.match(assets.javascript, /iamrouter\.theme/u);
  assert.doesNotMatch(assets.javascript, /sessionStorage/u);

  // Render ManagementShadcnApp via React SSR in both English and Korean on Settings and Overview
  const ssrBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { ManagementShadcnApp } from './src/management/shadcn/App.tsx';
        const noopRequest = async () => new Response('{}', { status: 200 });
        export function renderView(initialLocale: 'en' | 'ko', initialView: 'overview' | 'settings', initialTheme: 'system' | 'light' | 'dark') {
          return renderToStaticMarkup(
            React.createElement(ManagementShadcnApp, {
              request: noopRequest,
              initialLocale,
              initialView,
              initialTheme,
            }),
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
      renderView?: (
        locale: 'en' | 'ko',
        view: 'overview' | 'settings',
        theme: 'system' | 'light' | 'dark',
      ) => string;
    };
  } = { exports: {} };
  const fn = new Function('exports', 'module', 'require', 'process', 'Buffer', code);
  fn(modObj.exports, modObj, createRequire(import.meta.url), process, Buffer);
  const renderView = modObj.exports.renderView;
  assert.ok(renderView, 'expected renderView export');

  const enSettingsHtml = renderView('en', 'settings', 'system');
  assert.match(enSettingsHtml, /data-nav-view="settings"/u);
  assert.match(enSettingsHtml, /data-settings-locale="ko"/u);
  assert.match(enSettingsHtml, /data-settings-locale="en"/u);
  assert.match(enSettingsHtml, /data-settings-theme="system"/u);
  assert.match(enSettingsHtml, /data-settings-theme="light"/u);
  assert.match(enSettingsHtml, /data-settings-theme="dark"/u);

  const koSettingsHtml = renderView('ko', 'settings', 'dark');
  assert.match(koSettingsHtml, /설정/u);
  assert.match(koSettingsHtml, /언어/u);
  assert.match(koSettingsHtml, /테마/u);
  assert.match(koSettingsHtml, /시스템/u);
  assert.match(koSettingsHtml, /라이트/u);
  assert.match(koSettingsHtml, /다크/u);

  // Header and sidebar must stay clean (zero inline locale/theme controls outside Settings)
  const koOverviewHtml = renderView('ko', 'overview', 'light');
  assert.match(koOverviewHtml, /개요/u);
  assert.doesNotMatch(koOverviewHtml, /data-settings-locale|data-settings-theme/u);
  const headerMatch = koSettingsHtml.match(/<header[\s\S]*?<\/header>/u);
  const asideMatch = koSettingsHtml.match(/<aside[\s\S]*?<\/aside>/u);
  assert.ok(headerMatch, 'expected header in shadcn markup');
  assert.ok(asideMatch, 'expected sidebar aside in shadcn markup');
  assert.doesNotMatch(headerMatch[0], /data-settings-locale|data-settings-theme/u);
  assert.doesNotMatch(asideMatch[0], /data-settings-locale|data-settings-theme/u);
});

test('every static translation key referenced across built-in and shadcn UI files exists in en and ko', async () => {
  async function listFiles(dir: string): Promise<string[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const out: string[] = [];
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await listFiles(full)));
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        out.push(full);
      }
    }
    return out;
  }

  const files = [
    join(process.cwd(), 'src/management/builtin-management-browser.ts'),
    join(process.cwd(), 'src/management/builtin-management-dashboard.ts'),
    ...(await listFiles(join(process.cwd(), 'src/management/shadcn'))),
  ];

  const missing: string[] = [];
  const xssViolations: string[] = [];
  for (const file of files) {
    const src = await readFile(file, 'utf8');
    if (/\b(?:dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML)\b/u.test(src)) {
      xssViolations.push(file);
    }
    for (const match of src.matchAll(/\b(?:tr|t)\(\s*'([a-zA-Z0-9._-]+)'/gu)) {
      const key = match[1];
      if (!key) continue;
      if (!Object.hasOwn(en, key) || !Object.hasOwn(ko, key)) {
        missing.push(`${file}: ${key}`);
      }
    }
  }
  assert.deepEqual(
    xssViolations,
    [],
    `Forbidden HTML/XSS sink found in UI source files: ${xssViolations.join(', ')}`,
  );
  assert.deepEqual(
    missing,
    [],
    `Referenced translation keys missing from dictionaries: ${missing.join(', ')}`,
  );
});

test('review 6403085068 regressions: P2 OS theme preservation, PreferencesProvider DOM/storage wiring, error precedence, and P3 guards/polish', async () => {
  // 1) P3 #4: runtime prototype-key and unknown-locale guards in i18n/core.ts
  assert.doesNotThrow(() => translate('en', 'toString' as TranslationKey, { x: 1 }));
  assert.equal(translate('en', 'toString' as TranslationKey, { x: 1 }), 'toString');
  assert.equal(translate('en', 'constructor' as TranslationKey), 'constructor');
  assert.equal(translate('fr' as Locale, 'settings.title'), 'Settings');
  assert.equal(translateDynamicKey('fr' as Locale, 'settings.title', 'fallback'), 'Settings');
  assert.equal(translateDynamicKey('en', 'constructor', 'safe-fallback'), 'safe-fallback');
  assert.equal(translateErrorCode('fr' as Locale, 'forbidden'), en['error.code.forbidden']);

  // 2) P2 #1 & P3 #5b: OS prefers-color-scheme transition preserves active uncontrolled form inputs on non-Settings views,
  //    updates Settings view when active, and Settings clicks render once (not twice).
  let mediaListener: ((ev: { matches: boolean }) => void) | undefined;
  const themeStorage = createFakeStorage();
  const themeDocEl = createFakeDocEl();
  const theme = createThemeController({
    storage: themeStorage,
    documentElement: themeDocEl,
    matchMedia: () => ({
      matches: false,
      addEventListener(_t, fn) {
        mediaListener = fn;
      },
      removeEventListener() {},
    }),
  });
  const i18nStorage = createFakeStorage({ [LOCALE_STORAGE_KEY]: 'ko' });
  const i18nDocEl = createFakeDocEl();
  const i18n = createI18n({
    storage: i18nStorage,
    documentElement: i18nDocEl,
  });

  const root = new FakeNode('div');
  const dashboardI18n = {
    getLocale: () => i18n.getLocale(),
    setLocale: (next: 'en' | 'ko') => i18n.setLocale(next),
    t: (key: string, fallback: string, vars?: Record<string, string | number>) =>
      i18n.translateDynamic(key, fallback, vars),
    translateErrorCode: (code: string | undefined) => i18n.translateErrorCode(code),
    subscribe: (listener: (locale: 'en' | 'ko') => void) => i18n.subscribe(listener),
  };
  const dashboard = mountManagementDashboard({
    root,
    document: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (ns: string, tag: string) => new FakeNode(tag, ns),
      createTextNode: (v: string) => v,
    } as unknown as DashboardEnv['document'],
    now: () => 1_700_000_000_000,
    download() {},
    async copy() {},
    i18n: dashboardI18n,
    theme,
    initialView: 'account',
    async request(
      path: string,
      init?: { readonly method: 'POST' | 'PUT' | 'DELETE'; readonly body?: unknown },
    ) {
      const jsonRes = (status: number, payload: unknown) =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (path === '/management/v1/account/password' && init?.method === 'POST') {
        return jsonRes(403, {
          error: 'password_mismatch',
          message: 'Current password is incorrect.',
        });
      }
      if (path === '/management/v1/account/sessions/revoke' && init?.method === 'POST') {
        return jsonRes(403, {
          error: 'forbidden',
          message: 'Forbidden by server policy.',
        });
      }
      if (path === '/management/v1/account/sessions') {
        return jsonRes(200, {
          data: [
            {
              sessionId: 'sess-cur',
              maskedId: 'sess-cur…',
              authMethod: 'standard',
              createdAt: 1_700_000_000_000,
              lastSeenAt: 1_700_000_000_000,
              expiresAt: 1_700_010_000_000,
              isCurrent: true,
            },
            {
              sessionId: 'sess-other',
              maskedId: 'sess-oth…',
              authMethod: 'standard',
              createdAt: 1_700_000_000_000,
              lastSeenAt: 1_700_000_000_000,
              expiresAt: 1_700_010_000_000,
              isCurrent: false,
            },
          ],
        });
      }
      if (path === '/management/v1/iam/users/write' && init?.method === 'POST') {
        return jsonRes(403, {
          error: 'forbidden',
          message: 'Forbidden by IAM policy.',
        });
      }
      if (path === '/management/v1/iam/users') {
        return jsonRes(200, {
          data: [
            {
              principalId: 'human:alice',
              kind: 'human',
              active: true,
              groups: [],
              directPolicyIds: [],
              hasLocalPassword: true,
              isAdmin: false,
            },
          ],
        });
      }
      if (
        path === '/management/v1/iam/groups' ||
        path === '/management/v1/iam/roles' ||
        path === '/management/v1/iam/policies' ||
        path === '/management/v1/models' ||
        path === '/management/v1/usage?limit=100'
      ) {
        return jsonRes(200, { data: [] });
      }
      if (path === '/management/v1/iam/catalog') {
        return jsonRes(200, {
          actions: [],
          categories: [],
          operators: [],
          conditionKeys: [],
          templates: [],
        });
      }
      return jsonRes(404, { error: 'not_found' });
    },
    unauthorized() {},
    signOut() {},
  });

  dashboard.open({
    principalId: 'human:owner',
    authMethod: 'standard',
    capabilities: {
      accountSessions: true,
      passwordChange: true,
      iam: true,
      iamWrites: true,
    } as DashboardSession['capabilities'],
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
  });
  await flush();

  // Type into Account password inputs
  const curPwInput = all(root).find(
    (n) => n.attributes['data-field'] === 'account-current-password',
  );
  const newPwInput = all(root).find((n) => n.attributes['data-field'] === 'account-new-password');
  const confirmPwInput = all(root).find(
    (n) => n.attributes['data-field'] === 'account-confirm-password',
  );
  assert.ok(curPwInput && newPwInput && confirmPwInput, 'expected account password inputs');
  curPwInput.value = 'old-password-1234';
  newPwInput.value = 'new-password-5678';
  confirmPwInput.value = 'new-password-5678';

  // Simulate OS dark mode schedule transition while typing on Account view
  assert.ok(mediaListener, 'expected matchMedia change listener');
  mediaListener({ matches: true });
  await flush();

  assert.equal(themeDocEl.attrs['data-theme'], 'dark');
  const curPwAfter = all(root).find(
    (n) => n.attributes['data-field'] === 'account-current-password',
  );
  assert.equal(
    curPwAfter,
    curPwInput,
    'OS theme change on non-Settings view must NOT destroy/recreate active form DOM inputs',
  );
  assert.equal(
    curPwAfter?.value,
    'old-password-1234',
    'OS theme change must preserve typed password input value',
  );

  // 3) P2 #3: Localized error.code.* takes precedence over raw English res.message in ko locale
  const pwForm = all(root).find(
    (n) =>
      n.tag === 'form' &&
      all(n).some((c) => c.attributes['data-field'] === 'account-current-password'),
  );
  assert.ok(pwForm, 'expected password change form');
  pwForm.fire('submit');
  await flush();
  assert.match(
    content(root),
    /현재 비밀번호가 일치하지 않습니다\./u,
    'ko locale must render localized error.code.password_mismatch instead of raw English message',
  );

  // Session revocation error precedence
  const revokeOtherBtn = all(root).find(
    (n) => n.attributes['data-action'] === 'revoke-session:sess-other',
  );
  assert.ok(revokeOtherBtn, 'expected revoke session button');
  revokeOtherBtn.fire('click');
  await flush();
  assert.match(
    content(root),
    /이 작업을 수행할 권한이 없습니다\./u,
    'ko locale must render localized error.code.forbidden on session revocation',
  );

  // IAM admin password reset error precedence
  const iamNav = all(root).find((n) => n.attributes['data-view'] === 'iam');
  assert.ok(iamNav, 'expected IAM nav');
  iamNav.fire('click');
  await flush();
  const aliceBtn = all(root).find((n) => n.tag === 'button' && n.textContent === 'human:alice');
  assert.ok(aliceBtn, 'expected human:alice user selector button');
  aliceBtn.fire('click');
  await flush();
  const resetPw = all(root).find((n) => n.attributes['data-field'] === 'iam-reset-password');
  const resetConfirm = all(root).find(
    (n) => n.attributes['data-field'] === 'iam-reset-password-confirm',
  );
  assert.ok(resetPw && resetConfirm, 'expected IAM reset password fields');
  resetPw.value = 'valid-new-password-1234';
  resetConfirm.value = 'valid-new-password-1234';
  const resetForm = all(root).find(
    (n) =>
      n.tag === 'form' && all(n).some((c) => c.attributes['data-field'] === 'iam-reset-password'),
  );
  assert.ok(resetForm, 'expected IAM reset password form');
  resetForm.fire('submit');
  await flush();
  assert.match(
    content(root),
    /이 작업을 수행할 권한이 없습니다\./u,
    'ko locale must render localized error.code.forbidden on IAM password reset',
  );

  // Navigate to Settings: OS theme change updates resolved status, and clicking locale/theme renders once (no duplicate render)
  const settingsNav = all(root).find((n) => n.attributes['data-view'] === 'settings');
  assert.ok(settingsNav);
  settingsNav.fire('click');
  await flush();
  assert.match(content(root), /적용 중인 테마: 다크/u);
  mediaListener({ matches: false });
  await flush();
  assert.match(content(root), /적용 중인 테마: 라이트/u);

  const contentRegion = all(root).find((n) => n.attributes.class === 'console-content');
  assert.ok(contentRegion, 'expected console-content container');
  let replaceCount = 0;
  const origReplace = contentRegion.replaceChildren.bind(contentRegion);
  contentRegion.replaceChildren = (...nodes: FakeNode[]) => {
    replaceCount += 1;
    origReplace(...nodes);
  };
  const enBtn = all(root).find((n) => n.attributes['data-locale-option'] === 'en');
  assert.ok(enBtn);
  enBtn.fire('click');
  assert.equal(replaceCount, 1, 'clicking Settings locale option must render exactly once');
  replaceCount = 0;
  const darkBtn = all(root).find((n) => n.attributes['data-theme-option'] === 'dark');
  assert.ok(darkBtn);
  darkBtn.fire('click');
  assert.equal(replaceCount, 1, 'clicking Settings theme option must render exactly once');

  // 4) P2 #2 & P3 #5a: PreferencesProvider with initialLocale/initialTheme wires browser DOM/storage/matchMedia and disposes on unmount
  const prefBuild = await esbuild({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PreferencesProvider, useI18n, useTheme } from './src/management/shadcn/lib/preferences.tsx';
        export function probeProvider() {
          let capturedLocaleSetter: ((l: 'en' | 'ko') => void) | undefined;
          let capturedThemeSetter: ((t: 'system' | 'light' | 'dark') => void) | undefined;
          function Probe() {
            const { setLocale, locale } = useI18n();
            const { setTheme, preference } = useTheme();
            capturedLocaleSetter = setLocale;
            capturedThemeSetter = setTheme;
            return React.createElement('div', null, locale + ':' + preference);
          }
          const html = renderToStaticMarkup(
            React.createElement(
              PreferencesProvider,
              { initialLocale: 'ko', initialTheme: 'dark' },
              React.createElement(Probe),
            ),
          );
          return { html, setLocale: capturedLocaleSetter, setTheme: capturedThemeSetter };
        }
      `,
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
  });
  const prefCode = prefBuild.outputFiles[0]?.text ?? '';
  const prefDocEl = createFakeDocEl();
  const prefStorage = createFakeStorage();
  let prefMediaAdded = 0;
  const prevGlobalDoc = (globalThis as Record<string, unknown>).document;
  const prevGlobalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevGlobalMatchMedia = (globalThis as Record<string, unknown>).matchMedia;
  try {
    (globalThis as Record<string, unknown>).document = { documentElement: prefDocEl };
    (globalThis as Record<string, unknown>).localStorage = prefStorage;
    (globalThis as Record<string, unknown>).matchMedia = () => ({
      matches: false,
      addEventListener() {
        prefMediaAdded += 1;
      },
      removeEventListener() {},
    });
    const prefMod: {
      exports: {
        probeProvider?: () => {
          html: string;
          setLocale?: (l: 'en' | 'ko') => void;
          setTheme?: (t: 'system' | 'light' | 'dark') => void;
        };
      };
    } = { exports: {} };
    const prefFn = new Function('exports', 'module', 'require', 'process', 'Buffer', prefCode);
    prefFn(prefMod.exports, prefMod, createRequire(import.meta.url), process, Buffer);
    const probe = prefMod.exports.probeProvider?.();
    assert.ok(probe);
    assert.equal(
      prefDocEl.lang,
      'ko',
      'PreferencesProvider initialLocale must sync documentElement.lang',
    );
    assert.equal(
      prefDocEl.attrs['data-theme'],
      'dark',
      'PreferencesProvider initialTheme must sync documentElement data-theme',
    );
    assert.equal(prefDocEl.classes.has('dark'), true);
    assert.ok(
      prefMediaAdded > 0,
      'PreferencesProvider must wire matchMedia into fallback theme controller',
    );
    probe.setLocale?.('en');
    probe.setTheme?.('light');
    assert.equal(prefDocEl.lang, 'en');
    assert.equal(prefStorage.getItem(LOCALE_STORAGE_KEY), 'en');
    assert.equal(prefDocEl.attrs['data-theme'], 'light');
    assert.equal(prefDocEl.classes.has('dark'), false);
    assert.equal(prefStorage.getItem(THEME_STORAGE_KEY), 'light');
  } finally {
    (globalThis as Record<string, unknown>).document = prevGlobalDoc;
    (globalThis as Record<string, unknown>).localStorage = prevGlobalStorage;
    (globalThis as Record<string, unknown>).matchMedia = prevGlobalMatchMedia;
  }

  // 5) P3 #5c-e: Verify badge SVG strokes use currentColor, shadcn IamView localizes simMatch & conditionKey,
  //    and preferences.tsx uses useCallback + dispose cleanup.
  const loginRes = managementBrowserResponse(
    new Request('https://management.synthetic.test/management', {
      headers: {
        host: 'management.synthetic.test',
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    'https://management.synthetic.test',
  );
  const loginHtml = (await loginRes?.text()) ?? '';
  assert.doesNotMatch(
    loginHtml,
    /stroke="#444444"/iu,
    'Login badge SVG icons must use currentColor rather than hardcoded #444444',
  );
  const iamViewSrc = await readFile(
    join(process.cwd(), 'src/management/shadcn/views/IamView.tsx'),
    'utf8',
  );
  assert.match(iamViewSrc, /iam\.simMatch\./u);
  assert.match(iamViewSrc, /conditionKey\./u);
  const prefsSrc = await readFile(
    join(process.cwd(), 'src/management/shadcn/lib/preferences.tsx'),
    'utf8',
  );
  assert.match(prefsSrc, /useCallback/u);
  assert.match(prefsSrc, /\.dispose\(\)/u);
});
