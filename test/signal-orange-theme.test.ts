import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';

test('dark SSO brand badge is separated from the late neutral badge override', () => {
  const rule = /:root\[data-theme="dark"\] \.badge-secure\s*\{([^}]+)\}/u.exec(
    managementStylesheet,
  )?.[1];
  assert.ok(rule, 'dedicated dark brand badge rule');
  assert.match(rule, /color: var\(--tv-accent-soft-fg\)/u);
  assert.match(rule, /background-color: var\(--tv-accent-soft\)/u);
  assert.match(
    managementStylesheet,
    /:root\[data-theme="dark"\] \.badge-muted\s*\{[^}]*color: var\(--tv-fg-muted\)/u,
  );
});

function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map((i) => {
      const value = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return (channels[0] ?? 0) * 0.2126 + (channels[1] ?? 0) * 0.7152 + (channels[2] ?? 0) * 0.0722;
  };
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('both consoles consume canonical Signal Magenta/Pink colours with accessible text pairs', async () => {
  const base = new URL('../src/management/shadcn/ds/', import.meta.url);
  const tokens = await readFile(new URL('tokens.css', base), 'utf8');
  const canonical = JSON.parse(await readFile(new URL('theorvane/tokens.json', base), 'utf8'));
  const kebab = (value: string) => value.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
  for (const css of [tokens, managementStylesheet]) {
    const light = /:root\s*\{([^}]+)\}/u.exec(css)?.[1] ?? '';
    const dark = /\[data-theme="dark"\]\s*\{([^}]+)\}/u.exec(css)?.[1] ?? '';
    for (const [mode, block] of [
      ['light', light],
      ['dark', dark],
    ] as const) {
      const raw = canonical.semantic[mode] as Record<string, { $value: { hex: string } }>;
      const palette = Object.fromEntries(
        Object.entries(raw).map(([key, token]) => [key, token.$value.hex]),
      );
      for (const [key, value] of Object.entries(palette)) {
        assert.ok(block.includes(`--tv-${kebab(key)}: ${value.toLowerCase()};`), `${mode} ${key}`);
      }
      for (const [fg, bg] of [
        ['fg', 'bg'],
        ['fgMuted', 'surface'],
        ['accentFg', 'accent'],
        ['accentFg', 'accentHover'],
        ['accentSoftFg', 'accentSoft'],
        ['accent', 'surface'],
        ['success', 'surface'],
        ['warning', 'surface'],
        ['danger', 'surface'],
      ] as const) {
        assert.ok(contrast(palette[fg] ?? '', palette[bg] ?? '') >= 4.5, `${mode} ${fg}/${bg}`);
      }
      assert.ok(contrast(palette.ring ?? '', palette.surface ?? '') >= 3, `${mode} focus ring`);
      for (const surface of ['bg', 'surface', 'surfaceElevated', 'accentSoft']) {
        assert.ok(
          contrast(palette.accent ?? '', palette[surface] ?? '') >= 4.5,
          `${mode} strong focus/selection boundary on ${surface}`,
        );
      }
      assert.ok(
        contrast(palette.fgMuted ?? '', palette.surface ?? '') >= 4.5,
        `${mode} input boundary`,
      );
      for (const status of ['success', 'warning', 'danger', 'info'] as const) {
        const softToken = new RegExp(`--ds-${status}-soft:\\s*([^;]+)`, 'iu').exec(block)?.[1];
        const ref = /var\((--tv-[\w-]+)\)/u.exec(softToken ?? '')?.[1];
        const soft = ref
          ? new RegExp(`${ref}:\\s*(#[0-9a-f]{6})`, 'iu').exec(block)?.[1]
          : softToken;
        assert.ok(soft, `${mode} ${status} soft surface must exist`);
        assert.ok(
          contrast(palette[status] ?? '', soft) >= (mode === 'light' ? 4.7 : 4.5),
          `${mode} ${status} text must contrast with its actual soft surface`,
        );
      }
    }
    assert.doesNotMatch(css, /#773ed5|#a772f8|#5f2fb0|#8b5cf6/iu);
  }
});

test('approved v2 accent and status pairs replace the superseded orange palette', async () => {
  const css = await readFile(
    new URL('../src/management/shadcn/ds/tokens.css', import.meta.url),
    'utf8',
  );
  for (const source of [css, managementStylesheet]) {
    for (const value of [
      '#c8135b',
      '#b00f50',
      '#ea1c6f',
      '#ff4d94',
      '#ff6ea8',
      '#ff8ab8',
      '#2a121d',
      '#fff0f6',
      '#157038',
      '#eefbf3',
      '#9a4a06',
      '#fef6e7',
    ])
      assert.ok(source.includes(value), value);
    assert.doesNotMatch(source, /#c6381f|#b2301a|#ff6a4d|#f24e32/iu);
  }
});
