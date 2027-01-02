import React, { useMemo, useState } from 'react'
import { RefreshCw, Search, X } from 'lucide-react'
import {
  listRemoteRepoOptions,
  pendingRemoteFromOption,
  type PendingRemoteRepo
} from '../../../shared/remote-repos'
import type { GitHubAccount, RepoSummary } from '../../../shared/types'
import { useI18n } from '../i18n'
import { AccountRepoLabel } from './AccountRepoLabel'

function repoKey(owner: string, repo: string): string {
  return `${owner}/${repo}`.trim().toLowerCase()
}

export interface RemotePickerLinkedRepo {
  nameWithOwner?: string
  owner?: string
  repo?: string
  accountLogin?: string
  github?: {
    owner?: string
    repo?: string
    accountLogin?: string
  }
}

interface LinkedRepoBinding {
  accounts: Set<string>
  legacy: boolean
}

function parseLinkedRepo(item: string | RemotePickerLinkedRepo): {
  key: string
  account: string | null
  legacy: boolean
} | null {
  if (typeof item === 'string') {
    const key = item.trim().toLowerCase()
    if (!/^[\w.-]+\/[\w.-]+$/.test(key)) return null
    return { key, account: null, legacy: true }
  }
  if (!item || typeof item !== 'object') return null
  let owner = (item.owner ?? item.github?.owner ?? '').trim()
  let repo = (item.repo ?? item.github?.repo ?? '').trim()
  if ((!owner || !repo) && item.nameWithOwner) {
    const [ownerPart, repoPart] = item.nameWithOwner.trim().split('/')
    owner = ownerPart?.trim() ?? ''
    repo = repoPart?.trim() ?? ''
  }
  if (!owner || !repo) return null
  const account = (item.accountLogin ?? item.github?.accountLogin ?? '').trim().toLowerCase()
  return { key: repoKey(owner, repo), account: account || null, legacy: false }
}

