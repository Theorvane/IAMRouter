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
  normalizeLocale,
  resolveLocale,
  translate,
  translateErrorCode,
} from '../src/management/i18n/index.ts';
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
  assert.match(content(root), /기능 경계/);
});

test('served /management login screen switches language without losing typed form state and ships dark theme CSS', async () => {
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

  runInNewContext(js, {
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
  });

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
