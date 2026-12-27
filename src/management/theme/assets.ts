import { readFileSync } from 'node:fs';
import { THEMES } from '@theorvane/design-system/themes';

/** Flatten official package CSS at the server boundary; never serve registry URLs. */
function flatten(url: URL, seen: Set<string>): string {
  if (seen.has(url.href)) return '';
  seen.add(url.href);
  return readFileSync(url, 'utf8').replace(/@import\s+"([^"]+)";/gu, (_match, path: string) =>
    flatten(new URL(path, url), seen),
  );
}
const seen = new Set<string>();
export const paletteStylesheet = (
  flatten(new URL(import.meta.resolve('@theorvane/design-system/styles.css')), seen) +
  flatten(new URL(import.meta.resolve('@theorvane/design-system/themes/all.css')), seen)
).replace(
  /\[data-theme="(theorvane|catppuccin|tokyo-night|nord|github|gruvbox|solarized)"\]/gu,
  '[data-palette="$1"]',
);

/** Blocking, same-origin script runs before CSS; no inline code/CSP exception. */
export const themePrepaintScript = `(() => {
  const ids = ${JSON.stringify(THEMES.map((theme) => theme.id))};
  let palette = 'theorvane', preference = 'system';
  try {
    const p = localStorage.getItem('iamrouter.palette');
    if (ids.includes(p)) palette = p;
    const m = (localStorage.getItem('iamrouter.theme') || '').trim().toLowerCase();
    if (['light','dark','system'].includes(m)) preference = m;
  } catch {}
  let dark = false;
  try { dark = matchMedia('(prefers-color-scheme: dark)').matches; } catch {}
  const mode = preference === 'system' ? (dark ? 'dark' : 'light') : preference;
  const root = document.documentElement;
  root.setAttribute('data-palette', palette);
  root.setAttribute('data-theme', mode);
  root.setAttribute('data-theme-mode', mode);
  root.setAttribute('data-theme-preference', preference);
  root.classList.toggle('dark', mode === 'dark');
})();`;
