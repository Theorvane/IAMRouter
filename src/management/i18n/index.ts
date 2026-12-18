export {
  createI18n,
  DICTIONARIES,
  getBrowserI18n,
  type I18nController,
  interpolate,
  normalizeLocale,
  resolveLocale,
  translate,
  translateDynamicKey,
  translateErrorCode,
} from './core.ts';
export { en, type LocaleDictionary, type TranslationKey } from './en.ts';
export { ko } from './ko.ts';
export {
  DEFAULT_LOCALE,
  type I18nDocumentElement,
  type I18nNavigator,
  type I18nOptions,
  type I18nStorage,
  LOCALE_STORAGE_KEY,
  type Locale,
  type LocaleResolutionInput,
  SUPPORTED_LOCALES,
  type TranslationVars,
} from './types.ts';
