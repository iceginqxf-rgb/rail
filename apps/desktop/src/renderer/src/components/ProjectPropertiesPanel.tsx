import React, { useEffect, useState } from 'react'
import {
  ExternalLink,
  FolderGit2,
  FolderOpen,
  FolderSearch,
  MapPin,
  Plus,
  Trash2,
  UserRound,
  X
} from 'lucide-react'
import { toRemoteWorkspaceRepoInput, type PendingRemoteRepo } from '../../../shared/remote-repos'
import type { RailWorkspace, WorkspaceWorkstream } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { PlatformIcon } from './AccountAvatar'
import { WorkspaceBadgeIcon } from './ProjectIcon'
import { RemoteRepoPicker } from './RemoteRepoPicker'
import { TaskIssueLinker } from './TaskIssueLinker'

export function ProjectPropertiesPanel({
  workspace,
  workstream
}: {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
}): React.ReactElement {
  const { t } = useI18n()
  const {
    snapshot,
    osUsername,
    loadOsIdentity,
    addWorkspaceRepo,
    removeWorkspaceRepo,
    removeWorkspace,
    relocateWorkspace,
    relocationCandidates,
    refreshAccountRepos,
    setSettingsOpen,
    showToast
  } = useRailStore()

  const [repoBusy, setRepoBusy] = useState(false)
  const [repoError, setRepoError] = useState<string | null>(null)
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [pendingRemote, setPendingRemote] = useState<PendingRemoteRepo[]>([])
  const [relocating, setRelocating] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [candidates, setCandidates] = useState<string[] | null>(null)
  const [relocateError, setRelocateError] = useState<string | null>(null)

  useEffect(() => {
    if (!osUsername) void loadOsIdentity()
  }, [osUsername, loadOsIdentity])

  useEffect(() => {
    setCandidates(null)
    setRelocating(false)
    setRelocateError(null)
    setRepoError(null)
    setRemoteOpen(false)
    setPendingRemote([])
  }, [workspace.root])

  const addLocalRepo = async (): Promise<void> => {
    const picked = await window.rail.pickLocalDirectory()
    if (picked.canceled || !picked.path) return
    setRepoBusy(true)
    setRepoError(null)
    try {
      await addWorkspaceRepo(workspace.root, { path: picked.path })
    } catch (error) {
      setRepoError(error instanceof Error ? error.message : String(error))
    } finally {
      setRepoBusy(false)
    }
  }

  const addGithubRepos = async (): Promise<void> => {
    if (pendingRemote.length === 0 || repoBusy) return
    setRepoBusy(true)
    setRepoError(null)
    try {
      for (const item of pendingRemote) {
        await addWorkspaceRepo(workspace.root, toRemoteWorkspaceRepoInput(item))
      }
      setPendingRemote([])
      setRemoteOpen(false)
    } catch (error) {
      setRepoError(error instanceof Error ? error.message : String(error))
    } finally {
      setRepoBusy(false)
    }
  }

  const removeRepo = async (id: string): Promise<void> => {
    try {
      await removeWorkspaceRepo(workspace.root, id)
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
    }
  }

  const openDirectory = async (): Promise<void> => {
    const ok = await window.rail.openLocalDirectory(workspace.root).catch(() => false)
    if (!ok) showToast(t('workspace.error'), 'waiting')
  }

  const startRelocate = async (): Promise<void> => {
    if (relocating) {
      setRelocating(false)
      return
    }
    setRelocating(true)
    setRelocateError(null)
    setScanning(true)
    try {
      setCandidates(await relocationCandidates(workspace.root))
    } catch {
      setCandidates([])
    } finally {
      setScanning(false)
    }
  }

  const relocateTo = async (path: string): Promise<void> => {
    setRelocating(true)
    setRelocateError(null)
    try {
      await relocateWorkspace(workspace.root, path)
      setCandidates(null)
      setRelocating(false)
    } catch (error) {
      setRelocateError(error instanceof Error ? error.message : String(error))
    }
  }

  const chooseRelocateManually = async (): Promise<void> => {
    const picked = await window.rail.pickLocalDirectory()
    if (picked.canceled || !picked.path) return
    await relocateTo(picked.path)
  }

  const removeFromList = async (): Promise<void> => {
    try {
      await removeWorkspace(workspace.root)
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
    }
  }

  return (
    <aside className="w-[340px] 2xl:w-[352px] shrink-0 bg-transparent overflow-y-auto p-3 space-y-3 select-none">
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3">
        <h2 className="text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
          {t('properties.title')}
        </h2>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.workspace')}
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <WorkspaceBadgeIcon id={workspace.icon} color={workspace.color} size={20} />
              <div className="min-w-0">
                <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                  {workspace.name}
                </div>
                <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] truncate" title={workspace.root}>
                  {workspace.root}
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.owner')}
            </div>
            <div className="flex items-center gap-2 min-w-0 text-[length:var(--fs-sm)] text-[var(--text-primary)]">
              <span className="text-[var(--text-secondary)]"><PlatformIcon /></span>
              <span className="truncate">{osUsername || t('activity.localUser')}</span>
              {workstream.name && (
                <span className="ml-auto text-[length:var(--fs-xs)] text-[var(--text-muted)] truncate max-w-[110px]" title={workstream.name}>
                  {workstream.name}
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.repos')}
            </div>
            {workspace.repos.length === 0 ? (
              <div className="text-[length:var(--fs-sm)] text-[var(--text-secondary)]">
                {t('overview.pureLocal')}
              </div>
            ) : (
              <div className="space-y-1">
                {workspace.repos.map((repo) => {
                  const full = repo.github ? `${repo.github.owner}/${repo.github.repo}` : repo.name
                  return (
                    <div
                      key={repo.id}
                      className="group flex items-center gap-2 rounded-[7px] bg-[var(--bg-surface)] px-2 py-1.5 min-w-0"
                    >
                      <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate" title={repo.path ?? full}>
                          {repo.name}
                        </div>
                        <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] truncate" title={full}>
                          {repo.github ? full : repo.path ?? repo.name}
                        </div>
                      </div>
                      {repo.github && (
                        <button
                          type="button"
                          onClick={() => void window.rail.openExternal(`https://github.com/${full}`)}
                          title={t('common.openInGithub')}
                          className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void removeRepo(repo.id)}
                        title={t('properties.removeRepo')}
                        aria-label={t('properties.removeRepo')}
                        className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-hover)] shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={repoBusy}
                onClick={() => void addLocalRepo()}
                className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <Plus className="w-3 h-3" />
                {t('properties.addLocalRepo')}
              </button>
              <button
                type="button"
                disabled={repoBusy}
                onClick={() => setRemoteOpen((open) => !open)}
                className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <Plus className="w-3 h-3" />
                {t('properties.linkRemoteRepo')}
              </button>
            </div>
            {remoteOpen && (
              <div className="rounded-[8px] bg-[var(--bg-surface)] p-2 space-y-2">
                <RemoteRepoPicker
                  accounts={snapshot?.accounts ?? []}
                  repos={snapshot?.repos ?? []}
                  repoLocalPaths={snapshot?.repoLocalPaths}
                  selected={pendingRemote}
                  onChange={setPendingRemote}
                  linkedRepos={workspace.githubRepos}
                  onRefresh={refreshAccountRepos
                    ? async (login) => { await refreshAccountRepos(login) }
                    : undefined}
                  onOpenSettings={setSettingsOpen ? () => setSettingsOpen(true) : undefined}
                  disabled={repoBusy}
                />
                {pendingRemote.length > 0 && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void addGithubRepos()}
                      disabled={repoBusy}
                      className="h-[26px] px-2 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-medium shrink-0"
                    >
                      {t('properties.addRepo')}
                    </button>
                  </div>
                )}
              </div>
            )}
            {repoError && (
              <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{repoError}</div>
            )}
          </div>
        </div>
      </section>

      <TaskIssueLinker workspace={workspace} workstreamId={workstream.id || undefined} />

      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
            <MapPin className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            {t('properties.localDir')}
          </h2>
          {workspace.missing && (
            <span className="text-[length:var(--fs-xs)] font-medium px-1.5 py-[1px] rounded bg-[var(--bg-surface)] text-[var(--text-muted)]">
              {t('sidebar.missingDirectory')}
            </span>
          )}
        </div>

        <div className="rounded-[7px] bg-[var(--bg-surface)] px-2.5 py-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)] break-all select-text">
          {workspace.root}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void openDirectory()}
            className="inline-flex items-center gap-1 h-[27px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
          >
            <FolderOpen className="w-3 h-3" />
            {t('properties.openDir')}
          </button>
          <button
            type="button"
            onClick={() => void startRelocate()}
            className="inline-flex items-center gap-1 h-[27px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
          >
            <FolderSearch className="w-3 h-3" />
            {t('properties.relocateDir')}
          </button>
          <button
            type="button"
            onClick={() => void removeFromList()}
            className="inline-flex items-center gap-1 h-[27px] px-2 rounded-[6px] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-red-500 hover:bg-[var(--bg-hover)]"
          >
            <Trash2 className="w-3 h-3" />
            {t('properties.removeFromList')}
          </button>
        </div>

        {relocating && (
          <div className="space-y-2 pt-1 border-t border-[var(--border-subtle)]">
            <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
              {scanning ? t('properties.relocateScanning') : t('properties.relocateCandidates')}
            </div>
            {!scanning && candidates && candidates.length > 0 && (
              <div className="space-y-1">
                {candidates.map((path) => (
                  <button
                    key={path}
                    type="button"
                    onClick={() => void relocateTo(path)}
                    title={path}
                    className="block w-full text-left rounded-[7px] px-2 py-1.5 text-[length:var(--fs-xs)] text-[var(--accent-text)] hover:bg-[var(--bg-hover)] break-all"
                  >
                    {path}
                  </button>
                ))}
              </div>
            )}
            {!scanning && candidates && candidates.length === 0 && (
              <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                {t('properties.relocateNoCandidates')}
              </div>
            )}
            <button
              type="button"
              onClick={() => void chooseRelocateManually()}
              className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <FolderOpen className="w-3 h-3" />
              {t('properties.relocateManual')}
            </button>
            {relocateError && (
              <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{relocateError}</div>
            )}
          </div>
        )}
      </section>
    </aside>
  )
}
