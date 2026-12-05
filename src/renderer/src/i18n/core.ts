import { MESSAGES, type MessageKey } from './messages'

export type LanguagePreference = 'system' | 'zh-CN' | 'en-US'
export type ResolvedLanguage = 'zh-CN' | 'en-US'

export const LANGUAGE_PREF_KEY = 'rail.language.v1'

export function loadLanguagePreference(): LanguagePreference {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LANGUAGE_PREF_KEY) : null
    if (raw === 'zh-CN' || raw === 'en-US' || raw === 'system') return raw
    return 'system'
  } catch {
    return 'system'
  }
}

export function saveLanguagePreference(pref: LanguagePreference): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(LANGUAGE_PREF_KEY, pref)
  } catch {
    // ignore storage errors
  }
}

export function resolveLanguage(
  pref: LanguagePreference,
  navigatorLang?: string
): ResolvedLanguage {
  if (pref === 'zh-CN' || pref === 'en-US') return pref
  const raw =
    navigatorLang ??
    (typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US')
  return raw.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
}

export function translate(
  lang: ResolvedLanguage,
  key: MessageKey,
  vars?: Record<string, string | number>
): string {
  const entry = MESSAGES[key]
  let text: string = lang === 'zh-CN' ? entry.zh : entry.en
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

export { MESSAGES, type MessageKey }
