import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';

const ds = new URL('../src/management/shadcn/ds/', import.meta.url);
const shadcn = new URL('../src/management/shadcn/', import.meta.url);

/** Neutral white/zinc + Signal Magenta/Pink accent colour tokens shared by built-in console and Radix design system (#1182, #1186). */
const sharedTokens: Readonly<Record<string, string>> = {
  '--ds-brand': 'var(--tv-accent)',
  '--ds-brand-strong': 'var(--tv-accent-hover)',
  '--ds-brand-soft': 'var(--tv-accent-soft)',
  '--ds-ink': 'var(--tv-fg)',
  '--ds-ink-muted': 'var(--tv-fg-muted)',
  '--ds-line': 'var(--tv-border)',
  '--ds-surface-stage': 'var(--tv-obsidian-925)',
  '--ds-surface-sunken': 'var(--tv-bg)',
  '--ds-surface-track': 'var(--tv-surface-elevated)',
};

function declares(css: string, token: string, value: string) {
  return css.includes(`${token}: ${value};`);
}

test('built-in console and Radix design system declare the same Theorvane colour tokens', async () => {
  const tokens = await readFile(new URL('tokens.css', ds), 'utf8');
  for (const [token, value] of Object.entries(sharedTokens)) {
    assert.ok(declares(tokens, token, value), `ds/tokens.css must declare ${token}: ${value}`);
    assert.ok(
      declares(managementStylesheet, token, value),
      `built-in stylesheet must declare ${token}: ${value}`,
    );
  }
});

test('only colours are themed: component geometry stays the shadcn/ui and console default', async () => {
  const tokens = await readFile(new URL('tokens.css', ds), 'utf8');
  const globals = await readFile(new URL('styles/globals.css', shadcn), 'utf8');
  assert.match(globals, /--radius:\s*0\.625rem;/u, 'shadcn radius must stay the stock 0.625rem');
  assert.match(globals, /--radius-lg:\s*var\(--radius\);/u);
  for (const css of [tokens, managementStylesheet]) {
    assert.doesNotMatch(css, /--ds-(rule|radius|shadow|text|tracking)-?/u, 'only colour tokens');
    assert.doesNotMatch(css, /border-radius:\s*0\s*!important/u);
  }
  assert.match(managementStylesheet, /--radius-card:\s*12px;/u);
  assert.match(managementStylesheet, /--radius-input:\s*8px;/u);
  for (const file of await readdir(ds)) {
    if (!file.endsWith('.tsx')) continue;
    const source = await readFile(new URL(file, ds), 'utf8');
    assert.doesNotMatch(
      source,
      /--ds-rule|--ds-tracking|text-(display|heading|eyebrow|title)\b/u,
      file,
    );
  }
  for (const file of ['button.tsx', 'card.tsx', 'input.tsx', 'dialog.tsx', 'tabs.tsx']) {
    const source = await readFile(new URL(file, ds), 'utf8');
    assert.match(source, /\brounded-(md|lg|xl)\b/u, `${file} keeps stock rounded geometry`);
  }
});

