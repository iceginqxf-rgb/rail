import React, { createContext, useContext, useMemo } from 'react';
import { resolveLocale, translate, type MessageKey, type SupportedLocale } from './translate';

export * from './translate';

interface I18nContextValue {
  locale: SupportedLocale;
  rawLocale: string;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

interface I18nProviderProps {
  rawLocale: string;
  children: React.ReactNode;
}

export function I18nProvider({ rawLocale, children }: I18nProviderProps) {
  const locale = resolveLocale(rawLocale);
  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      rawLocale,
      t: (key, vars) => translate(locale, key, vars),
    }),
    [locale, rawLocale]
  );
  return React.createElement(I18nContext.Provider, { value }, children);
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    // Fallback to English if used outside provider
    return {
      locale: 'en',
      rawLocale: 'en',
      t: (key, vars) => translate('en', key, vars),
    };
  }
  return ctx;
}
