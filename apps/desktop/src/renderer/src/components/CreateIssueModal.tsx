import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

export function CreateIssueModal(): React.ReactElement | null {
  const { t } = useI18n()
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
            <span className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)] shrink-0">
              {t('createIssue.title')}
            </span>
            <span className="text-[10.5px] font-medium px-1.5 py-[2px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] truncate max-w-[160px] leading-none">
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
            placeholder={t('createIssue.titlePlaceholder')}
            className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--accent)]"
          />

          <textarea
            rows={4}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('createIssue.bodyPlaceholder')}
            className="w-full px-2.5 py-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] leading-relaxed text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--accent)]"
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
                {t('createIssue.targetRepo')}
              </label>
              <select
                value={repoId}
                onChange={(e) => setRepoId(e.target.value)}
                className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                {accountRepos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameWithOwner}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
                {t('createIssue.parentIssue')}
              </label>
              <select
                value={parentIssueId}
                onChange={(e) => setParentIssueId(e.target.value)}
                className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">{t('createIssue.noParent')}</option>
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
              <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
                {t('createIssue.status')}
              </label>
              <select
                value={statusOptionId}
                onChange={(e) => setStatusOptionId(e.target.value)}
                className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                {(statusField?.options ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
                {t('createIssue.priority')}
              </label>
              <select
                value={priorityOptionId}
                onChange={(e) => setPriorityOptionId(e.target.value)}
                className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="">{t('common.noPriority')}</option>
                {(priorityField?.options ?? []).map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {accountRepos.length === 0 && (
            <div className="text-[length:var(--fs-meta)] text-amber-500">
              {t('createIssue.noWritableRepo')}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={closeCreateIssueModal}
              className="px-3 py-1.5 rounded-md text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={!title.trim() || accountRepos.length === 0}
              className="px-3.5 py-1.5 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
            >
              {t('createIssue.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
