import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  createI18n,
  getBrowserI18n,
  type I18nController,
  type Locale,
  type TranslationKey,
  type TranslationVars,
} from '../../i18n/index.ts';
import {
  createThemeController,
  getBrowserTheme,
  type ResolvedTheme,
  type ThemeController,
  type ThemePreference,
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
    if (initialLocale) return createI18n({ initialLocale });
    return getBrowserI18n();
  });
  const [fallbackTheme] = useState<ThemeController>(() => {
    if (injectedTheme) return injectedTheme;
    if (initialTheme) return createThemeController({ initialPreference: initialTheme });
    return getBrowserTheme();
  });

  const activeI18n = injectedI18n ?? fallbackI18n;
  const activeTheme = injectedTheme ?? fallbackTheme;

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
  const locale = useSyncExternalStore(
    (cb) => i18n.subscribe(cb),
    () => i18n.getLocale(),
    () => i18n.getLocale(),
  );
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
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
  readonly setTheme: (next: ThemePreference) => void;
} {
  const { theme } = useContext(PreferencesContext);
  const snapshot = useSyncExternalStore(
    (cb) => theme.subscribe(cb),
    () => `${theme.getPreference()}:${theme.getResolved()}`,
    () => `${theme.getPreference()}:${theme.getResolved()}`,
  );
  const [preference, resolved] = snapshot.split(':') as [ThemePreference, ResolvedTheme];
  return useMemo(
    () => ({
      preference,
      resolved,
      setTheme: (next: ThemePreference) => theme.setPreference(next),
    }),
    [theme, preference, resolved],
  );
}
