import { applyTheme, THEMES, type ThemeId } from '@theorvane/design-system/themes';

export type { ThemeId };
export { THEMES };

export const PALETTE_STORAGE_KEY = 'iamrouter.palette';
export function normalizePalette(value: unknown): ThemeId {
  return THEMES.find((theme) => theme.id === value)?.id ?? 'theorvane';
}

export const SUPPORTED_THEMES = ['system', 'light', 'dark'] as const;

export type ThemePreference = (typeof SUPPORTED_THEMES)[number];
export type ResolvedTheme = 'light' | 'dark';

export const DEFAULT_THEME: ThemePreference = 'system';
export const THEME_STORAGE_KEY = 'iamrouter.theme';

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ThemeDocumentElement {
  setAttribute(name: string, value: string): void;
  readonly classList?: {
    add?(token: string): void;
    remove?(token: string): void;
    toggle?(token: string, force?: boolean): unknown;
  };
}

export interface ThemeMediaQueryList {
  readonly matches: boolean;
  addEventListener?(type: 'change', listener: (event: { readonly matches: boolean }) => void): void;
  removeEventListener?(
    type: 'change',
    listener: (event: { readonly matches: boolean }) => void,
  ): void;
}

export interface ThemeState {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
}

export interface ThemeController {
  getPalette(): ThemeId;
  setPalette(next: ThemeId): void;
  getPreference(): ThemePreference;
  getResolved(): ResolvedTheme;
  setPreference(next: ThemePreference): void;
  subscribe(listener: (state: ThemeState) => void): () => void;
  dispose(): void;
}

export interface ThemeOptions {
  readonly initialPreference?: ThemePreference | undefined;
  readonly storage?: ThemeStorage | null | undefined;
  readonly documentElement?: ThemeDocumentElement | null | undefined;
  readonly matchMedia?: ((query: string) => ThemeMediaQueryList) | null | undefined;
  readonly prefersDark?: boolean | undefined;
}

export function normalizeTheme(value: unknown): ThemePreference | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim().toLowerCase();
  if (cleaned === 'system' || cleaned === 'light' || cleaned === 'dark') {
    return cleaned;
  }
  return undefined;
}

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return prefersDark ? 'dark' : 'light';
}

function readStoredTheme(storage: ThemeStorage | null | undefined): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredTheme(storage: ThemeStorage | null | undefined, value: ThemePreference): void {
  if (!storage) return;
  try {
    storage.setItem(THEME_STORAGE_KEY, value);
  } catch {
    // Ignore storage failures in restricted browsing contexts.
  }
}

function applyThemeToDocument(
  documentElement: ThemeDocumentElement | null | undefined,
  preference: ThemePreference,
  resolved: ResolvedTheme,
): void {
  if (!documentElement) return;
  try {
    documentElement.setAttribute('data-theme', resolved);
    documentElement.setAttribute('data-theme-preference', preference);
    const cl = documentElement.classList;
    if (cl) {
      if (typeof cl.toggle === 'function') {
        cl.toggle('dark', resolved === 'dark');
      } else if (resolved === 'dark' && typeof cl.add === 'function') {
        cl.add('dark');
      } else if (resolved === 'light' && typeof cl.remove === 'function') {
        cl.remove('dark');
      }
    }
  } catch {
    // Ignore minimal non-DOM environments.
  }
}

export function createThemeController(options: ThemeOptions = {}): ThemeController {
  const storage = options.storage;
  const docEl = options.documentElement;
  let palette: ThemeId = 'theorvane';
  try {
    palette = normalizePalette(storage?.getItem(PALETTE_STORAGE_KEY));
  } catch {}
  let mediaQuery: ThemeMediaQueryList | undefined;
  try {
    mediaQuery = options.matchMedia?.('(prefers-color-scheme: dark)');
  } catch {
    mediaQuery = undefined;
  }

  let prefersDark =
    options.prefersDark !== undefined ? options.prefersDark : Boolean(mediaQuery?.matches);

  const stored = normalizeTheme(readStoredTheme(storage));
  let preference: ThemePreference =
    normalizeTheme(options.initialPreference) ?? stored ?? DEFAULT_THEME;
  let resolved: ResolvedTheme = resolveTheme(preference, prefersDark);

  const apply = () => {
    if (docEl) {
      // Keep the established mode attribute for existing console selectors. Named
      // package selectors are mapped to data-palette by the server CSS bridge.
      applyTheme(
        {
          setAttribute: (name: string, value: string) =>
            docEl.setAttribute(name === 'data-theme' ? 'data-palette' : name, value),
          classList: {
            toggle: (token: string, force?: boolean) =>
              Boolean(docEl.classList?.toggle?.(token, force)),
          },
        } as unknown as NonNullable<Parameters<typeof applyTheme>[0]>,
        palette,
        resolved,
      );
    }
    applyThemeToDocument(docEl, preference, resolved);
  };
  apply();

  const listeners = new Set<(state: ThemeState) => void>();

  const notify = () => {
    const snapshot: ThemeState = { preference, resolved };
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  const handleMediaChange = (event: { readonly matches: boolean }) => {
    prefersDark = Boolean(event.matches);
    const nextResolved = resolveTheme(preference, prefersDark);
    if (nextResolved !== resolved) {
      resolved = nextResolved;
      apply();
      notify();
    }
  };

  if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', handleMediaChange);
  }

  return {
    getPalette: () => palette,
    setPalette(next: ThemeId) {
      palette = normalizePalette(next);
      try {
        storage?.setItem(PALETTE_STORAGE_KEY, palette);
      } catch {}
      apply();
      notify();
    },
    getPreference: () => preference,
    getResolved: () => resolved,
    setPreference(next: ThemePreference) {
      const normalized = normalizeTheme(next) ?? DEFAULT_THEME;
      const nextResolved = resolveTheme(normalized, prefersDark);
      preference = normalized;
      resolved = nextResolved;
      writeStoredTheme(storage, normalized);
      apply();
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      listeners.clear();
      if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
        mediaQuery.removeEventListener('change', handleMediaChange);
      }
    },
  };
}

let browserThemeSingleton: ThemeController | undefined;

export function getBrowserTheme(): ThemeController {
  if (browserThemeSingleton) return browserThemeSingleton;
  const g = globalThis as {
    readonly localStorage?: ThemeStorage;
    readonly document?: { readonly documentElement?: ThemeDocumentElement };
    readonly matchMedia?: (query: string) => ThemeMediaQueryList;
  };
  let storage: ThemeStorage | undefined;
  try {
    storage = g.localStorage;
  } catch {
    storage = undefined;
  }
  browserThemeSingleton = createThemeController({
    storage,
    documentElement: g.document?.documentElement,
    matchMedia: typeof g.matchMedia === 'function' ? g.matchMedia.bind(g) : undefined,
  });
  return browserThemeSingleton;
}
