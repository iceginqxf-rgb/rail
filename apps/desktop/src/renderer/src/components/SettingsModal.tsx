import React, { useEffect, useState } from 'react'
import { LogIn, Palette, Plug, Plus, Terminal, Trash2, Users, X } from 'lucide-react'
import type { FontSizePreference, ThemePreference } from '../../../shared/types'
import { formatRecoveryTime, resolveUserErrorMessageKey, useI18n, type LanguagePreference } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { HostPluginsSection } from './HostPluginsSection'
import { WorkerCliSection } from './WorkerCliSection'
import { WorkerProfileSection } from './WorkerProfileSection'
import { ApiUsageSection } from './ApiUsageSection'

type SettingsTab = 'hosts' | 'dispatch' | 'accounts' | 'appearance'

const primaryButton =
  'inline-flex items-center gap-1 h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium shrink-0'
const subtleButton =
  'inline-flex items-center gap-1 h-[30px] px-3 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] disabled:opacity-45 text-[var(--text-secondary)] text-[length:var(--fs-meta)] font-medium shrink-0'

export function SettingsModal({
  compact = false
}: {
  compact?: boolean
}): React.ReactElement | null {
  const {
    snapshot,
    settingsOpen,
    setSettingsOpen,
    setSnapshot,
    setAccountEnabled,
    addPatAccount,
    removeAccount,
    setTheme,
    setFontSize,
    refreshWorkers,
    loadWorkerProfiles,
    showToast
  } = useRailStore()

  const { language, resolvedLanguage, setLanguage, t } = useI18n()

  const [activeTab, setActiveTab] = useState<SettingsTab>('hosts')
  const [patInput, setPatInput] = useState('')
  const [patError, setPatError] = useState<string | null>(null)
  const [addingPat, setAddingPat] = useState(false)
  const [ghLoginBusy, setGhLoginBusy] = useState(false)
  const [ghLoginWaiting, setGhLoginWaiting] = useState(false)

  useEffect(() => {
    if (!settingsOpen) return
    let cancelled = false
    void refreshWorkers()
    void loadWorkerProfiles().catch(() => {
      if (!cancelled) showToast(t('settings.workerProfileLoadFailed'), 'waiting')
    })
    return () => {
      cancelled = true
    }
  }, [settingsOpen, refreshWorkers, loadWorkerProfiles, showToast, t])

  if (!settingsOpen || !snapshot) return null

  const { accounts, settings, syncStatus } = snapshot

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

  const handleGhBrowserLogin = async (): Promise<void> => {
    setGhLoginBusy(true)
    setPatError(null)
    try {
      const res = await window.rail.startGhWebLogin()
      if (!res.started) {
        setGhLoginWaiting(false)
        setPatError(res.error ? `${t('settings.ghLoginFailed')}: ${res.error}` : t('settings.ghLoginFailed'))
        return
      }
      setGhLoginWaiting(true)
      setGhLoginBusy(false)
      if (!res.sessionId) {
        const next = await window.rail.projectAccounts()
        setSnapshot(next)
        showToast(t('settings.ghLoginSuccess'))
        return
      }
      const sessionId = res.sessionId
      const deadline = Date.now() + 5 * 60_000
      let outcome: 'pending' | 'succeeded' | 'failed' | 'cancelled' = 'pending'
      while (Date.now() < deadline) {
        await new Promise(resolve => window.setTimeout(resolve, 1500))
        const status = await window.rail.getGhWebLoginStatus(sessionId)
        outcome = status.status
        if (outcome !== 'pending') break
      }
      if (outcome === 'succeeded') {
        const next = await window.rail.projectAccounts()
        setSnapshot(next)
        showToast(t('settings.ghLoginSuccess'))
      } else if (outcome === 'cancelled') {
        showToast(t('settings.ghLoginCanceled'), 'waiting')
      } else if (outcome === 'failed') {
        showToast(t('settings.ghLoginFailed'), 'waiting')
      } else {
        showToast(t('settings.ghLoginTimeout'), 'waiting')
      }
    } catch (err) {
      setPatError(err instanceof Error ? err.message : t('settings.ghLoginFailed'))
    } finally {
      setGhLoginWaiting(false)
      setGhLoginBusy(false)
    }
  }

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'hosts', label: t('settings.tabHosts'), icon: <Plug className="w-3.5 h-3.5" /> },
    { id: 'dispatch', label: t('settings.tabDispatch'), icon: <Terminal className="w-3.5 h-3.5" /> },
    { id: 'accounts', label: t('settings.tabAccounts'), icon: <Users className="w-3.5 h-3.5" /> },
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

            <div className="grid grid-cols-4 gap-1 p-0.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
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
            {activeTab === 'hosts' && <HostPluginsSection />}

            {activeTab === 'dispatch' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.dispatchTitle')}
                </h2>
                <div className="mt-3">
                  <WorkerCliSection />
                </div>
                <div className="pt-4 mt-4 border-t border-[var(--border-subtle)]">
                  <WorkerProfileSection />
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

                <div className="divide-y divide-[var(--border-subtle)] mt-2">
                  <ApiUsageSection key={JSON.stringify(accounts.filter(a => a.enabled).map(a => a.login))} />
                  {accounts.map((acc) => {
                    const rateLimit = syncStatus.rateLimits.find((r) => r.login === acc.login)
                    return (
                      <div key={acc.login} className="py-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {acc.avatarUrl ? (
                              <img
                                src={acc.avatarUrl}
                                alt=""
                                className="w-5 h-5 rounded-full shrink-0"
                              />
                            ) : (
                              <span className="w-5 h-5 rounded-full shrink-0 bg-[var(--bg-surface)] border border-[var(--border-subtle)]" />
                            )}
                            <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                              {acc.login}
                            </span>
                            <span className="text-[10.5px] font-medium px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0 leading-tight">
                              {acc.source === 'gh' ? 'gh CLI' : 'PAT'}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={acc.enabled}
                              aria-label={t('settings.accountEnabled')}
                              onClick={() => void setAccountEnabled(acc.login, !acc.enabled)}
                              className={`relative inline-flex h-[20px] w-[36px] items-center rounded-full transition-colors ${
                                acc.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                              }`}
                            >
                              <span
                                className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-xs transition-transform ${
                                  acc.enabled ? 'translate-x-[18px]' : 'translate-x-[2px]'
                                }`}
                              />
                            </button>
                            {acc.source === 'pat' && (
                              <button
                                type="button"
                                onClick={() => void removeAccount(acc.login)}
                                className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] shrink-0"
                                title={t('settings.removePatTooltip')}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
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
                      </div>
                    )
                  })}
                </div>

                <div className="pt-4 mt-2 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleGhBrowserLogin()}
                      disabled={ghLoginBusy || ghLoginWaiting || addingPat}
                      className={primaryButton}
                    >
                      <LogIn className="w-3.5 h-3.5" />
                      <span>
                        {ghLoginWaiting ? t('settings.ghBrowserWaiting') : t('settings.ghBrowserLogin')}
                      </span>
                    </button>
                    {ghLoginWaiting && (
                      <button
                        type="button"
                        onClick={() => void window.rail.cancelGhWebLogin()}
                        className={subtleButton}
                      >
                        {t('settings.ghBrowserCancel')}
                      </button>
                    )}
                  </div>
                  <form onSubmit={(e) => void handleAddPat(e)} className="flex items-center gap-2">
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
                      className={subtleButton}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{t('settings.addPatBtn')}</span>
                    </button>
                  </form>
                </div>
                {patError && <div className="text-[length:var(--fs-xs)] text-red-500 mt-2">{patError}</div>}
              </div>
            )}

            {activeTab === 'appearance' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[length:var(--fs-title)]' : 'text-[calc(var(--fs-title)+2px)]'
                  }`}
                >
                  {t('settings.appearanceTitle')}
                </h2>

                <div className="divide-y divide-[var(--border-subtle)] mt-3">
                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2.5'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                      {t('settings.themeTitle')}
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
                    <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                      {t('settings.langTitle')}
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
                    <div className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                      {t('settings.densityTitle')}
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
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
