import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { managementBrowserResponse } from '../src/management/builtin-management-browser.ts';
import { paletteStylesheet, themePrepaintScript } from '../src/management/theme/assets.ts';
import { createThemeController } from '../src/management/theme/index.ts';

test('signed-out appearance is read-only and keeps changes in authenticated Settings', async () => {
  const origin = 'https://synthetic.test';
  const response = managementBrowserResponse(
    new Request(`${origin}/management`, {
      headers: {
        host: 'synthetic.test',
        'sec-fetch-site': 'none',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-dest': 'document',
      },
    }),
    origin,
  );
  assert.equal(response?.status, 200);
  const html = (await response?.text()) ?? '';
  assert.doesNotMatch(
    html,
    /appearance-(?:palette|mode)|data-(?:palette-option|settings-theme|theme-option)/u,
  );
  assert.match(html, /id="account-input"/u);
  assert.match(html, /id="password-input"/u);
  assert.match(html, /id="login-lang-en"/u);
  assert.ok(html.indexOf('/management-theme.js') < html.indexOf('/management.css'));
  assert.doesNotMatch(themePrepaintScript, /setItem|removeItem/u);

  const asset = (path: string, destination: 'script' | 'style') =>
    managementBrowserResponse(
      new Request(`${origin}${path}`, {
        headers: {
          host: 'synthetic.test',
          'sec-fetch-site': 'same-origin',
          'sec-fetch-mode': 'no-cors',
          'sec-fetch-dest': destination,
        },
      }),
      origin,
    );
  const script = asset('/management.js', 'script');
  assert.equal(script?.status, 200);
  const javascript = (await script?.text()) ?? '';
  assert.doesNotMatch(javascript, /appearance-(?:palette|mode)/u);
  // Validated appearance reads and authenticated Settings are still legitimate.
  assert.match(javascript, /iamrouter\.palette/u);
  assert.match(javascript, /data-palette-option/u);
  assert.match(javascript, /data-theme-option/u);

  const style = asset('/management.css', 'style');
  assert.equal(style?.status, 200);
  const css = (await style?.text()) ?? '';
  assert.doesNotMatch(css, /\.appearance-controls/u);
  assert.match(css, /\[data-palette="theorvane"\]/u);

  const prepaint = asset('/management-theme.js', 'script');
  assert.equal(prepaint?.status, 200);
  assert.equal(await prepaint?.text(), themePrepaintScript);
});

test('palette and mode persist independently and preserve legacy mode attributes', () => {
  const values = new Map<string, string>();
  const attrs = new Map<string, string>();
  const controller = createThemeController({
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    },
    documentElement: {
      setAttribute: (key, value) => {
        attrs.set(key, value);
      },
    },
  });
  assert.equal(controller.getPalette(), 'theorvane');
  for (const palette of [
    'theorvane',
    'catppuccin',
    'tokyo-night',
    'nord',
    'github',
    'gruvbox',
    'solarized',
  ] as const) {
    controller.setPalette(palette);
    for (const mode of ['light', 'dark'] as const) {
      controller.setPreference(mode);
      assert.equal(controller.getPalette(), palette);
      assert.equal(attrs.get('data-palette'), palette);
      assert.equal(attrs.get('data-theme'), mode);
      assert.equal(attrs.get('data-theme-mode'), mode);
    }
  }
  assert.equal(values.get('iamrouter.palette'), 'solarized');
  assert.equal(values.get('iamrouter.theme'), 'dark');
  assert.equal(
    createThemeController({
      storage: { getItem: (key) => values.get(key) ?? null, setItem() {} },
    }).getPalette(),
    'solarized',
  );
});

test('SSR, denied storage and invalid palette fail safely without changing mode', () => {
  const controller = createThemeController({
    prefersDark: true,
    storage: {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('denied');
      },
    },
  });
  assert.equal(controller.getPalette(), 'theorvane');
  controller.setPalette('catppuccin');
  assert.equal(controller.getResolved(), 'dark');
  controller.setPalette('invalid' as 'theorvane');
  assert.equal(controller.getPalette(), 'theorvane');
  const invalid = createThemeController({ storage: { getItem: () => '<script>', setItem() {} } });
  assert.equal(invalid.getPalette(), 'theorvane');
  assert.equal(invalid.getPreference(), 'system');
});

test('official anonymous artifact and unchanged 16-entry Handoff manifest are pinned', async () => {
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const entry = lock.packages['node_modules/@theorvane/design-system'];
  assert.equal(entry.version, '2.4.0');
  assert.equal(
    entry.resolved,
    'https://github.com/Theorvane/design-system/releases/download/v2.4.0/theorvane-design-system-2.4.0.tgz',
  );
  assert.equal(
    entry.integrity,
    'sha512-l/Dv2XoL7cguyM+qWllIKfUo2oVzvyEEq27MApD4f/sdi475vwCD1IfwD3VWogcZBPudRu2XHuAuXCTQgyb60A==',
  );
  const manifest = JSON.parse(
    await readFile(
      new URL('./fixtures/signal-magenta-v2-1246/brand-hashes.json', import.meta.url),
      'utf8',
    ),
  ) as { path: string; sha256: string }[];
  assert.equal(manifest.length, 16);
  for (const asset of manifest) {
    const bytes = await readFile(new URL(`../${asset.path}`, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), asset.sha256, asset.path);
  }
});

test('self-only prepaint tolerates denied storage and validates choices before CSS', () => {
  for (const denied of [false, true]) {
    const attributes = new Map<string, string>();
    runInNewContext(themePrepaintScript, {
      localStorage: {
        getItem(key: string) {
          if (denied) throw new Error('denied');
          return key === 'iamrouter.palette' ? 'invalid' : 'dark';
        },
      },
      document: {
        documentElement: {
          setAttribute: (key: string, value: string) => attributes.set(key, value),
          classList: { toggle() {} },
        },
      },
      matchMedia: () => ({ matches: false }),
    });
    assert.equal(attributes.get('data-palette'), 'theorvane');
    assert.equal(attributes.get('data-theme'), denied ? 'light' : 'dark');
  }
  assert.doesNotMatch(paletteStylesheet, /@import\s|url\(\s*["']?https?:/u);
  for (const id of [
    'theorvane',
    'catppuccin',
    'tokyo-night',
    'nord',
    'github',
    'gruvbox',
    'solarized',
  ])
    assert.ok(paletteStylesheet.includes(`[data-palette="${id}"]`));
});
