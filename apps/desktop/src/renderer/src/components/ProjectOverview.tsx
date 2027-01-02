import React, { useEffect, useMemo, useState } from 'react'
import { Bot, ExternalLink, FolderGit2, Terminal } from 'lucide-react'
import type { WorkstreamBrief } from '@rail/core/brief'
import {
  formatWorkerProfileSummary,
  orchestratorHostLabel,
  type WorkerProfileLike
} from '../../../shared/project-views'
import {
  emptyLocalProjectData,
  resolveVisibleWorkstreamId,
  subscribeSharedProjectData
} from '../../../shared/project-workspace'
import { buildWorkspaceRepoDisplays } from '../../../shared/repo-display'
import type { LocalProjectData, RailWorkspace, WorkspaceWorkstream } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountRepoLabel } from './AccountRepoLabel'
import { LocalMilestonesCard } from './LocalMilestonesCard'
import { IconPicker, WorkstreamLineIcon, WorkspaceBadgeIcon } from './ProjectIcon'

function noteKey(root: string, streamId: string): string {
  return `rail.workstream.note.v1:${root}:${streamId}`
}

export function ProjectOverview({
  workspace,
  workstream,
  compact = false
}: {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
  compact?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const {
    snapshot,
    localRevision,
    selectedWorkspaceRoot,
    setWorkstreamIdentity
  } = useRailStore()
  const workstreamId = resolveVisibleWorkstreamId(workspace, workstream.id)
  const scopeKey = `${workspace.root}::${workstreamId ?? ''}`
  const [briefState, setBriefState] = useState<WorkstreamBrief | null>(null)
  const [profileState, setProfileState] = useState<WorkerProfileLike | null>(null)
  const [localState, setLocalState] = useState<LocalProjectData>(emptyLocalProjectData)
  const [dataScope, setDataScope] = useState(scopeKey)
  const [failed, setFailed] = useState(false)
  const [picker, setPicker] = useState<{ iconId: string; color: string; style: React.CSSProperties } | null>(null)
  const [editingDesc, setEditingDesc] = useState(false)
  const [localNote, setLocalNote] = useState('')
  const [draftDesc, setDraftDesc] = useState('')

  useEffect(() => {
    if (!workstreamId) {
      setDataScope(scopeKey)
      setBriefState(null)
      setProfileState(null)
      setLocalState(emptyLocalProjectData())
      setFailed(false)
      return
    }
    const api = window.rail.workstream
    setFailed(false)
    return subscribeSharedProjectData({
      api,
      root: workspace.root,
      workstreamId,
      revision: localRevision,
      onData: (data) => {
        setDataScope(scopeKey)
        setBriefState(data.brief)
        setProfileState(data.profile)
        setLocalState(data.local)
        setFailed(false)
      },
      onError: () => setFailed(true),
      onWatchError: () => setFailed(true)
    })
  }, [scopeKey, workspace.root, workstreamId, localRevision])

  const inScope = dataScope === scopeKey
  const brief = inScope ? briefState : null
  const profile = inScope ? profileState : null
  const local = inScope ? localState : emptyLocalProjectData()

  useEffect(() => {
    setPicker(null)
    setEditingDesc(false)
    setDraftDesc('')
    if (!workstreamId) {
      setLocalNote('')
      return
    }
    try {
      setLocalNote(localStorage.getItem(noteKey(workspace.root, workstreamId)) ?? '')
    } catch {
      setLocalNote('')
    }
  }, [workspace.root, workstreamId])

  const preferredCli = snapshot?.settings.preferredAgentCli ?? null
  const effectiveProfile = useMemo<WorkerProfileLike | null>(
    () => profile ?? (preferredCli ? { provider: preferredCli } : null),
    [profile, preferredCli]
  )
  const workerSummary = formatWorkerProfileSummary(effectiveProfile)
  const hostText = orchestratorHostLabel(brief?.state.orchestratorHost) ?? t('overview.hostUnmanaged')
  const currentDescription = localNote || workstream.description || brief?.workstream?.description || ''

  const repoDisplays = useMemo(
    () => buildWorkspaceRepoDisplays(workspace.repos, snapshot?.accounts),
    [workspace.repos, snapshot?.accounts]
  )

  const openPicker = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    setPicker({
      iconId: workstream.icon,
      color: workstream.color,
      style: {
        position: 'fixed',
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 312)),
        top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 396)),
        zIndex: 60
      }
    })
  }

  const saveDescription = (): void => {
    if (!workstreamId) return
    setLocalNote(draftDesc)
    try {
      localStorage.setItem(noteKey(workspace.root, workstreamId), draftDesc)
    } catch {
      // ignore storage errors
    }
    setEditingDesc(false)
  }

  if (!workstreamId) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
        <div className={`max-w-[720px] mx-auto ${compact ? 'px-4 py-5' : 'px-8 py-10'}`}>
          <div className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-5 text-[length:var(--fs-sm)] text-[var(--text-muted)]">
            {t('workspace.noWorkstream')}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
      <div className={`max-w-[720px] mx-auto ${compact ? 'px-4 py-5 space-y-5' : 'px-8 py-10 space-y-6'}`}>
        <div className="space-y-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={openPicker}
              aria-label={t('overview.changeIcon')}
              aria-expanded={Boolean(picker)}
              title={t('overview.changeIcon')}
              className="w-[32px] h-[32px] shrink-0 rounded-[9px] flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
            >
              <WorkstreamLineIcon
                id={workstream.icon}
                color={workstream.color}
                size={20}
                theme={snapshot?.settings.resolvedTheme ?? 'light'}
              />
            </button>
            <h1
              className={`font-bold tracking-tight text-[var(--text-primary)] truncate ${
                compact ? 'text-[19px]' : 'text-[22px]'
              }`}
            >
              {workstream.name}
            </h1>
            {picker && (
              <IconPicker
                kind="workstream"
                iconId={picker.iconId}
                colorId={picker.color}
                style={picker.style}
                onPickIcon={(iconId) => {
                  setPicker((state) => state ? { ...state, iconId } : state)
                  void setWorkstreamIdentity(workspace.root, workstream.id, { icon: iconId }).catch(() => {})
                }}
                onPickColor={(color) => {
                  setPicker((state) => state ? { ...state, color } : state)
                  void setWorkstreamIdentity(workspace.root, workstream.id, { color }).catch(() => {})
                }}
                onClose={() => setPicker(null)}
              />
            )}
          </div>

          {failed && (
            <p className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">{t('workspace.error')}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[length:var(--fs-meta)]">
          <button
            type="button"
            onClick={() => useRailStore.getState().selectWorkspace(selectedWorkspaceRoot ?? workspace.root)}
            className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium transition-colors"
            title={t('overview.workspaceLabel')}
          >
            <WorkspaceBadgeIcon id={workspace.icon} color={workspace.color} size={14} />
            <span className="text-[var(--text-muted)]">{t('overview.workspaceLabel')}</span>
            <span>{workspace.name}</span>
          </button>

          <div
            className="inline-flex flex-wrap items-center gap-1.5 min-h-[28px] px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium"
            title={t('overview.reposLabel')}
          >
            <FolderGit2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            <span className="text-[var(--text-muted)]">{t('overview.reposLabel')}</span>
            {repoDisplays.length === 0 ? (
              <span>{t('overview.onlyLocal')}</span>
            ) : (
              repoDisplays.map((repo) =>
                repo.isGitHub && repo.githubUrl ? (
                  <button
                    key={repo.id}
                    type="button"
                    onClick={() => void window.rail.openExternal(repo.githubUrl!)}
                    className="inline-flex items-center gap-1 min-w-0 h-[22px] px-1.5 rounded-full bg-[var(--bg-hover)] hover:bg-[var(--bg-active-nav)] text-[length:var(--fs-xs)] transition-colors"
                    title={repo.fullName ?? repo.name}
                  >
                    <AccountRepoLabel
                      login={repo.login ?? undefined}
                      avatarUrl={repo.avatarUrl}
                      repoName={repo.name}
                    />
                    <ExternalLink className="w-2.5 h-2.5 text-[var(--text-muted)] shrink-0" />
                  </button>
                ) : (
                  <span
                    key={repo.id}
                    title={repo.path ?? repo.name}
                    className="inline-flex items-center gap-1 min-w-0 h-[22px] px-1.5 rounded-full bg-[var(--bg-hover)] text-[length:var(--fs-xs)]"
                  >
                    <FolderGit2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                    <span className="truncate">{repo.name}</span>
                  </span>
                )
              )
            )}
          </div>

          <span
            className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium"
            title={t('overview.hostLabel')}
          >
            <Bot className="w-3 h-3 text-[var(--text-muted)]" />
            <span className="text-[var(--text-muted)]">{t('overview.hostLabel')}</span>
            <span>{hostText}</span>
          </span>

          <span
            className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium max-w-full min-w-0"
            title={t('overview.workerLabel')}
          >
            <Terminal className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
            <span className="text-[var(--text-muted)]">{t('overview.workerLabel')}</span>
            <span className="truncate">{workerSummary ? workerSummary.text : t('overview.workerUnset')}</span>
          </span>
        </div>

        <section className="space-y-2 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-secondary)]">
              {t('overview.description')}
            </h2>
            {!editingDesc && (
              <button
                type="button"
                onClick={() => {
                  setDraftDesc(currentDescription)
                  setEditingDesc(true)
                }}
                className="text-[length:var(--fs-meta)] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
              >
                {t('common.edit')}
              </button>
            )}
          </div>

          {editingDesc ? (
            <div className="space-y-2">
              <textarea
                value={draftDesc}
                onChange={(event) => setDraftDesc(event.target.value)}
                rows={4}
                placeholder={t('overview.descPlaceholder')}
                className="w-full p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[length:var(--fs-base)] text-[var(--text-primary)] outline-none resize-y"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingDesc(false)}
                  className="px-2.5 py-1 rounded-md text-[length:var(--fs-meta)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={saveDescription}
                  className="px-3 py-1 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-semibold"
                >
                  {t('overview.saveDesc')}
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraftDesc(currentDescription)
                setEditingDesc(true)
              }}
              className="w-full text-left rounded-[8px] px-3 py-2.5 -mx-3 hover:bg-[var(--bg-hover)] text-[length:var(--fs-base)] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap transition-colors"
            >
              {currentDescription || (
                <span className="text-[var(--text-muted)]">{t('overview.descEmpty')}</span>
              )}
            </button>
          )}
        </section>

        <LocalMilestonesCard
          key={`${workspace.root}::${workstreamId}`}
          tasks={local.tasks}
          workspaceRoot={workspace.root}
          workstreamId={workstreamId}
          variant="full"
        />
      </div>
    </div>
  )
}
