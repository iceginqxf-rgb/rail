import React, { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

export function CreateProjectModal(): React.ReactElement | null {
  const { t } = useI18n()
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
  const [installSyncWorkflow, setInstallSyncWorkflow] = useState(true)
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
        newRepoName: defaultRepoMode === 'create_private' ? newRepoName || title : undefined,
        installSyncWorkflow: defaultRepoMode !== 'none' && installSyncWorkflow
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
          <h3 className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)] truncate">
            {t('createProject.title')}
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
            <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
              {t('createProject.account')}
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
              className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            >
              {enabledAccounts.map((a) => (
                <option key={a.login} value={a.login}>
                  {a.login}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
              {t('createProject.name')}
            </label>
            <input
              autoFocus
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('createProject.namePlaceholder')}
              className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] mb-1">
              {t('createProject.shortDesc')}
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('createProject.shortDescPlaceholder')}
              className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="p-2.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
            <label className="flex items-center gap-2 text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={useTemplate && hasTemplate}
                disabled={!hasTemplate}
                onChange={(e) => setUseTemplate(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>{t('createProject.cloneTemplate')}</span>
            </label>
            <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)] pl-5 leading-[1.5]">
              {hasTemplate ? t('createProject.cloneTemplateYes') : t('createProject.cloneTemplateNo')}
            </p>
          </div>

          <div className="space-y-2">
            <label className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
              {t('createProject.defaultRepo')}
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { key: 'existing', label: t('createProject.repoExisting') },
                { key: 'create_private', label: t('createProject.repoCreatePrivate') },
                { key: 'none', label: t('createProject.repoNone') }
              ].map((opt) => (
                <button
                  type="button"
                  key={opt.key}
                  onClick={() =>
                    setDefaultRepoMode(opt.key as 'existing' | 'create_private' | 'none')
                  }
                  className={`px-2 py-1.5 rounded-md text-[length:var(--fs-meta)] font-medium border transition-colors ${
                    defaultRepoMode === opt.key
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)]/50 text-[var(--text-primary)]'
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
                className="w-full h-[30px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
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
                placeholder={t('createProject.privateRepoPlaceholder')}
                className="w-full px-2.5 py-1.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-meta)] focus:outline-none focus:border-[var(--accent)]"
              />
            )}

            {defaultRepoMode !== 'none' && (
              <div className="p-2.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1">
                <label className="flex items-center gap-2 text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={installSyncWorkflow}
                    onChange={(e) => setInstallSyncWorkflow(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{t('createProject.autoSyncWorkflow')}</span>
                </label>
                <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)] pl-5 leading-[1.5]">
                  {t('createProject.autoSyncWorkflowDesc')}
                </p>
              </div>
            )}
          </div>

          {error && (
            <div className="p-2 rounded bg-amber-500/12 border border-amber-500/25 text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
              {t(resolveUserErrorMessageKey(error, 'mutation'))}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setCreateProjectOpen(false)}
              className="px-3 py-1.5 rounded-md text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={submitting || !title.trim()}
              className="px-3.5 py-1.5 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
            >
              {submitting ? t('createProject.submitting') : t('createProject.submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
