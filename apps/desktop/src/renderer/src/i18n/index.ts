import { useCallback } from 'react'
import { useRailStore } from '../store/useRailStore'
import {
  LANGUAGE_PREF_KEY,
  MESSAGES,
  describeActionError,
  formatRecoveryTime,
  isRetryableUserError,
  loadLanguagePreference,
  resolveLanguage,
  resolveUserErrorMessageKey,
  saveLanguagePreference,
  translate,
  type LanguagePreference,
  type MessageKey,
  type ResolvedLanguage
} from './core'

export {
  LANGUAGE_PREF_KEY,
  MESSAGES,
  describeActionError,
  formatRecoveryTime,
  isRetryableUserError,
  loadLanguagePreference,
  resolveLanguage,
  resolveUserErrorMessageKey,
  saveLanguagePreference,
  translate,
  type LanguagePreference,
  type MessageKey,
  type ResolvedLanguage
}

export function useI18n() {
  const language = useRailStore((s) => s.language)
  const setLanguage = useRailStore((s) => s.setLanguage)
  const resolvedLanguage = resolveLanguage(language)
  const isZh = resolvedLanguage === 'zh-CN'

  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>): string =>
      translate(resolvedLanguage, key, vars),
    [resolvedLanguage]
  )

  return {
    language,
    resolvedLanguage,
    isZh,
    setLanguage,
    t
  }
}
