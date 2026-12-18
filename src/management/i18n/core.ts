import { en, type LocaleDictionary, type TranslationKey } from './en.ts';
import { ko } from './ko.ts';
import {
  DEFAULT_LOCALE,
  type I18nDocumentElement,
  type I18nNavigator,
  type I18nOptions,
  type I18nStorage,
  LOCALE_STORAGE_KEY,
  type Locale,
  type LocaleResolutionInput,
  type TranslationVars,
} from './types.ts';

export const DICTIONARIES: Readonly<Record<Locale, LocaleDictionary>> = Object.freeze({
  en,
  ko,
});

export interface I18nController {
  getLocale(): Locale;
  setLocale(next: Locale): void;
  t(key: TranslationKey, vars?: TranslationVars): string;
  translateDynamic(key: string, fallback: string, vars?: TranslationVars): string;
  translateErrorCode(code: string | undefined): string | undefined;
  subscribe(listener: (locale: Locale) => void): () => void;
}

export function normalizeLocale(input: unknown): Locale | undefined {
  if (typeof input !== 'string') return undefined;
  const cleaned = input.trim().toLowerCase().replaceAll('_', '-');
  if (!cleaned) return undefined;
  if (cleaned === 'ko' || cleaned.startsWith('ko-')) return 'ko';
  if (cleaned === 'en' || cleaned.startsWith('en-')) return 'en';
  return undefined;
}

export function resolveLocale(input: LocaleResolutionInput = {}): Locale {
  const fromStored = normalizeLocale(input.stored);
  if (fromStored) return fromStored;
  if (Array.isArray(input.navigatorLanguages)) {
    for (const candidate of input.navigatorLanguages) {
      const normalized = normalizeLocale(candidate);
      if (normalized) return normalized;
    }
  }
  const fromNav = normalizeLocale(input.navigatorLanguage);
  if (fromNav) return fromNav;
  return DEFAULT_LOCALE;
}

export function interpolate(template: string, vars?: TranslationVars): string {
  if (!vars) return template;
  return template.replace(/\{\{(\w+)\}\}/gu, (match, key: string) =>
    Object.hasOwn(vars, key) ? String(vars[key]) : match,
  );
}

function getDictionary(locale: Locale): Readonly<Record<string, string>> {
  return Object.hasOwn(DICTIONARIES, locale)
    ? (DICTIONARIES[locale] as Readonly<Record<string, string>>)
    : (DICTIONARIES[DEFAULT_LOCALE] as Readonly<Record<string, string>>);
}

export function translate(locale: Locale, key: TranslationKey, vars?: TranslationVars): string {
  const dict = getDictionary(locale);
  const fallbackDict = DICTIONARIES[DEFAULT_LOCALE] as Readonly<Record<string, string>>;
  const template = Object.hasOwn(dict, key)
    ? dict[key]
    : Object.hasOwn(fallbackDict, key)
      ? fallbackDict[key]
      : String(key);
  return interpolate(template ?? String(key), vars);
}

export function translateDynamicKey(
  locale: Locale,
  key: string,
  fallback: string,
  vars?: TranslationVars,
): string {
  const dict = getDictionary(locale);
  const fallbackDict = DICTIONARIES[DEFAULT_LOCALE] as Readonly<Record<string, string>>;
  const template = Object.hasOwn(dict, key)
    ? dict[key]
    : Object.hasOwn(fallbackDict, key)
      ? fallbackDict[key]
      : fallback;
  return interpolate(template ?? fallback, vars);
}

export function translateErrorCode(locale: Locale, code: string | undefined): string | undefined {
  if (!code) return undefined;
  const key = `error.code.${code}`;
  const dict = getDictionary(locale);
  if (Object.hasOwn(dict, key)) {
    return dict[key];
  }
  return undefined;
}

function readStoredLocale(storage: I18nStorage | null | undefined): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredLocale(storage: I18nStorage | null | undefined, locale: Locale): void {
  if (!storage) return;
  try {
    storage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage quota or private-mode security errors.
  }
}

function applyLocaleToDocument(
  documentElement: I18nDocumentElement | null | undefined,
  locale: Locale,
): void {
  if (!documentElement) return;
  try {
    documentElement.lang = locale;
  } catch {
    // Ignore minimal non-DOM environments.
  }
}

export function createI18n(options: I18nOptions = {}): I18nController {
  const storage = options.storage;
  const nav = options.navigator;
  const docEl = options.documentElement;

  let locale: Locale =
    normalizeLocale(options.initialLocale) ??
    resolveLocale({
      stored: readStoredLocale(storage),
      navigatorLanguages: nav?.languages,
      navigatorLanguage: nav?.language,
    });

  applyLocaleToDocument(docEl, locale);

  const listeners = new Set<(next: Locale) => void>();

  return {
    getLocale: () => locale,
    setLocale(next: Locale) {
      const normalized = normalizeLocale(next) ?? DEFAULT_LOCALE;
      locale = normalized;
      writeStoredLocale(storage, normalized);
      applyLocaleToDocument(docEl, normalized);
      for (const listener of listeners) {
        listener(normalized);
      }
    },
    t(key, vars) {
      return translate(locale, key, vars);
    },
    translateDynamic(key, fallback, vars) {
      return translateDynamicKey(locale, key, fallback, vars);
    },
    translateErrorCode(code) {
      return translateErrorCode(locale, code);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let browserI18nSingleton: I18nController | undefined;

export function getBrowserI18n(): I18nController {
  if (browserI18nSingleton) return browserI18nSingleton;
  const g = globalThis as {
    readonly localStorage?: I18nStorage;
    readonly navigator?: I18nNavigator;
    readonly document?: { readonly documentElement?: I18nDocumentElement };
  };
  let storage: I18nStorage | undefined;
  try {
    storage = g.localStorage;
  } catch {
    storage = undefined;
  }
  browserI18nSingleton = createI18n({
    storage,
    navigator: g.navigator,
    documentElement: g.document?.documentElement,
  });
  return browserI18nSingleton;
}
