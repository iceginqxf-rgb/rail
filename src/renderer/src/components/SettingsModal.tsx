import React, { useState } from 'react'
import { FolderGit2, Palette, Plus, Trash2, Users, X } from 'lucide-react'
import type { FontSizePreference, ThemePreference } from '../../../shared/types'
import { useRailStore } from '../store/useRailStore'

type SettingsTab = 'appearance' | 'accounts' | 'repos'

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
    setSyncInterval,
    setTheme,
    setFontSize
  } = useRailStore()

  const [activeTab, setActiveTab] = useState<SettingsTab>('appearance')
  const [patInput, setPatInput] = useState('')
  const [patError, setPatError] = useState<string | null>(null)
  const [addingPat, setAddingPat] = useState(false)

  if (!settingsOpen || !snapshot) return null

  const { accounts, projects, repos, settings } = snapshot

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
    { id: 'appearance', label: '外观与同步', icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'accounts', label: 'GitHub 账号', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'repos', label: '默认仓库', icon: <FolderGit2 className="w-3.5 h-3.5" /> }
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
          /* Compact top header + 3-column horizontal pill switcher */
          <div className="shrink-0 bg-[var(--bg-shell)] border-b border-[var(--border-subtle)] px-3.5 pt-3 pb-2.5 space-y-2.5 select-none">
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                偏好设置
              </span>
              <button
                onClick={() => setSettingsOpen(false)}
                className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                title="关闭设置"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
              {navItems.map((item) => {
                const active = activeTab === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`h-[28px] px-1.5 rounded-[6px] flex items-center justify-center gap-1.5 text-[11.5px] font-medium transition-colors truncate ${
                      active
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="shrink-0">{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          /* Desktop Left Navigation Rail */
          <aside className="w-[176px] shrink-0 bg-[var(--bg-shell)] p-3 border-r border-[var(--border-subtle)] flex flex-col select-none">
            <div className="px-2.5 py-1.5 mb-2 text-[13px] font-semibold text-[var(--text-primary)]">
              偏好设置
            </div>
            <nav className="space-y-1">
              {navItems.map((item) => {
                const active = activeTab === item.id
                return (
                  <button
                    key={item.id}
                    onClick={() => setActiveTab(item.id)}
                    className={`w-full h-[32px] px-2.5 rounded-[7px] flex items-center gap-2 text-[var(--fs-ui)] font-medium transition-colors ${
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
                title="关闭设置"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className={`flex-1 overflow-y-auto ${compact ? 'px-4 py-4' : 'px-7 pb-7'}`}>
            {activeTab === 'appearance' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[15.5px]' : 'text-[18px]'
                  }`}
                >
                  外观与同步
                </h2>
                <p
                  className={`text-[12.5px] text-[var(--text-muted)] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  调整界面主题、文字行距与后台同步频率。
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
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        主题模式
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)] mt-0.5">
                        默认跟随 macOS 系统深浅外观
                      </div>
                    </div>
                    <div
                      className={`grid grid-cols-3 gap-1 p-1 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
                        compact ? 'w-full' : 'w-[216px] shrink-0'
                      }`}
                    >
                      {(
                        [
                          { id: 'system', label: '跟随系统' },
                          { id: 'light', label: '浅色' },
                          { id: 'dark', label: '深色' }
                        ] as Array<{ id: ThemePreference; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setTheme(opt.id)}
                          className={`py-1 rounded-[6px] text-[12px] font-medium transition-colors ${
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
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        字体与行密度
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)] mt-0.5">
                        支持随时使用 ⌘- / ⌘+ 快速调整
                      </div>
                    </div>
                    <div
                      className={`grid grid-cols-3 gap-1 p-1 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] ${
                        compact ? 'w-full' : 'w-[216px] shrink-0'
                      }`}
                    >
                      {(
                        [
                          { id: 'sm', label: '紧凑 小' },
                          { id: 'md', label: '标准 中' },
                          { id: 'lg', label: '舒适 大' }
                        ] as Array<{ id: FontSizePreference; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setFontSize(opt.id)}
                          className={`py-1 rounded-[6px] text-[12px] font-medium transition-colors ${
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

                  <div
                    className={`py-3.5 flex ${
                      compact
                        ? 'flex-col items-stretch gap-2'
                        : 'py-4 items-center justify-between gap-4'
                    }`}
                  >
                    <div>
                      <div className="text-[13.5px] font-medium text-[var(--text-primary)]">
                        后台同步频率
                      </div>
                      <div className="text-[12px] text-[var(--text-muted)] mt-0.5">
                        所有操作即时更新界面，后台定时拉取远端变更
                      </div>
                    </div>
                    <select
                      value={settings.syncIntervalSec}
                      onChange={(e) => void setSyncInterval(Number(e.target.value))}
                      className={`h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12.5px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                        compact ? 'w-full' : 'w-[140px]'
                      }`}
                    >
                      <option value={15}>每 15 秒</option>
                      <option value={25}>每 25 秒</option>
                      <option value={45}>每 45 秒</option>
                      <option value={60}>每 60 秒</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'accounts' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[15.5px]' : 'text-[18px]'
                  }`}
                >
                  GitHub 账号与看板模板
                </h2>
                <p
                  className={`text-[12.5px] text-[var(--text-muted)] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  管理已接入的 GitHub 账号，并指定新建项目时沿用的看板列模板。
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  {accounts.map((acc) => {
                    const accProjects = projects.filter((p) => p.accountLogin === acc.login)
                    return (
                      <div key={acc.login} className="py-3.5 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                            <input
                              type="checkbox"
                              checked={acc.enabled}
                              onChange={(e) => void setAccountEnabled(acc.login, e.target.checked)}
                              className="accent-[#5E6AD2] w-3.5 h-3.5 shrink-0"
                            />
                            {acc.avatarUrl && (
                              <img
                                src={acc.avatarUrl}
                                alt=""
                                className="w-5 h-5 rounded-full shrink-0"
                              />
                            )}
                            <span className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                              {acc.login}
                            </span>
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] shrink-0">
                              {acc.source === 'gh' ? 'gh CLI' : 'PAT'}
                            </span>
                          </label>

                          {acc.source === 'pat' && (
                            <button
                              onClick={() => void removeAccount(acc.login)}
                              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] shrink-0"
                              title="移除 PAT 账号"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>

                        {acc.syncError && (
                          <div className="text-[12px] text-red-500 bg-red-500/8 px-2.5 py-1.5 rounded-[6px]">
                            同步报错：{acc.syncError}
                          </div>
                        )}

                        <div
                          className={`flex ${
                            compact
                              ? 'flex-col items-stretch gap-1.5'
                              : 'items-center justify-between gap-4 pl-6'
                          }`}
                        >
                          <span className="text-[12px] text-[var(--text-muted)]">
                            新建项目复用模板
                          </span>
                          <select
                            value={acc.templateProjectId ?? ''}
                            onChange={(e) =>
                              void setAccountTemplate(acc.login, e.target.value || null)
                            }
                            className={`h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                              compact ? 'w-full' : 'w-[240px]'
                            }`}
                          >
                            <option value="">默认标准列（不复制模板）</option>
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
                    placeholder="添加 GitHub PAT Token（需 repo + project 权限）..."
                    className="flex-1 min-w-0 h-[32px] px-3 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--border-strong)]"
                  />
                  <button
                    type="submit"
                    disabled={addingPat || !patInput.trim()}
                    className="inline-flex items-center gap-1 h-[32px] px-3.5 rounded-[7px] bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[12.5px] font-medium shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加</span>
                  </button>
                </form>
                {patError && <div className="text-[12px] text-red-500 mt-2">{patError}</div>}
              </div>
            )}

            {activeTab === 'repos' && (
              <div>
                <h2
                  className={`font-semibold text-[var(--text-primary)] ${
                    compact ? 'text-[15.5px]' : 'text-[18px]'
                  }`}
                >
                  默认建 Issue 仓库
                </h2>
                <p
                  className={`text-[12.5px] text-[var(--text-muted)] mt-1 ${
                    compact ? 'mb-3.5' : 'mb-5'
                  }`}
                >
                  为每个 Project 指定新建任务时默认写入的 GitHub 仓库。
                </p>

                <div className="divide-y divide-[var(--border-subtle)]">
                  {projects.map((proj) => {
                    const accRepos = repos.filter((r) => r.accountLogin === proj.accountLogin)
                    return (
                      <div
                        key={proj.id}
                        className={`py-3.5 flex ${
                          compact
                            ? 'flex-col items-stretch gap-2'
                            : 'items-center justify-between gap-4'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-[13.5px] font-medium text-[var(--text-primary)] truncate">
                            {proj.title}
                          </div>
                          <div className="text-[12px] text-[var(--text-muted)] mt-0.5">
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
                          className={`h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] ${
                            compact ? 'w-full' : 'w-[228px] shrink-0'
                          }`}
                        >
                          <option value="">未绑定默认仓库</option>
                          {accRepos.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.nameWithOwner}
                            </option>
                          ))}
                        </select>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