function uniquePending(items: PendingRemoteRepo[]): PendingRemoteRepo[] {
  const seen = new Set<string>()
  const out: PendingRemoteRepo[] = []
  for (const item of items) {
    const key = repoKey(item.owner, item.repo)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

export function RemoteRepoPicker({
  accounts,
  repos,
  repoLocalPaths,
  selected,
  onChange,
  linkedRepos = [],
  onRefresh,
  onOpenSettings,
  disabled = false
}: {
  accounts: ReadonlyArray<Pick<GitHubAccount, 'login' | 'avatarUrl' | 'enabled'>>
  repos: ReadonlyArray<RepoSummary>
  repoLocalPaths?: Record<string, string>
  selected: PendingRemoteRepo[]
  onChange: (next: PendingRemoteRepo[]) => void
  linkedRepos?: ReadonlyArray<string | RemotePickerLinkedRepo>
  onRefresh?: (login: string) => Promise<void>
  onOpenSettings?: () => void
  disabled?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const enabledAccounts = useMemo(
    () => accounts.filter((account) => account.enabled !== false && account.login.trim()),
    [accounts]
  )
  const options = useMemo(
    () => listRemoteRepoOptions({ repos, accounts, repoLocalPaths, query }),
    [repos, accounts, repoLocalPaths, query]
  )
  const linkedBindings = useMemo(() => {
    const map = new Map<string, LinkedRepoBinding>()
    for (const item of linkedRepos) {
      const parsed = parseLinkedRepo(item)
      if (!parsed) continue
      let binding = map.get(parsed.key)
      if (!binding) {
        binding = { accounts: new Set<string>(), legacy: false }
        map.set(parsed.key, binding)
      }
      if (parsed.account) binding.accounts.add(parsed.account)
      if (parsed.legacy) binding.legacy = true
    }
    return map
  }, [linkedRepos])
  const optionAccountsByRepo = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const option of options) {
      const key = repoKey(option.owner, option.repo)
      const accounts = map.get(key) ?? new Set<string>()
      accounts.add(option.accountLogin.trim().toLowerCase())
      map.set(key, accounts)
    }
    return map
  }, [options])
  const isOptionLinked = (option: (typeof options)[number]): boolean => {
    const key = repoKey(option.owner, option.repo)
    const binding = linkedBindings.get(key)
    if (!binding) return false
    const account = option.accountLogin.trim().toLowerCase()
    if (binding.accounts.has(account)) return true
    // Legacy string-only callers cannot say which account owns the link. Keep
    // the familiar locked row for a single account, but allow switching when
    // another enabled account also has the same repository.
    return binding.legacy && (optionAccountsByRepo.get(key)?.size ?? 0) <= 1
  }
  const selectedByKey = useMemo(() => {
    const map = new Map<string, PendingRemoteRepo>()
    for (const item of selected) {
      const key = repoKey(item.owner, item.repo)
      if (key && !map.has(key)) map.set(key, item)
    }
    return map
  }, [selected])
  const selectedUnique = useMemo(() => [...selectedByKey.values()], [selectedByKey])

  const refreshAll = async (): Promise<void> => {
    if (!onRefresh || disabled || refreshing) return
    setRefreshing(true)
    setRefreshError(null)
    try {
      for (const account of enabledAccounts) {
        await onRefresh(account.login)
      }
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : String(error))
    } finally {
      setRefreshing(false)
    }
  }

  const toggleOption = (option: (typeof options)[number]): void => {
    if (disabled) return
    const key = repoKey(option.owner, option.repo)
    if (isOptionLinked(option)) return
    const current = selectedByKey.get(key)
    if (current) {
      const sameAccount =
        (current.accountLogin ?? '').trim().toLowerCase() === option.accountLogin.trim().toLowerCase()
      const remaining = selected.filter((item) => repoKey(item.owner, item.repo) !== key)
      onChange(sameAccount ? uniquePending(remaining) : uniquePending([...remaining, pendingRemoteFromOption(option)]))
      return
    }
    onChange(uniquePending([...selected, pendingRemoteFromOption(option)]))
  }

  const removeSelected = (item: PendingRemoteRepo): void => {
    if (disabled) return
    const key = repoKey(item.owner, item.repo)
    onChange(uniquePending(selected.filter((candidate) => repoKey(candidate.owner, candidate.repo) !== key)))
  }

  return (
    <div className="space-y-2">
      {enabledAccounts.length === 0 ? (
        <div className="rounded-[8px] bg-[var(--bg-surface)] p-2.5 space-y-1.5">
          <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
            {t('createProject.remoteNoAccounts')}
          </p>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center h-[26px] px-2 rounded-[6px] bg-[var(--bg-elevated)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {t('createProject.remoteOpenSettings')}
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('createProject.remoteSearchPlaceholder')}
                aria-label={t('createProject.remoteSearchPlaceholder')}
                className="w-full h-[28px] pl-6 pr-2 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none text-[length:var(--fs-xs)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
            {onRefresh && (
              <button
                type="button"
                onClick={() => void refreshAll()}
                disabled={disabled || refreshing}
                title={t('createProject.remoteRefresh')}
                aria-label={t('createProject.remoteRefresh')}
                className="h-[28px] w-[28px] shrink-0 inline-flex items-center justify-center rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              </button>
            )}
          </div>

          {refreshError && (
            <div className="text-[length:var(--fs-xs)] text-red-500">{refreshError}</div>
          )}

          <div className="max-h-[150px] overflow-y-auto rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] divide-y divide-[var(--border-subtle)]">
            {options.length === 0 ? (
              <div className="px-3 py-3 text-center text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                {refreshing ? t('createProject.remoteLoading') : t('createProject.remoteEmpty')}
              </div>
            ) : (
              options.map((option) => {
                const key = repoKey(option.owner, option.repo)
                const linked = isOptionLinked(option)
                const current = selectedByKey.get(key)
                const checked = linked || Boolean(
                  current &&
                  (!current.accountLogin ||
                    current.accountLogin.trim().toLowerCase() === option.accountLogin.trim().toLowerCase())
                )
                return (
                  <label
                    key={`${option.accountLogin}:${key}`}
                    className={`flex items-center gap-2 px-2.5 py-1.5 text-[length:var(--fs-xs)] ${
                      disabled || linked ? 'opacity-70' : 'cursor-pointer hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled || linked}
                      onChange={() => toggleOption(option)}
                      className="accent-[var(--accent)] shrink-0"
                    />
                    <AccountRepoLabel
                      login={option.accountLogin}
                      avatarUrl={option.avatarUrl}
                      repoName={option.repo}
                      className="min-w-0 flex-1"
                    />
                    {option.isPrivate && (
                      <span className="shrink-0 text-[10px] px-1 py-[1px] rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                        {t('createProject.remotePrivate')}
                      </span>
                    )}
                    {option.localPath && (
                      <span className="shrink-0 text-[10px] px-1 py-[1px] rounded bg-[var(--accent-soft)] text-[var(--accent-text)]">
                        {t('createProject.remoteLocal')}
                      </span>
                    )}
                    {linked && (
                      <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                        {t('createProject.remoteAlreadyLinked')}
                      </span>
                    )}
                  </label>
                )
              })
            )}
          </div>
        </>
      )}

      {selectedUnique.length > 0 && (
        <div className="space-y-1">
          <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
            {t('createProject.remoteSelectedCount', { count: selectedUnique.length })}
          </div>
          <div className="flex flex-wrap gap-1">
            {selectedUnique.map((item) => (
              <span
                key={repoKey(item.owner, item.repo)}
                className="inline-flex items-center gap-1 h-[22px] pl-2 pr-1 rounded-full bg-[var(--bg-elevated)] text-[length:var(--fs-xs)] text-[var(--text-primary)]"
              >
                {item.owner}/{item.repo}
                <button
                  type="button"
                  onClick={() => removeSelected(item)}
                  disabled={disabled}
                  aria-label={t('common.remove')}
                  className="w-[16px] h-[16px] rounded-full inline-flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