test('type and surface hierarchy separates titles, figures, body and captions', async () => {
  const read = (name: string) => readFile(new URL(name, ds), 'utf8');
  assert.match(
    await read('page-header.tsx'),
    /<h1 className="[^"]*\bfont-bold\b[^"]*\btracking-tight\b/u,
  );
  assert.match(await read('card.tsx'), /'text-base leading-snug font-semibold/u);
  assert.match(await read('stat-card.tsx'), /font-bold[^"]*tabular-nums/u);
  assert.match(await read('table.tsx'), /text-xs font-semibold tracking-wide[^']*uppercase/u);
  const globals = await readFile(new URL('styles/globals.css', shadcn), 'utf8');
  assert.match(globals, /word-break:\s*keep-all;/u);
  const app = await readFile(new URL('App.tsx', shadcn), 'utf8');
  assert.match(app, /flex min-w-0 flex-1 flex-col bg-sunken/u, 'canvas is set apart from cards');
  assert.match(
    managementStylesheet,
    /\.console-main \{\s*background-color: var\(--ds-surface-sunken\);/u,
  );
  assert.match(managementStylesheet, /\.dash-kpi-value \{\s*font-family: var\(--font-sans\);/u);
});

test('design system wraps Radix primitives into accessible components', async () => {
  const index = await readFile(new URL('index.ts', ds), 'utf8');
  for (const name of [
    'Button',
    'Card',
    'StatCard',
    'Badge',
    'Callout',
    'Table',
    'Tabs',
    'Input',
    'Textarea',
    'Select',
    'Field',
    'Switch',
    'Checkbox',
    'Dialog',
    'DropdownMenu',
    'Popover',
    'Tooltip',
    'Separator',
    'SegmentedControl',
    'SideNav',
    'PageHeader',
  ])
    assert.match(index, new RegExp(`\\b${name}\\b`, 'u'), `ds/index.ts must export ${name}`);

  const radixBacked: Readonly<Record<string, string>> = {
    'dialog.tsx': 'Dialog',
    'dropdown-menu.tsx': 'DropdownMenu',
    'popover.tsx': 'Popover',
    'tooltip.tsx': 'Tooltip',
    'switch.tsx': 'Switch',
    'checkbox.tsx': 'Checkbox',
    'tabs.tsx': 'Tabs',
    'separator.tsx': 'Separator',
    'field.tsx': 'Label',
    'segmented-control.tsx': 'ToggleGroup',
  };
  for (const [file, primitive] of Object.entries(radixBacked)) {
    const source = await readFile(new URL(file, ds), 'utf8');
    assert.match(
      source,
      new RegExp(`import \\{[^}]*\\b${primitive} as \\w+Primitive\\b[^}]*\\} from 'radix-ui'`, 'u'),
      `${file} must wrap the Radix ${primitive} primitive`,
    );
  }
});

test('console views are built on the design system, not legacy UI or hard-coded colours', async () => {
  const files = [
    new URL('App.tsx', shadcn),
    ...(await readdir(new URL('views/', shadcn)))
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => new URL(`views/${name}`, shadcn)),
    ...(await readdir(new URL('components/', shadcn)))
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => new URL(`components/${name}`, shadcn)),
  ];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /components\/ui\//u, `${file.pathname} must import from ds/`);
    assert.doesNotMatch(
      source,
      /-\[#[0-9a-f]{3,8}\]/iu,
      `${file.pathname} must use semantic token utilities, not hex colours`,
    );
  }
  const app = await readFile(new URL('App.tsx', shadcn), 'utf8');
  assert.match(app, /<SideNav\b/u);
  assert.match(app, /<DropdownMenu\b/u);
  assert.match(app, /<TooltipProvider\b/u);
  for (const view of [
    'OverviewView',
    'ModelsView',
    'RoutingView',
    'HistoryView',
    'TokensView',
    'IamView',
    'AccountView',
  ]) {
    const source = await readFile(new URL(`views/${view}.tsx`, shadcn), 'utf8');
    assert.match(source, /<PageHeader\b/u, `${view} must use the design-system PageHeader`);
  }
  const overview = await readFile(new URL('views/OverviewView.tsx', shadcn), 'utf8');
  assert.match(overview, /<OverviewKpiStrip\b/u);
  assert.match(overview, /<UsageQuotaHeroCard\b/u);
  assert.match(overview, /<OverviewPulseCards\b/u);
  const hero = await readFile(new URL('components/UsageQuotaHeroCard.tsx', shadcn), 'utf8');
  assert.match(hero, /<Card\b/u, 'hero card uses the design-system Card');
  const iam = await readFile(new URL('views/IamView.tsx', shadcn), 'utf8');
  assert.match(iam, /<Dialog\b/u);
  assert.match(iam, /<SegmentedControl\b/u);
  assert.doesNotMatch(iam, /<select\b|<textarea\b/u, 'IamView must use ds Select and Textarea');
});

test('compiled workspace bundle keeps strict CSP: no injected style elements', async () => {
  const assets = await buildManagementShadcnAssets();
  // Radix modal layers use react-remove-scroll, whose helpers inject a <style> element that
  // style-src 'self' blocks. The design system aliases them to a class-based scroll lock, so
  // the originals' signatures (`styleSheet`, `data-scroll-locked`) must not be bundled.
  assert.ok(!assets.javascript.includes('styleSheet'), 'react-style-singleton must be aliased');
  assert.ok(
    !assets.javascript.includes('data-scroll-locked'),
    'react-remove-scroll-bar must be aliased',
  );
  assert.ok(assets.javascript.includes('ds-scroll-locked'), 'bundle must use the CSP scroll lock');
  assert.match(assets.stylesheet, /\.ds-scroll-locked\{/u);
  assert.match(assets.stylesheet, /--ds-brand:\s*var\(--tv-accent\)/iu);
});

test('review 6404480614: swatches, selects and dark-mode contrast stay readable', async () => {
  const view = (name: string) => readFile(new URL(`views/${name}`, shadcn), 'utf8');
  const hero = await readFile(new URL('components/UsageQuotaHeroCard.tsx', shadcn), 'utf8');
  assert.doesNotMatch(hero, /\bsize-2-xs\b/u, 'provider swatch class must not collapse');
  assert.match(hero, /size-2 shrink-0 rounded-xs/u, 'provider swatch keeps a 2x2 size');

  const iam = await view('IamView.tsx');
  for (const match of iam.matchAll(/<Select\b[^>]*?className="([^"]*)"/gsu)) {
    assert.doesNotMatch(
      match[1] ?? '',
      /(^|\s)px-\d/u,
      `Select must keep right chevron clearance (pr-9): ${match[1]}`,
    );
  }
  for (const id of ['new-pol-tpl', 'sim-principal']) {
    const wrapper = new RegExp(
      `\\[&>\\[data-slot=native-select-wrapper\\]\\]:w-full[\\s\\S]{0,400}id="${id}"`,
      'u',
    );
    assert.match(iam, wrapper, `${id} select wrapper must span the full width`);
  }
  assert.doesNotMatch(iam, /bg-white[^"]*hover:bg-brand-soft[^"]*dark:text-ink-inverse/u);
  assert.match(
    iam,
    /bg-white[^"]*text-stage[^"]*hover:bg-white\/90/u,
    'save stays readable on hover',
  );
  assert.match(
    iam,
    /setResetConfirm\(''\);\s*setResetNotice\(null\);\s*\}\s*\}\}/u,
    'dismiss clears notice',
  );

  const tokens = await view('TokensView.tsx');
  assert.doesNotMatch(
    tokens,
    /bg-stage[^"]*text-ink-inverse/u,
    'secret must not use ink-inverse on stage',
  );
  assert.match(tokens, /bg-stage[^"]*text-white/u);

  for (const file of ['button.tsx', 'badge.tsx']) {
    const source = await readFile(new URL(file, ds), 'utf8');
    assert.doesNotMatch(
      source,
      /bg-destructive text-white/u,
      `${file} destructive must use its token`,
    );
    assert.match(source, /bg-destructive text-destructive-foreground/u);
  }

  for (const name of ['SettingsView.tsx']) {
    const source = await view(name);
    assert.match(source, /<PageHeader\b/u, `${name} must use PageHeader`);
    assert.doesNotMatch(source, /<h1\b/u, `${name} must not hand-roll its h1`);
  }
  assert.doesNotMatch(
    await readFile(new URL('../playground-css.ts', shadcn), 'utf8'),
    /#[0-9a-f]{3,8}\b/iu,
  );

  const sub = /\.v4-pubbar-sub\s*\{[^}]*color:\s*([^;]+);/u.exec(managementStylesheet);
  assert.ok(sub, '.v4-pubbar-sub must declare a colour');
  assert.notEqual(sub[1]?.trim(), '#b9a8d6', 'pubbar caption must contrast with the brand bar');
});

/** Max channel spread of a #rrggbb colour: 0 is a pure grey. */
function chroma(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return Math.max(r ?? 0, g ?? 0, b ?? 0) - Math.min(r ?? 0, g ?? 0, b ?? 0);
}

function darkValue(css: string, token: string): string {
  const block =
    /(?:\.dark,\s*\[data-theme="dark"\]|:root\[data-theme="dark"\])\s*\{([^}]*)\}/u.exec(css);
  assert.ok(block, 'dark theme block must exist');
  const value = new RegExp(`${token}:\\s*([^;]+)`, 'iu').exec(block[1] ?? '');
  assert.ok(value, `dark theme must declare ${token}`);
  const result = value[1] ?? '';
  const alias = /var\((--[\w-]+)\)/u.exec(result)?.[1];
  if (!alias) return result;
  if (alias === '--tv-obsidian-925') return '#141416';
  return darkValue(css, alias);
}

function lightValue(css: string, token: string): string {
  const block = /:root\s*\{([^}]*)\}/u.exec(css);
  assert.ok(block, 'light :root theme block must exist');
  const value = new RegExp(`${token}:\\s*([^;]+)`, 'iu').exec(block[1] ?? '');
  assert.ok(value, `light theme must declare ${token}`);
  const result = value[1] ?? '';
  const alias = /var\((--[\w-]+)\)/u.exec(result)?.[1];
  return alias ? lightValue(css, alias) : result;
}

test('light and dark modes use canonical neutrals with Signal Magenta/Pink highlights', async () => {
  const tokens = await readFile(new URL('tokens.css', ds), 'utf8');
  const neutral = [
    '--ds-ink',
    '--ds-ink-muted',
    '--ds-surface',
    '--ds-surface-stage',
    '--ds-surface-sunken',
    '--ds-surface-rail',
    '--ds-surface-track',
    '--ds-line',
    '--ds-line-strong',
  ];
  for (const css of [tokens, managementStylesheet]) {
    for (const token of neutral) {
      const light = lightValue(css, token);
      assert.ok(chroma(light) <= 16, `light ${token} must be a neutral white/grey, got ${light}`);
      const dark = darkValue(css, token);
      assert.ok(chroma(dark) <= 16, `dark ${token} must be a neutral grey, got ${dark}`);
    }
    assert.ok(
      chroma(lightValue(css, '--ds-brand')) > 100,
      'light brand stays the Signal Magenta/Pink accent',
    );
    assert.ok(
      chroma(darkValue(css, '--ds-brand')) > 100,
      'dark brand stays the Signal Magenta/Pink accent',
    );
  }
});

test('sidebar and login controls use soft brand selection and stock rounded corners', async () => {
  const globals = await readFile(new URL('styles/globals.css', shadcn), 'utf8');
  const dark = /\.dark,\s*\[data-theme="dark"\]\s*\{([^}]*)\}/u.exec(globals);
  assert.ok(dark, 'globals.css must have a dark block');
  assert.match(dark[1] ?? '', /--accent:\s*var\(--ds-surface-track\)/u, 'dark accent is neutral');

  const activeDark =
    /:root\[data-theme="dark"\] \.console-nav-btn\[aria-current="page"\]\s*\{[^}]*background-color:\s*(var\(--tv-accent-soft\))/iu.exec(
      managementStylesheet,
    );
  assert.ok(activeDark, 'dark active nav background must be declared');
  assert.equal(activeDark[1], 'var(--tv-accent-soft)');
  assert.doesNotMatch(
    managementStylesheet,
    /\.console-nav-group,[^{]*\{\s*color:\s*var\(--ds-brand\)/u,
    'sidebar group headings are muted, not brand brand',
  );

  assert.match(managementStylesheet, /--radius-panel:\s*10px;/u, 'login panel uses rounded-lg');
  assert.match(
    managementStylesheet,
    /\.tick\s*\{[^}]*display:\s*none;/u,
    'square corner ticks are hidden',
  );
});

test('console chrome shows core content only: no decorative session or route chips', async () => {
  const html = await readFile(
    new URL('../src/management/builtin-management-browser.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(html, /id="status-bar"/u, 'no status footer');
  assert.doesNotMatch(html, /class="route-pill"/u, 'no login route chip');
  assert.doesNotMatch(html, /Remember: This is a sensitive system/u);
  assert.doesNotMatch(html, /standard-secure-badge-text/u);

  const dashboard = await readFile(
    new URL('../src/management/builtin-management-dashboard.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(dashboard, /'console-identity'/u, 'no session/auth chips in the topbar');
  assert.doesNotMatch(dashboard, /text\('span', 'route-pill'/u, 'no route chip next to the title');

  const app = await readFile(new URL('App.tsx', shadcn), 'utf8');
  assert.doesNotMatch(
    app,
    /shell\.deepLinkTooltip|shell\.adminConsole/u,
    'no route or console badges',
  );
});

test('login follows the theme: light canvas in light mode, dark before the script runs', () => {
  const hex = lightValue(managementStylesheet, '--bg-canvas');
  const luminance = Number.parseInt(hex.slice(1, 3), 16) + Number.parseInt(hex.slice(3, 5), 16);
  assert.ok(luminance > 400, `light login canvas must be light, got ${hex}`);

  const media = managementStylesheet.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(media > 0, 'system dark must apply before /management.js sets data-theme');
  const fallback = managementStylesheet.slice(media);
  assert.match(fallback, /:root:not\(\[data-theme\]\)\s*\{[^}]*--tv-bg:\s*#111114/u);
  assert.match(fallback, /--bg-canvas:\s*var\(--tv-bg\)/u);
  assert.match(fallback, /:root:not\(\[data-theme\]\) \.input/u);
});

test('login emblem: the mark sits directly on the card in both themes', () => {
  const emblem = /\n\.emblem\s*\{([^}]*)\}/u.exec(managementStylesheet)?.[1] ?? '';
  assert.match(emblem, /width:\s*36px;/u);
  assert.doesNotMatch(
    emblem,
    /background|border|overflow/u,
    'the themed mark needs no tile, ring or clipping',
  );
  const svg = /\n\.emblem svg\s*\{([^}]*)\}/u.exec(managementStylesheet)?.[1] ?? '';
  assert.match(svg, /width:\s*100%;/u);
  assert.match(svg, /height:\s*100%;/u);
});

test('built-in dark theme leaves no light-only surface behind', () => {
  const start = managementStylesheet.indexOf('/* ---------- High-contrast Dark Theme');
  const end = managementStylesheet.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(start > 0 && end > start, 'dark section and system fallback must exist');
  const base = managementStylesheet.slice(0, start);
  const dark = managementStylesheet.slice(start, end);
  const darkSelectors = new Set<string>();
  for (const rule of dark.matchAll(/([^{}]+)\{[^}]*\}/gu))
    for (const sel of (rule[1] ?? '').split(','))
      darkSelectors.add(sel.trim().replace(':root[data-theme="dark"] ', ''));
  // Verified in headless Chrome: broader dark rules already give these a dark surface,
  // or (selected tab dot) the light fill sits on the brand pill by design.
  const coveredElsewhere = new Set([
    '.tab-btn[aria-selected="true"] .tab-dot',
    '.console .btn-secondary',
    '.console .btn-secondary:hover:not(:disabled)',
    '.console .inline-switch-btn',
    '.console .inline-switch-btn:hover:not(:disabled)',
    '.console .inline-switch-btn.is-danger',
    '.console .input',
    '.console .badge-muted',
    '.dash-progress',
    '.dash-progress::-webkit-progress-bar',
    '.v4-cmp.is-deny',
    '.v4-cmp.is-allow',
    '.v4-pkl-row.is-attached',
    '.v4-pubbar .btn-primary',
    '.v4-pubbar .btn-primary:hover:not(:disabled)',
  ]);
  const missing: string[] = [];
  for (const rule of base.matchAll(/([^{}]+)\{([^}]*)\}/gu)) {
    const bg = /background(?:-color)?:\s*(#[0-9a-f]{3,6}|white)\b/iu.exec(rule[2] ?? '')?.[1];
    if (!bg) continue;
    const hex = bg.toLowerCase() === 'white' || bg.length === 4 ? '#ffffff' : bg;
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    if (0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0) <= 200) continue;
    for (const raw of (rule[1] ?? '').replace(/\/\*[\s\S]*?\*\//gu, '').split(',')) {
      const sel = raw.trim();
      if (!sel || sel.startsWith(':root') || sel === 'html' || sel === 'body') continue;
      if (!darkSelectors.has(sel) && !coveredElsewhere.has(sel)) missing.push(sel);
    }
  }
  assert.deepEqual(missing, [], 'light surfaces without a dark rule');
});
