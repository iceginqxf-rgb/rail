import {
  classifyGitHubError,
  isRetryableUserError,
  stripIpcErrorPrefix,
  type GitHubErrorCategory,
  type UserErrorContext
} from '../../../shared/error-messages'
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

/** Clock time of a rate-limit recovery, rounded up so the UI never promises it a minute early. */
export function formatRecoveryTime(retryAt: number, lang: ResolvedLanguage): string {
  const minute = 60_000
  return new Date(Math.ceil(retryAt / minute) * minute).toLocaleTimeString(lang, {
    hour: '2-digit',
    minute: '2-digit'
  })
}

const ERROR_KEY_BY_CONTEXT: Record<
  UserErrorContext,
  Partial<Record<GitHubErrorCategory, MessageKey>> & { default: MessageKey }
> = {
  workflow_check: {
    network: 'error.wfCheck.network',
    rate_limit: 'error.wfCheck.rateLimit',
    auth_expired: 'error.wfCheck.auth',
    permission: 'error.wfCheck.permission',
    not_found: 'error.wfCheck.notFound',
    server: 'error.wfCheck.server',
    default: 'error.wfCheck.unknown'
  },
  workflow_setup: {
    uncertain_write: 'error.uncertainWrite',
    network: 'error.wfSetup.network',
    workflow_scope: 'error.wfSetup.workflowScope',
    gh_cli: 'error.wfSetup.ghCli',
    auth_expired: 'error.wfSetup.auth',
    rate_limit: 'error.wfSetup.rateLimit',
    permission: 'error.wfSetup.permission',
    server: 'error.wfSetup.server',
    default: 'error.wfSetup.unknown'
  },
  account_sync: {
    uncertain_write: 'error.uncertainWrite',
    network: 'error.sync.network',
    rate_limit: 'error.sync.rateLimit',
    auth_expired: 'error.sync.auth',
    permission: 'error.sync.permission',
    server: 'error.sync.server',
    default: 'error.sync.unknown'
  },
  mutation: {
    uncertain_write: 'error.uncertainWrite',
    network: 'error.sync.network',
    rate_limit: 'error.sync.rateLimit',
    auth_expired: 'error.sync.auth',
    permission: 'error.sync.permission',
    server: 'error.sync.server',
    default: 'error.sync.unknown'
  }
}

export function resolveUserErrorMessageKey(
  raw: string | null | undefined,
  context: UserErrorContext
): MessageKey {
  const category = classifyGitHubError(raw)
  const map = ERROR_KEY_BY_CONTEXT[context]
  return map[category] ?? map.default
}

/** GitHub's own words say most about a refused merge; a rate limit is better told in ours. */
export function describeActionError(err: unknown, t: (key: MessageKey) => string): string {
  const raw = stripIpcErrorPrefix(err instanceof Error ? err.message : String(err))
  return classifyGitHubError(raw) === 'rate_limit' ? t('error.action.rateLimit') : raw
}

export { isRetryableUserError, MESSAGES, type MessageKey }
