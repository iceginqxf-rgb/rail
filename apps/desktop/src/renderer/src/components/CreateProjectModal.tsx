import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FolderOpen, Plus, X } from 'lucide-react'
import {
  duplicateWorkstreamNameError,
  isDuplicateWorkstreamName,
  isValidWorkstreamName,
  normalizeWorkstreamName
} from '../../../shared/workspace-model'
import { toRemoteWorkspaceRepoInput, type PendingRemoteRepo } from '../../../shared/remote-repos'
import type { WorkspaceInspection, WorkspaceRepoRef } from '../../../shared/types'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { RemoteRepoPicker } from './RemoteRepoPicker'

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path
}

function repoSubtitle(repo: WorkspaceRepoRef): string {
  const gh = repo.github ? `${repo.github.owner}/${repo.github.repo}` : null
  const path = repo.path && repo.path !== '.' ? repo.path : null
  return [path, gh].filter(Boolean).join(' · ')
}

export function CreateProjectModal(): React.ReactElement | null {
  const { t } = useI18n()
  const {
    snapshot,
    createProjectOpen,
    createProjectInitialRoot,
    setCreateProjectOpen,
    setSettingsOpen,
    createWorkspaceOneStep,
    addWorkspaceRepo,
    refreshAccountRepos,
    showToast
  } = useRailStore()

  const [path, setPath] = useState<string | null>(null)
  const [inspection, setInspection] = useState<WorkspaceInspection | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState<string | null>(null)
  const [selectedRepoIds, setSelectedRepoIds] = useState<string[]>([])
  const [selectedAdoptIds, setSelectedAdoptIds] = useState<string[]>([])
  const [moreOpen, setMoreOpen] = useState(false)
  const [extraRepoPaths, setExtraRepoPaths] = useState<string[]>([])
  const [selectedRemoteRepos, setSelectedRemoteRepos] = useState<PendingRemoteRepo[]>([])
  const [workstreamName, setWorkstreamName] = useState('')
  const [workstreamDescription, setWorkstreamDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const selectAllRef = useRef<HTMLInputElement>(null)

  const inspect = async (target: string): Promise<void> => {
    setPath(target)
    setInspection(null)
    setScanError(null)
    setSelectedAdoptIds([])
    setExtraRepoPaths([])
    setSelectedRemoteRepos([])
    setMoreOpen(false)
    setScanning(true)
    setFormError(null)
    try {
      const value = await window.rail.workspaces.inspect(target)
      setInspection(value)
      setSelectedRepoIds(value.repos.map((repo) => repo.id))
      setSelectedAdoptIds([])
      setWorkstreamName(value.suggestedWorkstreamName || folderName(value.root))
      setWorkstreamDescription('')
    } catch (error) {
      setScanError(error instanceof Error ? error.message : String(error))
    } finally {
      setScanning(false)
    }
  }

  useEffect(() => {
    if (!createProjectOpen) return
    setFormError(null)
    setBusy(false)
    if (createProjectInitialRoot) {
      void inspect(createProjectInitialRoot)
    } else {
      setPath(null)
      setInspection(null)
      setSelectedRepoIds([])
      setSelectedAdoptIds([])
      setWorkstreamName('')
      setWorkstreamDescription('')
      setExtraRepoPaths([])
      setSelectedRemoteRepos([])
      setMoreOpen(false)
      setScanError(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createProjectOpen, createProjectInitialRoot])

  useEffect(() => {
    if (!selectAllRef.current || !inspection) return
    const total = inspection.repos.length
    const selected = selectedRepoIds.length
    selectAllRef.current.indeterminate = selected > 0 && selected < total
    selectAllRef.current.checked = total > 0 && selected === total
  }, [inspection, selectedRepoIds])

  const duplicateError = useMemo(() => {
    if (!inspection) return null
    const trimmed = normalizeWorkstreamName(workstreamName)
    if (!trimmed) return t('createProject.nameInvalid')
    const streams = inspection.existingWorkstreams.map((stream) => ({ id: stream.id, name: stream.name }))
    const duplicate = duplicateWorkstreamNameError(trimmed, streams)
    if (duplicate && isDuplicateWorkstreamName(trimmed, streams)) {
      return t('createProject.duplicateWorkstream', { name: trimmed })
    }
    if (!isValidWorkstreamName(trimmed)) return t('createProject.nameInvalid')
    return null
  }, [inspection, workstreamName, t])

  const linkedGithubRepos = useMemo(
    () => (inspection?.repos ?? [])
      .map((repo) => repo.github ? `${repo.github.owner}/${repo.github.repo}` : '')
      .filter(Boolean),
    [inspection]
  )

  const close = (): void => {
    if (!busy) setCreateProjectOpen(false)
  }

  useEscapeLayer(createProjectOpen, close)

  if (!createProjectOpen) return null

  const chooseFolder = async (): Promise<void> => {
    const picked = await window.rail.pickLocalDirectory()
    if (picked.canceled || !picked.path) return
    await inspect(picked.path)
  }

  const chooseExtraRepo = async (): Promise<void> => {
    const picked = await window.rail.pickLocalDirectory()
    if (picked.canceled || !picked.path) return
    const target = picked.path
    if (!extraRepoPaths.includes(target)) setExtraRepoPaths((prev) => [...prev, target])
  }

  const toggleRepo = (id: string): void => {
    setSelectedRepoIds((prev) => prev.includes(id) ? prev.filter((value) => value !== id) : [...prev, id])
  }

  const toggleAll = (): void => {
    if (!inspection) return
    setSelectedRepoIds(selectedRepoIds.length === inspection.repos.length
      ? []
      : inspection.repos.map((repo) => repo.id))
  }

  const toggleAdopt = (id: string): void => {
    setSelectedAdoptIds((prev) => prev.includes(id)
      ? prev.filter((value) => value !== id)
      : [...prev, id])
  }

  const adoptable = (inspection?.existingWorkstreams ?? []).filter((stream) => !stream.alreadyShown)

  const reposForCreate = (): string[] => {
    if (!inspection) return []
    if (inspection.repoDetection === 'none') return []
    if (inspection.repoDetection === 'single') return inspection.repos.map((repo) => repo.id)
    return selectedRepoIds
  }

  const applyExtraRepos = async (root: string): Promise<void> => {
    for (const extra of extraRepoPaths) {
      try {
        await addWorkspaceRepo(root, { path: extra })
      } catch (error) {
        showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
      }
    }
  }

  const remoteReposInput = () => selectedRemoteRepos.map(toRemoteWorkspaceRepoInput)

  const adopt = async (ids: string[]): Promise<void> => {
    if (!inspection || busy || ids.length === 0) return
    setBusy(true)
    setFormError(null)
    try {
      const result = await createWorkspaceOneStep({
        root: inspection.root,
        repoIds: reposForCreate(),
        ...(selectedRemoteRepos.length > 0 ? { remoteRepos: remoteReposInput() } : {}),
        adoptWorkstreamIds: ids,
        activateWorkstreamId: ids[0]
      })
      await applyExtraRepos(result.workspace.root)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!inspection || busy) return
    if (duplicateError) return
    setBusy(true)
    setFormError(null)
    try {
      const result = await createWorkspaceOneStep({
        root: inspection.root,
        repoIds: reposForCreate(),
        ...(selectedRemoteRepos.length > 0 ? { remoteRepos: remoteReposInput() } : {}),
        workstreamName,
        workstreamDescription: workstreamDescription.trim() || undefined
      })
      await applyExtraRepos(result.workspace.root)
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('createProject.title')}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[540px] max-h-[min(84vh,760px)] flex flex-col rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] overflow-hidden"
      >
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-subtle)]">
          <h1 className="text-[length:var(--fs-title)] font-semibold text-[var(--text-primary)]">
            {t('createProject.title')}
          </h1>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            aria-label={t('common.close')}
            className="w-[28px] h-[28px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <section className="space-y-1.5">
            <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-secondary)]">
              {t('createProject.mainFolder')}
            </div>
            <div className="flex items-center gap-2">
              <div
                title={path ?? undefined}
                className="flex-1 min-w-0 h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center text-[length:var(--fs-meta)] text-[var(--text-primary)] truncate"
              >
                {path || <span className="text-[var(--text-muted)]">{t('createProject.chooseFolderHint')}</span>}
              </div>
              <button
                type="button"
                onClick={() => void chooseFolder()}
                disabled={scanning || busy}
                className="inline-flex items-center gap-1.5 h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] disabled:opacity-45 shrink-0"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                {t('createProject.chooseFolder')}
              </button>
            </div>
          </section>

          {scanning && (
            <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)] py-4 text-center">
              {t('createProject.scanning')}
            </div>
          )}

          {scanError && (
            <div className="rounded-[8px] bg-red-500/8 px-3 py-2 text-[length:var(--fs-meta)] text-red-500">
              {scanError}
            </div>
          )}

          {inspection && !scanning && (
            <>
              <section className="space-y-2">
                <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-secondary)]">
                  {t('createProject.reposSection')}
                </div>

                {inspection.repoDetection === 'none' && (
                  <div className="inline-flex items-center px-2.5 py-1 rounded-full bg-[var(--bg-surface)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)]">
                    {t('createProject.pureLocalWorkspace')}
                  </div>
                )}

                {inspection.repoDetection === 'single' && inspection.repos[0] && (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-[length:var(--fs-meta)] text-[var(--text-primary)]">
                      <span className="font-medium">{inspection.repos[0].name}</span>
                      <span className="text-[var(--text-muted)] truncate">{repoSubtitle(inspection.repos[0])}</span>
                    </div>
                  </div>
                )}

                {inspection.repoDetection === 'multi' && (
                  <div className="rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] overflow-hidden">
                    <label className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        onChange={toggleAll}
                        className="accent-[var(--accent)]"
                      />
                      <span>{t('createProject.selectAllRepos')}</span>
                      <span className="ml-auto text-[length:var(--fs-xs)] font-normal text-[var(--text-muted)] tabular-nums">
                        {selectedRepoIds.length}/{inspection.repos.length}
                      </span>
                    </label>
                    <div className="max-h-[150px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
                      {inspection.repos.map((repo) => (
                        <label
                          key={repo.id}
                          className="flex items-center gap-2 px-3 py-2 text-[length:var(--fs-meta)] cursor-pointer hover:bg-[var(--bg-hover)]"
                        >
                          <input
                            type="checkbox"
                            checked={selectedRepoIds.includes(repo.id)}
                            onChange={() => toggleRepo(repo.id)}
                            className="accent-[var(--accent)]"
                          />
                          <span className="font-medium text-[var(--text-primary)]">{repo.name}</span>
                          <span className="ml-auto truncate text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                            {repoSubtitle(repo)}
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setMoreOpen((open) => !open)}
                  className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  {moreOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                  {t('createProject.associateMoreRepos')}
                </button>
                {moreOpen && (
                  <div className="rounded-[8px] bg-[var(--bg-surface)] p-2.5 space-y-2.5">
                    <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                      {t('createProject.associateMoreReposHint')}
                    </p>
                    <RemoteRepoPicker
                      accounts={snapshot?.accounts ?? []}
                      repos={snapshot?.repos ?? []}
                      repoLocalPaths={snapshot?.repoLocalPaths}
                      selected={selectedRemoteRepos}
                      onChange={setSelectedRemoteRepos}
                      linkedRepos={linkedGithubRepos}
                      onRefresh={refreshAccountRepos
                        ? async (login) => { await refreshAccountRepos(login) }
                        : undefined}
                      onOpenSettings={setSettingsOpen ? () => setSettingsOpen(true) : undefined}
                      disabled={busy}
                    />
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                      {extraRepoPaths.map((extra) => (
                        <div key={extra} className="flex items-center justify-between gap-2 text-[length:var(--fs-xs)]">
                          <span className="truncate text-[var(--text-primary)]" title={extra}>{extra}</span>
                          <button
                            type="button"
                            onClick={() => setExtraRepoPaths((prev) => prev.filter((item) => item !== extra))}
                            className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            {t('common.remove')}
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => void chooseExtraRepo()}
                        className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-elevated)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      >
                        <Plus className="w-3 h-3" />
                        {t('createProject.addAnotherRepo')}
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {adoptable.length > 0 && (
                <section className="space-y-2">
                  <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-secondary)]">
                    {t('createProject.existingWorkstreams')}
                  </div>
                  <div className="space-y-1.5">
                    {adoptable.map((stream) => (
                      <div
                        key={stream.id}
                        className="flex items-center gap-2 rounded-[8px] bg-[var(--bg-surface)] px-3 py-2"
                      >
                        <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedAdoptIds.includes(stream.id)}
                            onChange={() => toggleAdopt(stream.id)}
                            className="accent-[var(--accent)] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate">
                              {stream.name}
                            </div>
                            {stream.description && (
                              <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] truncate">
                                {stream.description}
                              </div>
                            )}
                          </div>
                        </label>
                      </div>
                    ))}
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy || selectedAdoptIds.length === 0}
                      onClick={() => void adopt(selectedAdoptIds)}
                      className="h-[28px] px-3 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-medium"
                    >
                      {t('createProject.adoptSelectedWorkstreams', { count: selectedAdoptIds.length })}
                    </button>
                  </div>
                </section>
              )}

              <form onSubmit={(event) => void submit(event)} className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
                <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-secondary)]">
                  {t('createProject.newWorkstream')}
                </div>
                <div className="space-y-1">
                  <label className="block text-[length:var(--fs-xs)] text-[var(--text-muted)]" htmlFor="new-workstream-name">
                    {t('createProject.workstreamName')}
                  </label>
                  <input
                    id="new-workstream-name"
                    value={workstreamName}
                    onChange={(event) => {
                      setWorkstreamName(event.target.value)
                      setFormError(null)
                    }}
                    autoFocus={Boolean(createProjectInitialRoot)}
                    placeholder={t('createProject.workstreamNamePlaceholder')}
                    className={`w-full h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none ${
                      duplicateError
                        ? 'border-red-500/60 focus:border-red-500'
                        : 'border-[var(--border-subtle)] focus:border-[var(--accent)]'
                    }`}
                  />
                  {duplicateError && (
                    <p className="text-[length:var(--fs-xs)] text-red-500">{duplicateError}</p>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-[length:var(--fs-xs)] text-[var(--text-muted)]" htmlFor="new-workstream-desc">
                    {t('createProject.workstreamDesc')}
                  </label>
                  <textarea
                    id="new-workstream-desc"
                    value={workstreamDescription}
                    onChange={(event) => setWorkstreamDescription(event.target.value)}
                    rows={2}
                    placeholder={t('createProject.workstreamDescPlaceholder')}
                    className="w-full px-3 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none resize-y"
                  />
                </div>
                {formError && (
                  <div className="text-[length:var(--fs-xs)] text-red-500">
                    {formError}
                  </div>
                )}
                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={busy || !workstreamName.trim() || Boolean(duplicateError)}
                    className="inline-flex items-center gap-1.5 h-[32px] px-3.5 rounded-[8px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                  >
                    {busy ? t('createProject.submitting') : t('createProject.createAndEnter')}
                  </button>
                </div>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
