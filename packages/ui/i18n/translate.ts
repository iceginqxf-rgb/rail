/** Locale resolution and lookup without React, so the Claude Code sidebar can load it as is. */
import { en, type MessageKey, type Messages } from './locales/en';
import { zhCN } from './locales/zh-CN';
import { zhTW } from './locales/zh-TW';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { de } from './locales/de';
import { fr } from './locales/fr';
import { es } from './locales/es';
import { ptBR } from './locales/pt-BR';
import { ru } from './locales/ru';

export { en, type MessageKey, type Messages };

export const SUPPORTED_LOCALES = [
  'en',
  'zh-CN',
  'zh-TW',
  'ja',
  'ko',
  'de',
  'fr',
  'es',
  'pt-BR',
  'ru',
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export type UiLanguagePreference = 'auto' | SupportedLocale;

/** Native display name for each supported locale (used in the language picker). */
export const LOCALE_NATIVE_LABELS: Record<SupportedLocale, string> = {
  en: 'English',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  ja: '日本語',
  ko: '한국어',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  'pt-BR': 'Português (Brasil)',
  ru: 'Русский',
};

export const DICTIONARIES: Record<SupportedLocale, Messages> = {
  en,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
  ja,
  ko,
  de,
  fr,
  es,
  'pt-BR': ptBR,
  ru,
};

/**
 * Normalize a BCP-47 locale string to a supported locale.
 * Falls back to 'en' for unknown or empty values.
 */
export function resolveLocale(raw?: string | null): SupportedLocale {
  if (!raw || typeof raw !== 'string') return 'en';
  const lower = raw.trim().toLowerCase();
  if (!lower) return 'en';

  // zh variants
  if (lower.startsWith('zh')) {
    // Traditional Chinese: zh-hant, zh-hk, zh-mo, zh-tw
    if (
      lower.includes('hant') ||
      lower.includes('hk') ||
      lower.includes('mo') ||
      lower.includes('tw')
    ) {
      return 'zh-TW';
    }
    return 'zh-CN';
  }

  // Portuguese variants -> pt-BR
  if (lower.startsWith('pt')) return 'pt-BR';

  // Primary language prefix matching
  const primary = lower.split(/[-_]/)[0];
  if (primary === 'ja') return 'ja';
  if (primary === 'ko') return 'ko';
  if (primary === 'de') return 'de';
  if (primary === 'fr') return 'fr';
  if (primary === 'es') return 'es';
  if (primary === 'ru') return 'ru';

  return 'en';
}

/**
 * Resolve the effective UI locale from the user's language preference and the
 * raw host locale. When a concrete language is selected it wins outright
 * (also driving date/time formats via rawLocale); 'auto'/unset follows the
 * host/system locale with an 'en' fallback.
 */
export function resolveEffectiveLocale(
  preference: UiLanguagePreference | null | undefined,
  hostRawLocale: string
): { locale: SupportedLocale; rawLocale: string } {
  if (preference && preference !== 'auto') {
    const resolved = resolveLocale(preference);
    return { locale: resolved, rawLocale: resolved };
  }
  const fallbackRaw = hostRawLocale && hostRawLocale.trim() ? hostRawLocale : 'en';
  return { locale: resolveLocale(fallbackRaw), rawLocale: fallbackRaw };
}

export type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;

const VAR_RE = /\{\{(\w+)\}\}/g;

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(VAR_RE, (match, name) => {
    const val = vars[name];
    return val !== undefined ? String(val) : match;
  });
}

/**
 * Translate a message key for the given locale.
 * Falls back to English if the key is missing in the locale dictionary.
 * Supports {{var}} template interpolation.
 */
export function translate(
  locale: SupportedLocale,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const dict = DICTIONARIES[locale];
  let template = dict[key];
  if (template === undefined || template === '') {
    template = en[key];
  }
  return interpolate(template, vars);
}

/**
 * Format an ISO timestamp as a short time string using the host locale.
 * Returns empty string on invalid input.
 */
export function formatTimeShort(iso: string, rawLocale: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat(rawLocale, {
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '';
  }
}
