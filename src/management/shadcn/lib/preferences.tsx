import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  createI18n,
  getBrowserI18n,
  type I18nController,
  type I18nDocumentElement,
  type I18nNavigator,
  type I18nStorage,
  type Locale,
  type TranslationKey,
  type TranslationVars,
} from '../../i18n/index.ts';
import {
  createThemeController,
  getBrowserTheme,
  type ResolvedTheme,
  type ThemeController,
  type ThemeDocumentElement,
  type ThemeId,
  type ThemeMediaQueryList,
  type ThemePreference,
  type ThemeStorage,
} from '../../theme/index.ts';

export interface PreferencesContextValue {
  readonly i18n: I18nController;
  readonly theme: ThemeController;
}

const defaultI18n = createI18n({ initialLocale: 'en' });
const defaultTheme = createThemeController({ initialPreference: 'system' });

const PreferencesContext = createContext<PreferencesContextValue>({
  i18n: defaultI18n,
  theme: defaultTheme,
});

function readBrowserGlobals(): {
  readonly storage: (I18nStorage & ThemeStorage) | undefined;
  readonly navigator: I18nNavigator | undefined;
  readonly documentElement: (I18nDocumentElement & ThemeDocumentElement) | undefined;
  readonly matchMedia: ((query: string) => ThemeMediaQueryList) | undefined;
} {
  const g = globalThis as {
    readonly localStorage?: I18nStorage & ThemeStorage;
    readonly navigator?: I18nNavigator;
    readonly document?: {
      readonly documentElement?: I18nDocumentElement & ThemeDocumentElement;
    };
    readonly matchMedia?: (query: string) => ThemeMediaQueryList;
  };
  let storage: (I18nStorage & ThemeStorage) | undefined;
  try {
    storage = g.localStorage;
  } catch {
    storage = undefined;
  }
  return {
    storage,
    navigator: g.navigator,
    documentElement: g.document?.documentElement,
    matchMedia: typeof g.matchMedia === 'function' ? g.matchMedia.bind(g) : undefined,
  };
}

export interface PreferencesProviderProps {
  readonly children: ReactNode;
  readonly i18n?: I18nController | undefined;
  readonly theme?: ThemeController | undefined;
  readonly initialLocale?: Locale | undefined;
  readonly initialTheme?: ThemePreference | undefined;
}

export function PreferencesProvider({
  children,
  i18n: injectedI18n,
  theme: injectedTheme,
  initialLocale,
  initialTheme,
}: PreferencesProviderProps) {
  const [fallbackI18n] = useState<I18nController>(() => {
    if (injectedI18n) return injectedI18n;
    if (initialLocale) {
      const env = readBrowserGlobals();
      return createI18n({
        initialLocale,
        storage: env.storage,
        navigator: env.navigator,
        documentElement: env.documentElement,
      });
    }
    return getBrowserI18n();
  });

  const [fallbackThemeState] = useState<{
    readonly controller: ThemeController;
    readonly owned: boolean;
  }>(() => {
    if (injectedTheme) return { controller: injectedTheme, owned: false };
    if (initialTheme) {
      const env = readBrowserGlobals();
      return {
        controller: createThemeController({
          initialPreference: initialTheme,
          storage: env.storage,
          documentElement: env.documentElement,
          matchMedia: env.matchMedia,
        }),
        owned: true,
      };
    }
    return { controller: getBrowserTheme(), owned: false };
  });

  useEffect(() => {
    if (!fallbackThemeState.owned) return;
    return () => {
      fallbackThemeState.controller.dispose();
    };
  }, [fallbackThemeState]);

  const activeI18n = injectedI18n ?? fallbackI18n;
  const activeTheme = injectedTheme ?? fallbackThemeState.controller;

  const value = useMemo<PreferencesContextValue>(
    () => ({ i18n: activeI18n, theme: activeTheme }),
    [activeI18n, activeTheme],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function useI18n(): {
  readonly locale: Locale;
  readonly setLocale: (next: Locale) => void;
  readonly t: (key: TranslationKey, vars?: TranslationVars) => string;
  readonly tDynamic: (key: string, fallback: string, vars?: TranslationVars) => string;
  readonly tError: (code: string | undefined, fallback: string) => string;
} {
  const { i18n } = useContext(PreferencesContext);
  const subscribe = useCallback((cb: () => void) => i18n.subscribe(cb), [i18n]);
  const getSnapshot = useCallback(() => i18n.getLocale(), [i18n]);
  const locale = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(
    () => ({
      locale,
      setLocale: (next: Locale) => i18n.setLocale(next),
      t: (key: TranslationKey, vars?: TranslationVars) => i18n.t(key, vars),
      tDynamic: (key: string, fallback: string, vars?: TranslationVars) =>
        i18n.translateDynamic(key, fallback, vars),
      tError: (code: string | undefined, fallback: string) =>
        i18n.translateErrorCode(code) ?? fallback,
    }),
    [i18n, locale],
  );
}

export function useTheme(): {
  readonly palette: ThemeId;
  readonly setPalette: (next: ThemeId) => void;
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  readonly setTheme: (next: ThemePreference) => void;
} {
  const { theme } = useContext(PreferencesContext);
  const subscribe = useCallback((cb: () => void) => theme.subscribe(cb), [theme]);
  const getSnapshot = useCallback(
    () => `${theme.getPreference()}:${theme.getResolved()}:${theme.getPalette()}`,
    [theme],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [preference, resolved, palette] = snapshot.split(':') as [
    ThemePreference,
    ResolvedTheme,
    ThemeId,
  ];
  return useMemo(
    () => ({
      palette,
      setPalette: (next: ThemeId) => theme.setPalette(next),
      preference,
      resolved,
      setTheme: (next: ThemePreference) => theme.setPreference(next),
    }),
    [theme, preference, resolved, palette],
  );
}
