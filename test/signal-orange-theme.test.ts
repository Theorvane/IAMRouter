import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { managementStylesheet } from '../src/management/builtin-management-css.ts';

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

test('both consoles consume canonical Signal Orange colours with accessible text pairs', async () => {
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
      const palette = canonical.semantic[mode] as Record<string, string>;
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
      for (const status of ['success', 'warning'] as const) {
        const soft = new RegExp(`--ds-${status}-soft:\\s*(#[0-9a-f]{6})`, 'iu').exec(block)?.[1];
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
