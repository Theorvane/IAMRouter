import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { buildManagementShadcnAssets } from '../scripts/build-management-shadcn.ts';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => {
    const value = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
}

function contrastRatio(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function readToken(block: string, token: string): string {
  const match = new RegExp(`${token}:\\s*(#[0-9a-f]{6})`, 'iu').exec(block);
  assert.ok(match?.[1], `missing token ${token}`);
  return match[1];
}

test('built-in management CSS removes 5px focus shadow and keeps crisp outline and forced-colors', () => {
  assert.doesNotMatch(
    managementStylesheet,
    /0\s+0\s+0\s+5px/u,
    'built-in stylesheet must not declare an opaque 5px focus box-shadow',
  );

  const focusRule = /:root body :focus-visible\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1];
  assert.ok(focusRule, 'built-in stylesheet must declare :root body :focus-visible');
  assert.match(focusRule, /outline:\s*2px solid var\(--tv-ring\);/u);
  assert.match(focusRule, /outline-offset:\s*(?:0|1px);/u);
  const focusShadows = [...focusRule.matchAll(/box-shadow:\s*([^;]+)/gu)].map((match) =>
    match[1]?.trim(),
  );
  assert.deepEqual(focusShadows, ['none']);

  const lightFocusBorder = /\.input:focus,\s*\.console \.input:focus\s*\{([^}]+)\}/u.exec(
    managementStylesheet,
  )?.[1];
  assert.ok(lightFocusBorder, 'built-in light field focus rule must exist');
  assert.match(lightFocusBorder, /border-color:\s*var\(--tv-fg-muted\);/u);

  const darkFocusBorder =
    /:root\[data-theme="dark"\] \.input:focus,\s*:root\[data-theme="dark"\] select\.input:focus,\s*:root\[data-theme="dark"\] textarea\.input:focus\s*\{([^}]+)\}/u.exec(
      managementStylesheet,
    )?.[1];
  assert.ok(darkFocusBorder, 'built-in dark field focus rule must exist');
  assert.match(darkFocusBorder, /border-color:\s*var\(--tv-fg-muted\);/u);

  assert.match(
    managementStylesheet,
    /@media\s*\(forced-colors:\s*active\)/u,
    'built-in stylesheet must preserve forced-colors rules',
  );
  assert.match(
    managementStylesheet,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?:focus-visible\s*\{[^}]*transition:\s*outline-color/u,
    'built-in stylesheet must preserve reduced-motion focus-visible transition',
  );

  const lightBlock = /:root\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1] ?? '';
  const darkBlock =
    /:root\[data-theme="dark"\]\s*\{([^}]+)\}/u.exec(managementStylesheet)?.[1] ?? '';
  for (const [mode, block] of [
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const) {
    const ring = readToken(block, '--tv-ring');
    const border = readToken(block, '--tv-fg-muted');
    for (const surfaceToken of ['--tv-surface', '--tv-bg', '--tv-surface-elevated']) {
      const surface = readToken(block, surfaceToken);
      assert.ok(
        contrastRatio(ring, surface) >= 3,
        `${mode} --tv-ring (${ring}) vs ${surfaceToken} (${surface}) must meet WCAG 2.2 AA 3:1`,
      );
    }
    assert.ok(
      contrastRatio(border, readToken(block, '--tv-surface')) >= 4.5,
      `${mode} calm neutral field border must meet 4.5:1 against surface`,
    );
  }
});

test('shadcn CSS source and compiled bundle remove 5px focus shadow and keep forced-colors', async () => {
  const globals = await readFile(
    new URL('../src/management/shadcn/styles/globals.css', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    globals,
    /0\s+0\s+0\s+5px/u,
    'globals.css must not declare an opaque 5px focus box-shadow',
  );

  const focusRule =
    /:root body :where\(button, a, input, select, textarea, \[tabindex\]\):focus-visible\s*\{([^}]+)\}/u.exec(
      globals,
    )?.[1];
  assert.ok(focusRule, 'globals.css must declare :focus-visible rule');
  assert.match(focusRule, /outline:\s*2px solid var\(--tv-ring\);/u);
  assert.match(focusRule, /outline-offset:\s*(?:0|1px);/u);
  assert.match(focusRule, /box-shadow:\s*none;/u);

  const fieldFocusRule = /:where\(input, textarea, select\):focus-visible\s*\{([^}]+)\}/u.exec(
    globals,
  )?.[1];
  assert.ok(fieldFocusRule, 'globals.css must declare field :focus-visible rule');
  assert.match(fieldFocusRule, /border-color:\s*var\(--input\);/u);

  const assets = await buildManagementShadcnAssets();
  assert.doesNotMatch(
    assets.stylesheet,
    /0\s+0\s+0\s+5px/u,
    'compiled shadcn stylesheet must not contain a 5px focus box-shadow',
  );
  assert.match(
    assets.stylesheet,
    /:focus-visible\{[^}]*outline:2px solid var\(--tv-ring\)[^}]*box-shadow:none/u,
    'compiled shadcn stylesheet must keep 2px var(--tv-ring) outline with box-shadow:none',
  );
  assert.match(
    assets.stylesheet,
    /@media\s*\(forced-colors:\s*active\)/u,
    'compiled shadcn stylesheet must preserve forced-colors rules',
  );
});

test('shadcn Input, Textarea, and Select drop dormant overlapping focus ring utilities', async () => {
  const inputSource = await readFile(
    new URL('../src/management/shadcn/ds/input.tsx', import.meta.url),
    'utf8',
  );
  const selectSource = await readFile(
    new URL('../src/management/shadcn/ds/select.tsx', import.meta.url),
    'utf8',
  );

  for (const [name, source] of [
    ['input.tsx', inputSource],
    ['select.tsx', selectSource],
  ] as const) {
    assert.doesNotMatch(
      source,
      /focus-visible:ring-/u,
      `${name} must not declare overlapping focus-visible:ring-* utilities`,
    );
    assert.doesNotMatch(
      source,
      /focus-visible:border-ring/u,
      `${name} must not declare dormant focus-visible:border-ring utility`,
    );
    assert.doesNotMatch(
      source,
      /\boutline-none\b/u,
      `${name} must not suppress focus outline with outline-none`,
    );
  }
  assert.match(
    selectSource,
    /fieldControl/u,
    'select.tsx must continue sharing fieldControl from input.tsx',
  );
  assert.match(
    inputSource,
    /aria-invalid:border-destructive/u,
    'input.tsx must preserve invalid field styling',
  );
});
