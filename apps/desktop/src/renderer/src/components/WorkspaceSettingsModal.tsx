import React, { useEffect, useRef, useState } from 'react'
import { FolderGit2, FolderOpen, FolderSearch, Palette, Trash2, X } from 'lucide-react'
import { toRemoteWorkspaceRepoInput, type PendingRemoteRepo } from '../../../shared/remote-repos'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountRepoLabel } from './AccountRepoLabel'
import { IconPicker, WorkspaceBadgeIcon } from './ProjectIcon'
import { RemoteRepoPicker } from './RemoteRepoPicker'

export function WorkspaceSettingsModal(): React.ReactElement | null {
  const { t } = useI18n()
  const {
    snapshot,
    workspaces,
    workspaceSettingsRoot,
    setWorkspaceSettingsRoot,
    renameWorkspace,
    setWorkspaceIdentity,
    addWorkspaceRepo,
    removeWorkspaceRepo,
    removeWorkspace,
    relocateWorkspace,
    relocationCandidates,
    refreshAccountRepos,
    setSettingsOpen,
    showToast
  } = useRailStore()

  const workspace = workspaceSettingsRoot
    ? workspaces.find((item) => item.root === workspaceSettingsRoot) ?? null
    : null
  const open = Boolean(workspace)

  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [nameBusy, setNameBusy] = useState(false)
  const [pickerStyle, setPickerStyle] = useState<React.CSSProperties | null>(null)
  const [relocating, setRelocating] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [candidates, setCandidates] = useState<string[] | null>(null)
  const [relocateError, setRelocateError] = useState<string | null>(null)
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [pendingRemote, setPendingRemote] = useState<PendingRemoteRepo[]>([])
  const [remoteError, setRemoteError] = useState<string | null>(null)
  const [repoBusy, setRepoBusy] = useState(false)
  const badgeRef = useRef<HTMLButtonElement>(null)

  const close = (): void => {
    if (nameBusy || repoBusy) return
    setWorkspaceSettingsRoot(null)
  }

  useEscapeLayer(open, close, true)

  useEffect(() => {
    if (!workspace) return
    setName(workspace.name)
    setNameError(null)
    setNameBusy(false)
    setPickerStyle(null)
    setRelocating(false)
    setScanning(false)
    setCandidates(null)
    setRelocateError(null)
    setRemoteOpen(false)
    setPendingRemote([])
    setRemoteError(null)
    setRepoBusy(false)
    // Reset only when switching workspace roots so remote/name edits survive list updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace?.root])

  if (!workspace) return null

  const accounts = snapshot?.accounts ?? []

  const saveName = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 120) {
      setNameError(t('workspaceSettings.nameInvalid'))
      return
    }
    if (trimmed === workspace.name) return
    setNameBusy(true)
    setNameError(null)
    try {
      await renameWorkspace(workspace.root, trimmed)
      setName(trimmed)
    } catch (error) {
      setNameError(error instanceof Error ? error.message : String(error))
    } finally {
      setNameBusy(false)
    }
  }

  const togglePicker = (): void => {
    if (pickerStyle) {
      setPickerStyle(null)
      return
    }
    const rect = badgeRef.current?.getBoundingClientRect()
    if (!rect) return
    const width = 304
    setPickerStyle({
      position: 'fixed',
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 396)),
      zIndex: 70
    })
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
      setScanning(false)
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

  const removeRepo = async (id: string): Promise<void> => {
    try {
      await removeWorkspaceRepo(workspace.root, id)
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
    }
  }

  const addSelectedRemoteRepos = async (): Promise<void> => {
    if (pendingRemote.length === 0 || repoBusy) return
    setRepoBusy(true)
    setRemoteError(null)
    try {
      for (const item of pendingRemote) {
        await addWorkspaceRepo(workspace.root, toRemoteWorkspaceRepoInput(item))
      }
      setPendingRemote([])
      setRemoteOpen(false)
    } catch (error) {
      setRemoteError(error instanceof Error ? error.message : String(error))
    } finally {
      setRepoBusy(false)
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
        aria-label={t('workspaceSettings.title')}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[580px] max-h-[min(86vh,760px)] flex flex-col rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] overflow-hidden"
      >
        <div className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b border-[var(--border-subtle)]">
          <h2 className="text-[length:var(--fs-title)] font-semibold text-[var(--text-primary)]">
            {t('workspaceSettings.title')}
          </h2>
          <button
            type="button"
            onClick={close}
            disabled={nameBusy || repoBusy}
            aria-label={t('common.close')}
            className="w-[28px] h-[28px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <section className="space-y-1.5">
            <label
              htmlFor="workspace-settings-name"
              className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]"
            >
              {t('workspaceSettings.nameLabel')}
            </label>
            <form onSubmit={(event) => void saveName(event)} className="flex items-center gap-2">
              <input
                id="workspace-settings-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setNameError(null)
                }}
                disabled={nameBusy}
                className={`flex-1 min-w-0 h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60 ${
                  nameError
                    ? 'border-red-500/60 focus:border-red-500'
                    : 'border-[var(--border-subtle)] focus:border-[var(--accent)]'
                }`}
              />
              <button
                type="submit"
                disabled={nameBusy || !name.trim()}
                className="h-[34px] px-3 rounded-[8px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium shrink-0"
              >
                {t('workspaceSettings.saveName')}
              </button>
            </form>
            {nameError && <div className="text-[length:var(--fs-xs)] text-red-500">{nameError}</div>}
          </section>

          <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('workspaceSettings.iconLabel')}
            </div>
            <button
              ref={badgeRef}
              type="button"
              onClick={togglePicker}
              aria-label={t('overview.changeIcon')}
              className="inline-flex items-center gap-2 h-[34px] px-2.5 rounded-[8px] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]"
            >
              <WorkspaceBadgeIcon id={workspace.icon} color={workspace.color} size={22} />
              <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">
                {workspace.name}
              </span>
              <Palette className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
            {pickerStyle && (
              <IconPicker
                kind="workspace"
                iconId={workspace.icon}
                colorId={workspace.color}
                style={pickerStyle}
                onPickIcon={(iconId) => {
                  void setWorkspaceIdentity(workspace.root, { icon: iconId }).catch(() => {})
                }}
                onPickColor={(color) => {
                  void setWorkspaceIdentity(workspace.root, { color }).catch(() => {})
                }}
                onClose={() => setPickerStyle(null)}
              />
            )}
          </section>

          <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.localDir')}
            </div>
            <div className="flex items-center gap-2 min-w-0">
              <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span
                className="text-[length:var(--fs-meta)] text-[var(--text-primary)] truncate"
                title={workspace.root}
              >
                {workspace.root}
              </span>
              {workspace.missing && (
                <span className="shrink-0 text-[10.5px] font-medium px-1.5 py-[1px] rounded bg-[var(--bg-surface)] text-[var(--text-muted)]">
                  {t('sidebar.missingDirectory')}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void openDirectory()}
                className="inline-flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <FolderOpen className="w-3 h-3" />
                {t('properties.openDir')}
              </button>
              <button
                type="button"
                onClick={() => void startRelocate()}
                disabled={scanning}
                className="inline-flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
              >
                <FolderSearch className="w-3 h-3" />
                {t('properties.relocateDir')}
              </button>
              <button
                type="button"
                onClick={() => void removeFromList()}
                className="ml-auto inline-flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-xs)] font-medium text-red-500 hover:bg-red-500/10"
              >
                <Trash2 className="w-3 h-3" />
                {t('properties.removeFromList')}
              </button>
            </div>
            {relocating && (
              <div className="rounded-[8px] bg-[var(--bg-surface)] p-2.5 space-y-1.5">
                {scanning && (
                  <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                    {t('properties.relocateScanning')}
                  </div>
                )}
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
                  className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-elevated)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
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

          <section className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
            <div className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.repos')}
            </div>
            {workspace.repos.length === 0 ? (
              <div className="text-[length:var(--fs-sm)] text-[var(--text-secondary)]">
                {t('workspaceSettings.reposEmpty')}
              </div>
            ) : (
              <div className="space-y-1">
                {workspace.repos.map((repo) => {
                  const login = repo.github ? (repo.github.accountLogin ?? repo.github.owner) : undefined
                  const account = login
                    ? accounts.find((item) => item.login.toLowerCase() === login.toLowerCase())
                    : undefined
                  const subtitle = [
                    repo.github ? `${repo.github.owner}/${repo.github.repo}` : null,
                    repo.path && repo.path !== '.' ? repo.path : null
                  ].filter(Boolean).join(' · ')
                  return (
                    <div
                      key={repo.id}
                      className="group flex items-center gap-2 rounded-[7px] bg-[var(--bg-surface)] px-2 py-1.5 min-w-0"
                    >
                      {repo.github ? (
                        <AccountRepoLabel
                          login={login}
                          avatarUrl={account?.avatarUrl}
                          repoName={repo.name}
                          className="min-w-0 flex-1"
                        />
                      ) : (
                        <>
                          <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                          <div className="min-w-0 flex-1">
                            <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate">
                              {repo.name}
                            </div>
                          </div>
                        </>
                      )}
                      <span className="shrink-0 text-[10px] px-1 py-[1px] rounded bg-[var(--bg-elevated)] text-[var(--text-muted)]">
                        {repo.path
                          ? t('workspaceSettings.localRepoBadge')
                          : t('workspaceSettings.remoteRepoBadge')}
                      </span>
                      {subtitle && (
                        <span
                          className="hidden sm:block max-w-[160px] shrink truncate text-[length:var(--fs-xs)] text-[var(--text-muted)]"
                          title={subtitle}
                        >
                          {subtitle}
                        </span>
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
            <button
              type="button"
              onClick={() => setRemoteOpen((value) => !value)}
              className="inline-flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              {remoteOpen ? t('workspaceSettings.doneAdding') : t('workspaceSettings.addRemoteRepos')}
            </button>
            {remoteOpen && (
              <div className="rounded-[8px] bg-[var(--bg-surface)] p-2.5 space-y-2.5">
                <RemoteRepoPicker
                  accounts={accounts}
                  repos={snapshot?.repos ?? []}
                  repoLocalPaths={snapshot?.repoLocalPaths}
                  selected={pendingRemote}
                  onChange={setPendingRemote}
                  linkedRepos={workspace.githubRepos}
                  onRefresh={async (login) => { await refreshAccountRepos(login) }}
                  onOpenSettings={() => setSettingsOpen(true)}
                  disabled={repoBusy}
                />
                {remoteError && (
                  <div className="text-[length:var(--fs-xs)] text-red-500">{remoteError}</div>
                )}
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void addSelectedRemoteRepos()}
                    disabled={repoBusy || pendingRemote.length === 0}
                    className="h-[28px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-medium"
                  >
                    {t('properties.addRepo')}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
