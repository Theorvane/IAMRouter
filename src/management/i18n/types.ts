export const SUPPORTED_LOCALES = ['en', 'ko'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = 'en';

export const LOCALE_STORAGE_KEY = 'iamrouter.locale';

export type TranslationVars = Readonly<Record<string, string | number>>;

export interface I18nStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface I18nNavigator {
  readonly language?: string | undefined;
  readonly languages?: readonly string[] | undefined;
}

export interface I18nDocumentElement {
  lang: string;
}

export interface LocaleResolutionInput {
  readonly stored?: unknown;
  readonly navigatorLanguages?: readonly string[] | undefined;
  readonly navigatorLanguage?: unknown;
}

export interface I18nOptions {
  readonly initialLocale?: Locale | undefined;
  readonly storage?: I18nStorage | null | undefined;
  readonly navigator?: I18nNavigator | null | undefined;
  readonly documentElement?: I18nDocumentElement | null | undefined;
}
