import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';

const ds = new URL('../src/management/shadcn/ds/', import.meta.url);
const shadcn = new URL('../src/management/shadcn/', import.meta.url);

/** Semantic tokens shared by the built-in console and the Radix design system (#1182). */
const sharedTokens: Readonly<Record<string, string>> = {
  '--ds-brand': '#773ed5',
  '--ds-brand-strong': '#5f2fb0',
  '--ds-brand-soft': '#f2ecfc',
  '--ds-ink': '#282331',
  '--ds-ink-muted': '#6e667b',
  '--ds-line': '#ddd5ea',
  '--ds-surface-stage': '#17141d',
  '--ds-surface-sunken': '#f6f3fa',
  '--ds-rule-card': '4px',
  '--ds-rule-head': '3px',
  '--ds-rule-callout': '6px',
};

function declares(css: string, token: string, value: string) {
  return new RegExp(`${token}:\\s*${value}\\s*[;}]`, 'iu').test(css);
}

test('built-in console and Radix design system declare the same semantic deck tokens', async () => {
  const tokens = await readFile(new URL('tokens.css', ds), 'utf8');
  for (const [token, value] of Object.entries(sharedTokens)) {
    assert.ok(declares(tokens, token, value), `ds/tokens.css must declare ${token}: ${value}`);
    assert.ok(
      declares(managementStylesheet, token, value),
      `built-in stylesheet must declare ${token}: ${value}`,
    );
  }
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
  assert.match(app, /<Tooltip\b/u);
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
  assert.match(overview, /<StatCard\b/u);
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
  assert.match(assets.stylesheet, /--ds-brand:\s*#773ed5/iu);
});
