import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useRailStore } from '../store/useRailStore'

export function CreateProjectModal(): React.ReactElement | null {
  const { snapshot, createProjectOpen, setCreateProjectOpen, createProject } = useRailStore()

  const enabledAccounts = snapshot?.accounts.filter((a) => a.enabled) ?? []
  const [accountLogin, setAccountLogin] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [useTemplate, setUseTemplate] = useState(true)
  const [defaultRepoMode, setDefaultRepoMode] = useState<'existing' | 'create_private' | 'none'>(
    'existing'
  )
  const [existingRepoId, setExistingRepoId] = useState('')
  const [newRepoName, setNewRepoName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!createProjectOpen) return
    const firstAcc = enabledAccounts[0]
    if (firstAcc && !accountLogin) {
      setAccountLogin(firstAcc.login)
      setUseTemplate(Boolean(firstAcc.templateProjectId))
    }
    setError(null)
  }, [createProjectOpen, enabledAccounts, accountLogin])

  if (!createProjectOpen || !snapshot) return null

  const currentAccount = enabledAccounts.find((a) => a.login === accountLogin) ?? enabledAccounts[0]
  const accountRepos = snapshot.repos.filter((r) => r.accountLogin === currentAccount?.login)
  const hasTemplate = Boolean(currentAccount?.templateProjectId)

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (!currentAccount || !title.trim()) return
    setSubmitting(true)
    setError(null)
    try {
      const selectedRepo = accountRepos.find((r) => r.id === existingRepoId) ?? accountRepos[0]
      await createProject({
        accountLogin: currentAccount.login,
        title: title.trim(),
        description: description.trim() || undefined,
        useTemplate: useTemplate && hasTemplate,
        templateProjectId: currentAccount.templateProjectId ?? undefined,
        defaultRepoMode,
        existingRepoId: defaultRepoMode === 'existing' ? selectedRepo?.id : undefined,
        existingRepoName:
          defaultRepoMode === 'existing' ? selectedRepo?.nameWithOwner : undefined,
        newRepoName: defaultRepoMode === 'create_private' ? newRepoName || title : undefined
      })
      setTitle('')
      setDescription('')
      setNewRepoName('')
      setCreateProjectOpen(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      onClick={() => setCreateProjectOpen(false)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md max-h-[88vh] flex flex-col rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
          <h3 className="text-[var(--fs-base)] font-semibold text-[var(--text-primary)] truncate">
            新建 Project（反向同步到 GitHub）
          </h3>
          <button
            onClick={() => setCreateProjectOpen(false)}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5 overflow-y-auto">
          <div>
            <label className="block text-[var(--fs-xs)] text-[var(--text-secondary)] mb-1">
              归属 GitHub 账号
            </label>
            <select
              value={currentAccount?.login ?? ''}
              onChange={(e) => {
                const login = e.target.value
                setAccountLogin(login)
                const acc = enabledAccounts.find((a) => a.login === login)
                setUseTemplate(Boolean(acc?.templateProjectId))
                setExistingRepoId('')
              }}
              className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
            >
              {enabledAccounts.map((a) => (
                <option key={a.login} value={a.login}>
                  {a.login}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[var(--fs-xs)] text-[var(--text-secondary)] mb-1">
              Project 名称
            </label>
            <input
              autoFocus
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：Agent Flow 或 Core Roadmap"
              className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-[var(--fs-xs)] text-[var(--text-secondary)] mb-1">
              简短说明（可选）
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="一句话介绍项目目标..."
              className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="p-2.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
            <label className="flex items-center gap-2 text-[var(--fs-sm)] text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={useTemplate && hasTemplate}
                disabled={!hasTemplate}
                onChange={(e) => setUseTemplate(e.target.checked)}
                className="accent-[#5E6AD2]"
              />
              <span>从 6 列模板克隆（copyProjectV2）</span>
            </label>
            <p className="text-[11px] text-[var(--text-muted)] pl-5">
              {hasTemplate
                ? '将完整继承模板的 Backlog / Todo / In Progress / In Review / Done / Canceled 状态列与字段。'
                : '当前账号尚未在 Settings 中指定模板 Project，将先用标准 createProjectV2 创建。'}
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-[var(--fs-xs)] text-[var(--text-secondary)]">
              默认承载 Issues 的仓库（GitHub Issue 必须挂在仓库下）
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { key: 'existing', label: '绑定已有仓库' },
                { key: 'create_private', label: '自动建私有库' },
                { key: 'none', label: '暂不绑定' }
              ].map((opt) => (
                <button
                  type="button"
                  key={opt.key}
                  onClick={() =>
                    setDefaultRepoMode(opt.key as 'existing' | 'create_private' | 'none')
                  }
                  className={`px-2 py-1.5 rounded-md text-[var(--fs-xs)] border transition-colors ${
                    defaultRepoMode === opt.key
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)]/50 text-[var(--text-primary)] font-medium'
                      : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {defaultRepoMode === 'existing' && (
              <select
                value={existingRepoId || accountRepos[0]?.id || ''}
                onChange={(e) => setExistingRepoId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
              >
                {accountRepos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameWithOwner} {r.isPrivate ? '(Private)' : ''}
                  </option>
                ))}
              </select>
            )}

            {defaultRepoMode === 'create_private' && (
              <input
                value={newRepoName}
                onChange={(e) => setNewRepoName(e.target.value)}
                placeholder="私有仓库名（留空则按 Project 名自动生成）"
                className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              />
            )}
          </div>

          {error && (
            <div className="p-2 rounded bg-red-500/15 border border-red-500/30 text-[var(--fs-xs)] text-red-500">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setCreateProjectOpen(false)}
              className="px-3 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !title.trim()}
              className="px-3.5 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[var(--fs-sm)] font-medium"
            >
              {submitting ? '正在创建并同步...' : '创建 Project'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
