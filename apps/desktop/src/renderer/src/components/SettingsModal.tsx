import React, { useEffect, useState } from 'react'
import {
  FolderGit2,
  FolderOpen,
  GitBranch,
  Lock,
  Palette,
  Plus,
  Plug,
  RefreshCw,
  Terminal,
  Trash2,
  Unlock,
  Users,
  X
} from 'lucide-react'
import {
  compressHomePath,
  DISPATCH_AGENT_SPECS,
  DISPATCH_TERMINAL_SPECS,
  makeWorktreeKey,
  normalizeRepoKey
} from '../../../shared/agent-dispatch'
import { isCompletedStatus } from '../../../shared/helpers'
import type {
  DispatchAgentCliId,
  DispatchTerminalId,
  FontSizePreference,
  GhShimStatus,
  RailSkillStatus,
  ThemePreference
} from '../../../shared/types'
import { formatRecoveryTime, resolveUserErrorMessageKey, useI18n, type LanguagePreference } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { HostPluginsSection } from './HostPluginsSection'
import { WorkerCliSection } from './WorkerCliSection'
import { ApiUsageSection } from './ApiUsageSection'

type SettingsTab = 'hosts' | 'appearance' | 'accounts' | 'repos' | 'dispatch'

export function SettingsModal({
  compact = false
}: {
  compact?: boolean
}): React.ReactElement | null {
  const {
    snapshot,
    settingsOpen,
    setSettingsOpen,
    setAccountEnabled,
    setAccountTemplate,
    setProjectDefaultRepo,
    addPatAccount,
    removeAccount,
    setTheme,
    setFontSize,
    dispatchEnv,
    loadDispatchEnv,
    pickAndBindLocalRepo,
    setRepoLocalPath,
    setDispatchPrefs,
    worktreeStatusByKey,
    refreshWorktreeStatuses,
    setWorktreeLock,
    removeWorktree,
    cleanupCompletedWorktrees,
    openWorktreePath,
    showToast
  } = useRailStore()

  const { language, resolvedLanguage, setLanguage, t } = useI18n()

  const [activeTab, setActiveTab] = useState<SettingsTab>('hosts')
  const [patInput, setPatInput] = useState('')
  const [patError, setPatError] = useState<string | null>(null)
  const [addingPat, setAddingPat] = useState(false)
  const [ghShimStatus, setGhShimStatus] = useState<GhShimStatus | null>(null)
  const [ghShimBusy, setGhShimBusy] = useState(false)
  const [railSkillStatus, setRailSkillStatus] = useState<RailSkillStatus | null>(null)
  const [railSkillBusy, setRailSkillBusy] = useState(false)
  const [wtForceByKey, setWtForceByKey] = useState<
    Record<string, { dirtyCount: number; aheadCount: number; isLocked: boolean }>
  >({})
  const [wtErrorByKey, setWtErrorByKey] = useState<Record<string, string>>({})
  const [wtBusyKey, setWtBusyKey] = useState<string | null>(null)
  const [batchCleaningWt, setBatchCleaningWt] = useState(false)

  useEffect(() => {
    if (!settingsOpen) return
    let cancelled = false
    void window.rail
      .getGhShimStatus()
      .then((st) => {
        if (!cancelled) setGhShimStatus(st)
      })
      .catch(() => {
        // ignore if unsupported
      })
    void window.rail
      .getRailSkillStatus()
      .then((st) => {
        if (!cancelled) setRailSkillStatus(st)
      })
      .catch(() => {
        // ignore if unsupported
      })
    void loadDispatchEnv().catch(() => {
      if (!cancelled) showToast(t('settings.workerFailed'), 'waiting')
    })
    return () => {
      cancelled = true
    }
  }, [settingsOpen, loadDispatchEnv, showToast, t])

  useEffect(() => {
    if (settingsOpen) void refreshWorktreeStatuses()
  }, [settingsOpen, snapshot?.worktrees, refreshWorktreeStatuses])

  if (!settingsOpen || !snapshot) return null

  const handleInstallGhShim = async (): Promise<void> => {
    setGhShimBusy(true)
    try {
      const next = await window.rail.installGhShim()
      setGhShimStatus(next)
    } finally {
      setGhShimBusy(false)
    }
  }

  const handleUninstallGhShim = async (): Promise<void> => {
    setGhShimBusy(true)
    try {
      const next = await window.rail.uninstallGhShim()
      setGhShimStatus(next)
    } finally {
      setGhShimBusy(false)
    }
  }

  const handleSyncRailSkill = async (): Promise<void> => {
    setRailSkillBusy(true)
    try {
      const next = await window.rail.syncRailSkill()
      setRailSkillStatus(next)
      if (!next.error) {
        showToast(t('toast.railSkillSynced'))
      }
    } finally {
      setRailSkillBusy(false)
    }
  }

  const handleUninstallRailSkill = async (): Promise<void> => {
    setRailSkillBusy(true)
    try {
      const next = await window.rail.uninstallRailSkill()
      setRailSkillStatus(next)
      if (!next.error) {
        showToast(t('toast.railSkillUninstalled'))
      }
    } finally {
      setRailSkillBusy(false)
    }
  }

  const { accounts, projects, repos, settings, syncStatus } = snapshot

  const handleAddPat = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!patInput.trim()) return
    setAddingPat(true)
    setPatError(null)
    try {
      await addPatAccount(patInput.trim())
      setPatInput('')
    } catch (err) {
      setPatError(err instanceof Error ? err.message : String(err))
    } finally {
      setAddingPat(false)
    }
  }

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'hosts', label: t('settings.tabHosts'), icon: <Plug className="w-3.5 h-3.5" /> },
    { id: 'dispatch', label: t('settings.tabDispatch'), icon: <Terminal className="w-3.5 h-3.5" /> },
    { id: 'accounts', label: t('settings.tabAccounts'), icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'repos', label: t('settings.tabRepos'), icon: <FolderGit2 className="w-3.5 h-3.5" /> },
    { id: 'appearance', label: t('settings.tabAppearance'), icon: <Palette className="w-3.5 h-3.5" /> }
  ]

  return (
    <div
      className={`fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center ${
        compact ? 'p-2.5' : 'p-4'
      }`}
      onClick={() => setSettingsOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={
          compact
            ? 'w-full max-w-full h-[min(86vh,620px)] flex flex-col rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] overflow-hidden'
            : 'w-full max-w-[740px] h-[520px] flex rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] overflow-hidden'
        }
      >
        {compact ? (
          /* Compact top header + navigation */
          <div className="shrink-0 bg-[var(--bg-shell)] border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5 space-y-2.5 select-none">
            <div className="flex items-center justify-between">
              <span className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">
                {t('settings.title')}
              </span>
              <button
                onClick={() => setSettingsOpen(false)}
                className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                title={t('settings.closeTitle')}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-5 gap-1 p-0.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              {navItems.map((item) => {
                const active = activeTab === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`py-1 rounded-[6px] flex flex-col items-center justify-center gap-1 text-[length:var(--fs-xs)] font-medium transition-colors truncate ${
                      active
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    <span className="max-w-full truncate" title={item.label}>{t(`settings.short.${item.id}`)}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          /* Desktop Left Navigation Rail */
          <aside className="w-[176px] shrink-0 bg-[var(--bg-shell)] p-3 border-r border-[var(--border-subtle)] flex flex-col select-none">
            <div className="px-2.5 py-1.5 mb-2 text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">
              {t('settings.title')}
            </div>
            <nav className="space-y-1">
              {navItems.map((item) => {
                const active = activeTab === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full h-[32px] px-2.5 rounded-[7px] flex items-center gap-2 text-[length:var(--fs-ui)] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span
                      className={active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'}
                    >
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </nav>
          </aside>
        )}

        {/* Detail Pane */}
        <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg-canvas)] overflow-hidden">
          {!compact && (
            <div className="flex justify-end px-5 pt-4">
              <button
                onClick={() => setSettingsOpen(false)}
                className="w-[28px] h-[28px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                title={t('settings.closeTitle')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div key={activeTab} className={`flex-1 overflow-y-auto ${compact ? 'px-4 py-4' : 'px-7 pb-7'}`}>
            {activeTab === 'hosts' && <HostPluginsSection navigate={setActiveTab} />}
            {activeTab === 'appearance' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.appearanceTitle')}
                </h2>
                <p
                  className={`text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  {t('settings.appearanceDesc')}
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2.5'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.themeTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.themeDesc')}
                      </div>
                    </div>
                    <div
                      className={`grid grid-cols-3 gap-1 p-1 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
                        compact ? 'w-full' : 'w-[216px] shrink-0'
                      }`}
                    >
                      {(
                        [
                          { id: 'system', label: t('settings.themeSystem') },
                          { id: 'light', label: t('settings.themeLight') },
                          { id: 'dark', label: t('settings.themeDark') }
                        ] as Array<{ id: ThemePreference; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setTheme(opt.id)}
                          className={`py-1 rounded-[6px] text-[length:var(--fs-meta)] font-medium transition-colors ${
                            settings.theme === opt.id
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2.5'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.langTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.langDesc')}
                      </div>
                    </div>
                    <div
                      className={`grid grid-cols-3 gap-1 p-1 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
                        compact ? 'w-full' : 'w-[216px] shrink-0'
                      }`}
                    >
                      {(
                        [
                          { id: 'system', label: t('settings.langSystem') },
                          { id: 'zh-CN', label: '中文' },
                          { id: 'en-US', label: 'English' }
                        ] as Array<{ id: LanguagePreference; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => setLanguage(opt.id)}
                          className={`py-1 rounded-[6px] text-[length:var(--fs-meta)] font-medium transition-colors ${
                            language === opt.id
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2.5'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.densityTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.densityDesc')}
                      </div>
                    </div>
                    <div
                      className={`grid grid-cols-3 gap-1 p-1 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
                        compact ? 'w-full' : 'w-[216px] shrink-0'
                      }`}
                    >
                      {(
                        [
                          { id: 'sm', label: t('settings.densitySm') },
                          { id: 'md', label: t('settings.densityMd') },
                          { id: 'lg', label: t('settings.densityLg') }
                        ] as Array<{ id: FontSizePreference; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setFontSize(opt.id)}
                          className={`py-1 rounded-[6px] text-[length:var(--fs-meta)] font-medium transition-colors ${
                            settings.fontSize === opt.id
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {ghShimStatus?.supported && (
                    <div
                      className={`py-3.5 flex ${
                        compact
                          ? 'flex-col items-stretch gap-2.5'
                          : 'py-4 items-center justify-between gap-4'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                          {t('settings.ghShimTitle')}
                        </div>
                        <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                          {t('settings.ghShimDesc')}
                        </div>
                        {ghShimStatus.installed && (
                          <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] mt-1 font-mono truncate">
                            {t('settings.ghShimHint', { path: ghShimStatus.shimPath })}
                          </div>
                        )}
                        {ghShimStatus.error && (
                          <div className="text-[length:var(--fs-xs)] text-red-500 mt-1">{ghShimStatus.error}</div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {!ghShimStatus.realGhPath ? (
                          <span className="px-1.5 py-[2px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10.5px] font-medium text-[var(--text-muted)]">
                            {t('settings.ghShimNoGh')}
                          </span>
                        ) : ghShimStatus.installed &&
                          ghShimStatus.upToDate &&
                          ghShimStatus.shellConfigured ? (
                          <>
                            <span className="px-1.5 py-[2px] rounded-[5px] bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[10.5px] font-medium">
                              {t('settings.ghShimActive')}
                            </span>
                            <button
                              type="button"
                              disabled={ghShimBusy}
                              onClick={() => void handleUninstallGhShim()}
                              className="h-[28px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] disabled:opacity-50 transition-colors"
                            >
                              {t('settings.ghShimDisable')}
                            </button>
                          </>
                        ) : ghShimStatus.installed ? (
                          <>
                            <button
                              type="button"
                              disabled={ghShimBusy}
                              onClick={() => void handleInstallGhShim()}
                              className="h-[28px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-50 transition-colors"
                            >
                              {t('settings.ghShimUpdate')}
                            </button>
                            <button
                              type="button"
                              disabled={ghShimBusy}
                              onClick={() => void handleUninstallGhShim()}
                              className="h-[28px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] disabled:opacity-50 transition-colors"
                            >
                              {t('settings.ghShimDisable')}
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={ghShimBusy}
                            onClick={() => void handleInstallGhShim()}
                            className="h-[28px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-50 transition-colors"
                          >
                            {t('settings.ghShimEnable')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'accounts' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.accountsTitle')}
                </h2>
                <p
                  className={`text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  {t('settings.accountsDesc')}
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  <ApiUsageSection key={JSON.stringify(accounts.filter(a => a.enabled).map(a => a.login))} />
                  {accounts.map((acc) => {
                    const accProjects = projects.filter((p) => p.accountLogin === acc.login)
                    const rateLimit = syncStatus.rateLimits.find((r) => r.login === acc.login)
                    return (
                      <div key={acc.login} className="py-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={acc.enabled}
                              onChange={(e) => void setAccountEnabled(acc.login, e.target.checked)}
                              className="accent-[var(--accent)] w-3.5 h-3.5 shrink-0"
                            />
                            {acc.avatarUrl && (
                              <img
                                src={acc.avatarUrl}
                                alt=""
                                className="w-5 h-5 rounded-full shrink-0"
                              />
                            )}
                            <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                              {acc.login}
                            </span>
                            <span className="text-[10.5px] font-medium px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0 leading-tight">
                              {acc.source === 'gh' ? 'gh CLI' : 'PAT'}
                            </span>
                          </label>

                          {acc.source === 'pat' && (
                            <button
                              onClick={() => void removeAccount(acc.login)}
                              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] shrink-0"
                              title={t('settings.removePatTooltip')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        {rateLimit ? (
                          <div className="flex items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)] bg-[var(--bg-surface)] px-2.5 py-1.5 rounded-[6px]">
                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-progress)] shrink-0" />
                            <span>
                              {t('settings.rateLimited', {
                                time: formatRecoveryTime(rateLimit.retryAt, resolvedLanguage)
                              })}
                            </span>
                          </div>
                        ) : (
                          acc.syncError && (
                            <div className="text-[length:var(--fs-xs)] text-red-500 bg-red-500/8 px-2.5 py-1.5 rounded-[6px]">
                              {t('settings.syncErrorPrefix', {
                                msg: t(resolveUserErrorMessageKey(acc.syncError, 'account_sync'))
                              })}
                            </div>
                          )
                        )}

                        <div
                          className={`flex ${
                            compact
                              ? 'flex-col items-stretch gap-1.5'
                              : 'items-center justify-between gap-4 pl-6'
                          }`}
                        >
                          <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                            {t('settings.templateLabel')}
                          </span>
                          <select
                            value={acc.templateProjectId ?? ''}
                            onChange={(e) =>
                              void setAccountTemplate(acc.login, e.target.value || null)
                            }
                            className={`h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                              compact ? 'w-full' : 'w-[240px]'
                            }`}
                          >
                            <option value="">{t('settings.defaultColumns')}</option>
                            {accProjects.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.title} (#{p.number})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )
                  })}
                </div>

                <form
                  onSubmit={(e) => void handleAddPat(e)}
                  className="pt-4 mt-2 border-t border-[var(--border-subtle)] flex items-center gap-2"
                >
                  <input
                    type="password"
                    value={patInput}
                    onChange={(e) => setPatInput(e.target.value)}
                    placeholder={t('settings.patPlaceholder')}
                    className="flex-1 min-w-0 h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--border-strong)]"
                  />
                  <button
                    type="submit"
                    disabled={addingPat || !patInput.trim()}
                    className="inline-flex items-center gap-1 h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('settings.addPatBtn')}</span>
                  </button>
                </form>
                {patError && <div className="text-[length:var(--fs-xs)] text-red-500 mt-2">{patError}</div>}
              </div>
            )}

            {activeTab === 'repos' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.reposTitle')}
                </h2>
                <p
                  className={`text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  {t('settings.reposDesc')}
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  {projects.map((proj) => {
                    const accRepos = repos.filter((r) => r.accountLogin === proj.accountLogin)
                    const boundLocalPath = proj.defaultRepoNameWithOwner
                      ? snapshot.repoLocalPaths?.[normalizeRepoKey(proj.defaultRepoNameWithOwner)] ??
                        null
                      : null
                    return (
                      <div key={proj.id} className="py-3.5 space-y-2">
                        <div
                          className={`flex ${
                            compact
                              ? 'flex-col items-stretch gap-2'
                              : 'items-center justify-between gap-4'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                              {proj.title}
                            </div>
                            <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] mt-0.5">
                              {proj.accountLogin}
                            </div>
                          </div>
                          <select
                            value={proj.defaultRepoId ?? ''}
                            onChange={(e) => {
                              const r = accRepos.find((item) => item.id === e.target.value)
                              void setProjectDefaultRepo(
                                proj.id,
                                r?.id ?? null,
                                r?.nameWithOwner ?? null
                              )
                            }}
                            className={`h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                              compact ? 'w-full' : 'w-[228px] shrink-0'
                            }`}
                          >
                            <option value="">{t('settings.unboundRepo')}</option>
                            {accRepos.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.nameWithOwner}
                              </option>
                            ))}
                          </select>
                        </div>

                        {proj.defaultRepoNameWithOwner && (
                          <div
                            className={`flex ${
                              compact
                                ? 'flex-col items-stretch gap-1.5'
                                : 'items-center justify-between gap-3'
                            }`}
                          >
                            <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] shrink-0">
                              {t('settings.reposLocalLabel')}
                            </span>
                            <div className="flex items-center gap-1.5 min-w-0">
                              {boundLocalPath ? (
                                <>
                                  <span
                                    className="text-[length:var(--fs-xs)] font-mono text-[var(--text-secondary)] truncate"
                                    title={boundLocalPath}
                                  >
                                    {boundLocalPath}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!proj.defaultRepoNameWithOwner) return
                                      void pickAndBindLocalRepo(proj.defaultRepoNameWithOwner).then(
                                        (res) => {
                                          if (!res.canceled && res.validation?.repoRoot) {
                                            showToast(
                                              t('toast.repoBound', {
                                                path: compressHomePath(res.validation.repoRoot)
                                              })
                                            )
                                          }
                                        }
                                      )
                                    }}
                                    className="h-[24px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)] shrink-0"
                                  >
                                    {t('dispatch.changeDirBtn')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!proj.defaultRepoNameWithOwner) return
                                      void setRepoLocalPath(proj.defaultRepoNameWithOwner, null)
                                    }}
                                    className="p-1 rounded text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] shrink-0"
                                    title={t('properties.clearLocalDir')}
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!proj.defaultRepoNameWithOwner) return
                                    void pickAndBindLocalRepo(proj.defaultRepoNameWithOwner).then(
                                      (res) => {
                                        if (!res.canceled && res.validation?.repoRoot) {
                                          showToast(
                                            t('toast.repoBound', {
                                              path: compressHomePath(res.validation.repoRoot)
                                            })
                                          )
                                        }
                                      }
                                    )
                                  }}
                                  className="inline-flex items-center gap-1 h-[24px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
                                >
                                  <FolderOpen className="w-3 h-3 text-[var(--text-muted)]" />
                                  <span>{t('settings.reposBindBtn')}</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            {activeTab === 'dispatch' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.dispatchTitle')}
                </h2>
                <p
                  className={`text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  {t('settings.dispatchDesc')}
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.defaultAgentTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.defaultAgentDesc')}
                      </div>
                    </div>
                    <select
                      value={settings.preferredAgentCli ?? ''}
                      onChange={(e) => {
                        const v = e.target.value
                        void setDispatchPrefs({
                          preferredAgentCli: v ? (v as DispatchAgentCliId) : null
                        })
                      }}
                      className={`h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                        compact ? 'w-full' : 'w-[180px] shrink-0'
                      }`}
                    >
                      <option value="">{t('settings.autoDetectOption')}</option>
                      {(dispatchEnv?.agents ?? DISPATCH_AGENT_SPECS.map((s) => ({
                        id: s.id,
                        label: s.label,
                        installed: false
                      }))).map((ag) => (
                        <option key={ag.id} value={ag.id}>
                          {ag.label}
                          {ag.installed ? ' ✓' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.defaultTerminalTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.defaultTerminalDesc')}
                      </div>
                    </div>
                    <select
                      value={settings.preferredTerminal ?? ''}
                      onChange={(e) => {
                        const v = e.target.value
                        void setDispatchPrefs({
                          preferredTerminal: v ? (v as DispatchTerminalId) : null
                        })
                      }}
                      className={`h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                        compact ? 'w-full' : 'w-[180px] shrink-0'
                      }`}
                    >
                      <option value="">{t('settings.autoDetectOption')}</option>
                      {(dispatchEnv?.terminals ?? DISPATCH_TERMINAL_SPECS.map((s) => ({
                        id: s.id,
                        label: s.label,
                        installed: false
                      }))).map((tm) => (
                        <option key={tm.id} value={tm.id}>
                          {tm.label}
                          {tm.installed ? ' ✓' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2.5'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('settings.autoCleanupTitle')}
                      </div>
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                        {t('settings.autoCleanupDesc')}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.autoCleanupWorktrees}
                      onClick={() =>
                        void setDispatchPrefs({
                          autoCleanupWorktrees: !settings.autoCleanupWorktrees
                        })
                      }
                      className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full transition-colors ${
                        settings.autoCleanupWorktrees
                          ? 'bg-[var(--accent)]'
                          : 'bg-[var(--border-strong)]'
                      }`}
                    >
                      <span
                        className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-xs transition-transform ${
                          settings.autoCleanupWorktrees ? 'translate-x-[18px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </button>
                  </div>

                  <WorkerCliSection refresh={async () => {
                    try {
                      await loadDispatchEnv(true)
                      setRailSkillStatus(await window.rail.getRailSkillStatus())
                    } catch {
                      showToast(t('settings.workerFailed'), 'waiting')
                    }
                  }} />

                  {railSkillStatus?.supported && (
                    <div
                      className={`py-3.5 flex ${
                        compact
                          ? 'flex-col items-stretch gap-2.5'
                          : 'py-4 items-center justify-between gap-4'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                          {t('settings.railSkillTitle')}
                        </div>
                        <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
                          {t('settings.railSkillDesc')}
                        </div>
                        {railSkillStatus.targets.length > 0 && (
                          <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] mt-1 truncate">
                            {t('settings.railSkillTargetsHint', {
                              linked: railSkillStatus.targets.filter((tg) => tg.linked).length,
                              total: railSkillStatus.targets.length,
                              targets: railSkillStatus.targets
                                .filter((tg) => tg.linked)
                                .map((tg) => tg.label)
                                .join(' · ') || '—'
                            })}
                          </div>
                        )}
                        {railSkillStatus.error && (
                          <div className="text-[length:var(--fs-xs)] text-red-500 mt-1">
                            {railSkillStatus.error}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {railSkillStatus.upToDate ? (
                          <>
                            <span className="px-1.5 py-[2px] rounded-[5px] bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 text-[10.5px] font-medium">
                              {t('settings.railSkillSyncedBadge')}
                            </span>
                            {railSkillStatus.targets.some((tg) => tg.managed) && (
                              <button
                                type="button"
                                disabled={railSkillBusy}
                                onClick={() => void handleUninstallRailSkill()}
                                className="h-[28px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] disabled:opacity-50 transition-colors"
                              >
                                {t('settings.railSkillUninstallBtn')}
                              </button>
                            )}
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={railSkillBusy || !railSkillStatus.bundledAvailable}
                              onClick={() => void handleSyncRailSkill()}
                              className="h-[28px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-50 transition-colors"
                            >
                              {railSkillBusy
                                ? t('settings.railSkillWorking')
                                : railSkillStatus.installed
                                  ? t('settings.railSkillUpdateBtn')
                                  : t('settings.railSkillSyncBtn')}
                            </button>
                            {railSkillStatus.targets.some((tg) => tg.managed) && (
                              <button
                                type="button"
                                disabled={railSkillBusy}
                                onClick={() => void handleUninstallRailSkill()}
                                className="h-[28px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] disabled:opacity-50 transition-colors"
                              >
                                {t('settings.railSkillUninstallBtn')}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Active Isolated Worktrees */}
                {(() => {
                  const completedKeys = new Set<string>()
                  const completedIssueIds = new Set<string>()
                  for (const iss of snapshot.issues) {
                    if (iss.state === 'CLOSED' || isCompletedStatus(iss.statusName)) {
                      completedKeys.add(makeWorktreeKey(iss.repoNameWithOwner, iss.number))
                      completedIssueIds.add(iss.issueId)
                    }
                  }
                  const isWtCompleted = (wt: (typeof snapshot.worktrees)[number]): boolean =>
                    completedKeys.has(makeWorktreeKey(wt.repoNameWithOwner, wt.issueNumber)) ||
                    completedIssueIds.has(wt.issueId)
                  const sortedWorktrees = [...(snapshot.worktrees ?? [])].sort((a, b) => {
                    const aKey = makeWorktreeKey(a.repoNameWithOwner, a.issueNumber)
                    const bKey = makeWorktreeKey(b.repoNameWithOwner, b.issueNumber)
                    const aDone =
                      isWtCompleted(a) || (worktreeStatusByKey[aKey] && !worktreeStatusByKey[aKey].exists)
                    const bDone =
                      isWtCompleted(b) || (worktreeStatusByKey[bKey] && !worktreeStatusByKey[bKey].exists)
                    if (aDone !== bDone) return aDone ? -1 : 1
                    return 0
                  })
                  const completedCount = sortedWorktrees.filter((wt) => isWtCompleted(wt)).length

                  return (
                <div className="pt-4 mt-2 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[length:var(--fs-sm)] font-semibold text-[var(--text-primary)]">
                      {t('settings.worktreesSectionTitle')}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {completedCount > 0 && (
                        <button
                          type="button"
                          disabled={batchCleaningWt}
                          onClick={() => {
                            setBatchCleaningWt(true)
                            void cleanupCompletedWorktrees()
                              .then((res) => {
                                if (res.removedCount > 0 && res.skippedCount > 0) {
                                  showToast(
                                    t('toast.worktreesBatchPartial', {
                                      removed: res.removedCount,
                                      skipped: res.skippedCount
                                    })
                                  )
                                } else if (res.removedCount > 0) {
                                  showToast(
                                    t('toast.worktreesBatchCleaned', {
                                      removed: res.removedCount
                                    })
                                  )
                                } else if (res.skippedCount > 0) {
                                  showToast(
                                    t('toast.worktreesBatchNone', {
                                      skipped: res.skippedCount
                                    })
                                  )
                                }
                              })
                              .finally(() => setBatchCleaningWt(false))
                          }}
                          className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-emerald-500/12 border border-emerald-500/30 hover:bg-emerald-500/20 text-[length:var(--fs-xs)] font-medium text-emerald-600 dark:text-emerald-400 disabled:opacity-50 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>
                            {t('settings.cleanupCompletedBtn', { count: completedCount })}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void refreshWorktreeStatuses()}
                        className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>{t('settings.worktreeRefresh')}</span>
                      </button>
                    </div>
                  </div>

                  {sortedWorktrees.length === 0 ? (
                    <p className="text-[length:var(--fs-xs)] leading-relaxed text-[var(--text-muted)] py-2">
                      {t('settings.worktreesEmpty')}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {sortedWorktrees.map((wt) => {
                        const key = makeWorktreeKey(wt.repoNameWithOwner, wt.issueNumber)
                        const status = worktreeStatusByKey[key]
                        const forcePrompt = wtForceByKey[key]
                        const wtError = wtErrorByKey[key]
                        const busy = wtBusyKey === key
                        const completed = isWtCompleted(wt)
                        const isLocked = Boolean(status?.locked ?? (wt.locked || wt.blockerReason))
                        const isManuallyLocked = Boolean(status?.manualLocked ?? wt.locked)
                        const lockReason = status?.lockReason ?? wt.lockReason ?? wt.blockerReason ?? null
                        const forceReasonsText = (() => {
                          if (!forcePrompt) return ''
                          const parts: string[] = []
                          if (forcePrompt.dirtyCount > 0) {
                            parts.push(t('drawer.confirmForceDirty', { count: forcePrompt.dirtyCount }))
                          }
                          if (forcePrompt.aheadCount > 0) {
                            parts.push(t('drawer.confirmForceAhead', { count: forcePrompt.aheadCount }))
                          }
                          if (forcePrompt.isLocked) {
                            parts.push(t('drawer.confirmForceLocked'))
                          }
                          return t('drawer.confirmForceLead', { reasons: parts.join(' · ') })
                        })()
                        return (
                          <div
                            key={key}
                            className="p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <GitBranch className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                                <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate">
                                  {wt.repoNameWithOwner} #{wt.issueNumber}
                                </span>
                                <span className="text-[length:var(--fs-xs)] font-mono text-[var(--text-muted)] truncate">
                                  ({wt.branchName})
                                </span>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                {isLocked && (
                                  <span
                                    className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400"
                                    title={lockReason ?? undefined}
                                  >
                                    <Lock className="w-2.5 h-2.5" />
                                    <span>{t(status?.nativeLocked ? 'drawer.worktreeLocked' : 'drawer.worktreeLockPending')}</span>
                                  </span>
                                )}
                                {status && (status.aheadCount ?? 0) > 0 && (
                                  <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-sky-500/12 text-sky-600 dark:text-sky-400 tabular-nums">
                                    ↑{status.aheadCount}
                                  </span>
                                )}
                                {status && status.behindCount > 0 && (
                                  <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400 tabular-nums">
                                    ↓{status.behindCount}
                                  </span>
                                )}
                                {completed && (
                                  <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-[var(--accent-soft)] text-[var(--accent-text)]">
                                    {t('settings.worktreeCompletedBadge')}
                                  </span>
                                )}
                                <span
                                  className={`px-1.5 py-[1px] rounded-full text-[10px] font-medium ${
                                    status && !status.exists
                                      ? 'bg-red-500/12 text-red-500'
                                      : status && status.dirtyCount > 0
                                        ? 'bg-amber-500/12 text-[#E5A00D]'
                                        : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                                  }`}
                                >
                                  {status && !status.exists
                                    ? t('drawer.worktreeMissing')
                                    : status && status.dirtyCount > 0
                                      ? t('drawer.worktreeDirty', { count: status.dirtyCount })
                                      : t('drawer.worktreeClean')}
                                </span>
                              </div>
                            </div>

                            <div className="text-[length:var(--fs-xs)] font-mono text-[var(--text-muted)] truncate">
                              {wt.worktreePath}
                            </div>

                            {forcePrompt && (
                              <div className="text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
                                {forceReasonsText}
                              </div>
                            )}

                            {wtError && (
                              <div className="text-[length:var(--fs-xs)] text-red-500 break-words">
                                {wtError}
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              <button
                                type="button"
                                onClick={() => void openWorktreePath(wt.worktreePath, 'terminal')}
                                className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
                              >
                                <Terminal className="w-3 h-3" />
                                <span>{t('drawer.openWorktreeTerminal')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void openWorktreePath(wt.worktreePath, 'finder')}
                                className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
                              >
                                <FolderOpen className="w-3 h-3" />
                                <span>{t('drawer.openWorktreeFinder')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setWtBusyKey(key)
                                  void setWorktreeLock({
                                    repoNameWithOwner: wt.repoNameWithOwner,
                                    issueNumber: wt.issueNumber,
                                    locked: !isManuallyLocked,
                                    reason: !isManuallyLocked ? 'manual' : null
                                  })
                                    .then(() => {
                                      setWtForceByKey((prev) => {
                                        const next = { ...prev }
                                        delete next[key]
                                        return next
                                      })
                                      showToast(
                                        !isManuallyLocked
                                          ? t('toast.worktreeLocked', { number: wt.issueNumber })
                                          : t('toast.worktreeUnlocked', { number: wt.issueNumber })
                                      )
                                    })
                                    .catch((err) => {
                                      setWtErrorByKey((prev) => ({
                                        ...prev,
                                        [key]: err instanceof Error ? err.message : String(err)
                                      }))
                                    })
                                    .finally(() => setWtBusyKey(null))
                                }}
                                className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                              >
                                {isManuallyLocked ? (
                                  <Unlock className="w-3 h-3" />
                                ) : (
                                  <Lock className="w-3 h-3" />
                                )}
                                <span>
                                  {isManuallyLocked
                                    ? t('drawer.unfreezeWorktree')
                                    : t('drawer.freezeWorktree')}
                                </span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setWtBusyKey(key)
                                  setWtErrorByKey((prev) => {
                                    const next = { ...prev }
                                    delete next[key]
                                    return next
                                  })
                                  void removeWorktree({
                                    repoNameWithOwner: wt.repoNameWithOwner,
                                    issueNumber: wt.issueNumber,
                                    force: forcePrompt !== undefined
                                  })
                                    .then((res) => {
                                      if (res.removed) {
                                        setWtForceByKey((prev) => {
                                          const next = { ...prev }
                                          delete next[key]
                                          return next
                                        })
                                        setWtErrorByKey((prev) => {
                                          const next = { ...prev }
                                          delete next[key]
                                          return next
                                        })
                                        showToast(
                                          t('toast.worktreeCleaned', { number: wt.issueNumber })
                                        )
                                      } else if (res.needsForce) {
                                        setWtForceByKey((prev) => ({
                                          ...prev,
                                          [key]: {
                                            dirtyCount: res.dirtyCount ?? 0,
                                            aheadCount: res.aheadCount ?? 0,
                                            isLocked: Boolean(res.isLocked)
                                          }
                                        }))
                                      } else if (res.error) {
                                        setWtErrorByKey((prev) => ({
                                          ...prev,
                                          [key]: res.error!
                                        }))
                                        showToast(
                                          t('toast.worktreeRemoveFailed', { error: res.error })
                                        )
                                      }
                                    })
                                    .finally(() => setWtBusyKey(null))
                                }}
                                className={`inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] border text-[length:var(--fs-xs)] font-medium disabled:opacity-50 ${
                                  forcePrompt !== undefined
                                    ? 'bg-red-500/12 border-red-500/35 text-red-500'
                                    : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>
                                  {forcePrompt !== undefined
                                    ? t('drawer.forceCleanupWorktree')
                                    : t('drawer.cleanupWorktree')}
                                </span>
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
                  )
                })()}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
