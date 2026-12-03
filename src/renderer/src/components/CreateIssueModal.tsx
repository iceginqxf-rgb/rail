import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useRailStore } from '../store/useRailStore'

export function CreateIssueModal(): React.ReactElement | null {
  const {
    snapshot,
    selectedProjectId,
    createIssueOpen,
    createIssueDefaultStatus,
    createIssueParentId,
    closeCreateIssueModal,
    createIssue
  } = useRailStore()

  const project = snapshot?.projects.find((p) => p.id === selectedProjectId) ?? null
  const fields = snapshot?.fields.filter((f) => f.projectId === project?.id) ?? []
  const statusField = fields.find((f) => f.id === project?.statusFieldId)
  const priorityField = fields.find((f) => f.id === project?.priorityFieldId)
  const accountRepos =
    snapshot?.repos.filter((r) => r.accountLogin === project?.accountLogin) ?? []
  const projectIssues = snapshot?.issues.filter((i) => i.projectId === project?.id) ?? []

  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [repoId, setRepoId] = useState('')
  const [statusOptionId, setStatusOptionId] = useState('')
  const [priorityOptionId, setPriorityOptionId] = useState('')
  const [parentIssueId, setParentIssueId] = useState('')

  useEffect(() => {
    if (!createIssueOpen || !project) return
    setTitle('')
    setBody('')
    setRepoId(project.defaultRepoId ?? accountRepos[0]?.id ?? '')
    const targetOpt =
      statusField?.options.find((o) => o.name === createIssueDefaultStatus) ??
      statusField?.options.find((o) => o.name.toLowerCase() === 'todo') ??
      statusField?.options[0]
    setStatusOptionId(targetOpt?.id ?? '')
    setPriorityOptionId('')
    setParentIssueId(createIssueParentId ?? '')
  }, [createIssueOpen, project?.id])

  if (!createIssueOpen || !project) return null

  const handleSubmit = (e: React.FormEvent): void => {
    e.preventDefault()
    const trimmed = title.trim()
    const repo = accountRepos.find((r) => r.id === repoId) ?? accountRepos[0]
    if (!trimmed || !repo) return

    const statusOpt = statusField?.options.find((o) => o.id === statusOptionId) ?? null
    const priorityOpt = priorityField?.options.find((o) => o.id === priorityOptionId) ?? null

    void createIssue({
      projectId: project.id,
      accountLogin: project.accountLogin,
      repoId: repo.id,
      repoNameWithOwner: repo.nameWithOwner,
      title: trimmed,
      body,
      parentIssueId: parentIssueId || null,
      statusOptionId: statusOpt?.id ?? null,
      statusName: statusOpt?.name ?? 'Todo',
      priorityOptionId: priorityOpt?.id ?? null,
      priorityName: priorityOpt?.name ?? null
    })
    closeCreateIssueModal()
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4"
      onClick={closeCreateIssueModal}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg max-h-[88vh] flex flex-col rounded-xl bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[var(--fs-base)] font-semibold text-[var(--text-primary)] shrink-0">
              新建 Issue
            </span>
            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] truncate max-w-[160px]">
              {project.title}
            </span>
          </div>
          <button
            onClick={closeCreateIssueModal}
            className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3 overflow-y-auto">
          <input
            autoFocus
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="任务标题..."
            className="w-full px-3 py-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-base)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />

          <textarea
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="补充描述、验收条件或 Amp Thread 链接（支持 Markdown）..."
            className="w-full px-3 py-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">目标仓库</label>
              <select
                value={repoId}
                onChange={(e) => setRepoId(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
              >
                {accountRepos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameWithOwner}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">
                父任务（可选）
              </label>
              <select
                value={parentIssueId}
                onChange={(e) => setParentIssueId(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
              >
                <option value="">无（顶级任务）</option>
                {projectIssues
                  .filter((i) => !i.parentIssueId)
                  .map((i) => (
                    <option key={i.issueId} value={i.issueId}>
                      #{i.number} {i.title}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">状态</label>
              <select
                value={statusOptionId}
                onChange={(e) => setStatusOptionId(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
              >
                {(statusField?.options ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-[var(--text-muted)] mb-1">优先级</label>
              <select
                value={priorityOptionId}
                onChange={(e) => setPriorityOptionId(e.target.value)}
                className="w-full px-2 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--fs-sm)] text-[var(--text-primary)]"
              >
                <option value="">无优先级</option>
                {(priorityField?.options ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {accountRepos.length === 0 && (
            <div className="text-[11.5px] text-amber-500">
              当前账号暂无可写入仓库，请先在 Settings 绑定或新建一个仓库。
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeCreateIssueModal}
              className="px-3 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!title.trim() || accountRepos.length === 0}
              className="px-3.5 py-1.5 rounded-md bg-[var(--accent)] hover:bg-[var(--accent-hover)] disabled:opacity-45 text-white text-[var(--fs-sm)] font-medium"
            >
              创建 Issue
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
