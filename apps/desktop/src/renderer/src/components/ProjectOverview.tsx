import React, { useEffect, useMemo, useState } from 'react'
import {
  Bot,
  ExternalLink,
  FolderGit2,
  Lock,
  Plus,
  RefreshCw,
  Terminal
} from 'lucide-react'
import type { WorkstreamBrief } from '@rail/core/brief'
import { getProjectMilestones } from '../../../shared/helpers'
import {
  buildOverviewConfigModel,
  normalizeProjectIconId,
  resolveAutoSyncState,
  resolveHostAutoSyncState,
  type WorkerProfileLike
} from '../../../shared/project-views'
import { loadProjectOverviewData } from '../../../shared/project-workspace'
import type { RailIssue, RailProject, WorkstreamProject } from '../../../shared/types'
import { isRetryableUserError, resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { ProjectIcon, ProjectIconPicker } from './ProjectIcon'
import { ProgressRingPill, StatusIcon } from './StatusIcons'

export function ProjectOverview({
  project,
  workspace = null,
  issues,
  compact = false,
  boardId,
  githubProjectId = null
}: {
  project: RailProject
  workspace?: WorkstreamProject | null
  issues: RailIssue[]
  compact?: boolean
  boardId?: string
  githubProjectId?: string | null
}): React.ReactElement {
  const { t } = useI18n()
  const {
    snapshot,
    localRevision,
    projectNotes,
    setProjectNote,
    selectIssue,
    openCreateIssueModal,
    workflowSyncByProjectId,
    workflowSyncBusyByProjectId,
    workflowSyncErrorByProjectId,
    checkProjectWorkflowSync,
    setupProjectWorkflowSync,
    projectIcons,
    setProjectIcon
  } = useRailStore()

  const [iconPickerOpen, setIconPickerOpen] = useState(false)
  const [brief, setBrief] = useState<WorkstreamBrief | null>(null)
  const [profile, setProfile] = useState<WorkerProfileLike | null>(null)
  const [autoSyncOnTaskUpdate, setAutoSyncOnTaskUpdate] = useState<boolean | null>(null)
  const root = workspace?.workspaceRoot ?? null

  useEffect(() => {
    if (!root) {
      setBrief(null)
      setProfile(null)
      setAutoSyncOnTaskUpdate(null)
      return
    }
    const api = window.rail.workstream
    let request = 0
    const load = async (): Promise<void> => {
      const id = ++request
      try {
        const data = await loadProjectOverviewData(api, root, boardId)
        if (id !== request) return
        setBrief(data.brief)
        setProfile(data.profile)
        setAutoSyncOnTaskUpdate(data.autoSyncOnTaskUpdate)
      } catch {
        if (id === request) {
          setBrief(null)
          setProfile(null)
          setAutoSyncOnTaskUpdate(null)
        }
      }
    }
    const unsubscribe = api.onUpdated((event) => {
      if (event.scope === 'project' && event.workspaceRoot === root && event.boardId === boardId) {
        void load()
      }
    })
    let disposed = false
    void api
      .watchProject(root, boardId)
      .then(() => {
        if (!disposed) void load()
      })
      .catch(() => {
        if (!disposed) {
          setBrief(null)
          setProfile(null)
          setAutoSyncOnTaskUpdate(null)
          void load()
        }
      })
    return () => {
      disposed = true
      request++
      unsubscribe()
      void api.watchProject(null)
    }
  }, [root, boardId, localRevision])

  const wfStatus = githubProjectId ? workflowSyncByProjectId[githubProjectId] ?? null : null
  const wfBusy = githubProjectId ? workflowSyncBusyByProjectId[githubProjectId] : undefined
  const wfError = githubProjectId ? workflowSyncErrorByProjectId[githubProjectId] ?? null : null

  useEffect(() => {
    if (!githubProjectId) return
    void checkProjectWorkflowSync(githubProjectId, {
      expectedRepo: project.defaultRepoNameWithOwner
    })
  }, [githubProjectId, project.defaultRepoNameWithOwner, checkProjectWorkflowSync])

  const storedNote = projectNotes[project.id]
  const currentDescription = storedNote !== undefined ? storedNote : project.shortDescription || ''
  const [editingDesc, setEditingDesc] = useState(false)
  const [draftDesc, setDraftDesc] = useState(currentDescription)

  const preferredCli = snapshot?.settings.preferredAgentCli ?? null
  const effectiveProfile = useMemo<WorkerProfileLike | null>(
    () => profile ?? (preferredCli ? { provider: preferredCli } : null),
    [profile, preferredCli]
  )
  const config = useMemo(
    () =>
      buildOverviewConfigModel({
        project,
        workspace,
        projects: snapshot?.projects ?? [],
        taskSource: brief?.state?.taskSource,
        orchestratorHost: brief?.state?.orchestratorHost ?? null,
        profile: effectiveProfile
      }),
    [
      project,
      workspace,
      snapshot?.projects,
      brief?.state?.taskSource,
      brief?.state?.orchestratorHost,
      effectiveProfile
    ]
  )

  const autoSyncState = useMemo(() => {
    if (githubProjectId) {
      return resolveAutoSyncState({
        repo: config.showGithub ? config.repoNameWithOwner : null,
        busy: wfBusy,
        status: wfStatus
      })
    }
    const gh = brief?.state?.githubProject
    return resolveHostAutoSyncState({
      showGithub: config.showGithub,
      enabled: gh?.enabled,
      autoSyncOnTaskUpdate,
      syncing: gh?.syncing
    })
  }, [
    githubProjectId,
    config.showGithub,
    config.repoNameWithOwner,
    wfBusy,
    wfStatus,
    brief?.state?.githubProject,
    autoSyncOnTaskUpdate
  ])

  const milestones = useMemo(() => getProjectMilestones(issues), [issues])

  const saveDescription = (): void => {
    setProjectNote(project.id, draftDesc)
    setEditingDesc(false)
  }

  const repoUrl = config.repoNameWithOwner
    ? `https://github.com/${config.repoNameWithOwner}`
    : null

  const autoSyncLabel =
    autoSyncState === 'active'
      ? t('overview.autoSyncActive')
      : autoSyncState === 'checking'
        ? t('properties.autoSyncChecking')
        : autoSyncState === 'enabling'
          ? t('properties.autoSyncEnabling')
          : autoSyncState === 'update'
            ? t('overview.autoSyncUpdate')
            : autoSyncState === 'enable'
              ? t('overview.autoSyncEnable')
              : t('overview.autoSyncOff')

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div
        className={`max-w-[720px] mx-auto ${
          compact ? 'px-4 py-5 space-y-5' : 'px-8 py-10 space-y-6'
        }`}
      >
        <div className="space-y-2.5">
          <div className="relative flex items-center gap-3">
            <button
              type="button"
              onClick={() => setIconPickerOpen((open) => !open)}
              aria-label={t('overview.changeIcon')}
              aria-expanded={iconPickerOpen}
              title={t('overview.changeIcon')}
              className="w-8 h-8 shrink-0 rounded-[8px] bg-[#E5A00D]/12 border border-[#E5A00D]/25 flex items-center justify-center hover:bg-[#E5A00D]/20 transition-colors"
            >
              <ProjectIcon id={projectIcons[project.id]} size={18} className="text-[#E5A00D]" />
            </button>
            <h1
              className={`font-bold tracking-tight text-[var(--text-primary)] truncate ${
                compact ? 'text-[19px]' : 'text-[22px]'
              }`}
            >
              {project.title}
            </h1>
            {iconPickerOpen && (
              <ProjectIconPicker
                currentId={normalizeProjectIconId(projectIcons[project.id])}
                onPick={(iconId) => {
                  setIconPickerOpen(false)
                  void setProjectIcon(project.id, iconId)
                }}
                onClose={() => setIconPickerOpen(false)}
              />
            )}
          </div>

          {project.shortDescription && (
            <p className="text-[length:var(--fs-base)] text-[var(--text-secondary)] leading-relaxed">
              {project.shortDescription}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[length:var(--fs-meta)]">
          <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium">
            {config.showGithub ? (
              <FolderGit2 className="w-3 h-3 text-[var(--text-muted)]" />
            ) : (
              <Lock className="w-3 h-3 text-[var(--text-muted)]" />
            )}
            <span>{t(config.modeLabelKey)}</span>
          </span>

          <span
            className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium"
            title={t('overview.hostLabel')}
          >
            <Bot className="w-3 h-3 text-[var(--text-muted)]" />
            <span>{config.orchestratorHost ?? t('overview.hostUnmanaged')}</span>
          </span>

          <span
            className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] font-medium"
            title={t('overview.workerLabel')}
          >
            <Terminal className="w-3 h-3 text-[var(--text-muted)]" />
            <span className="truncate max-w-[260px]">
              {config.worker ? config.worker.text : t('overview.workerUnset')}
            </span>
          </span>

          {config.showGithub && config.repoNameWithOwner && (
            <button
              type="button"
              onClick={() => {
                if (repoUrl) void window.rail.openExternal(repoUrl)
              }}
              className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium max-w-full min-w-0 transition-colors"
              title={config.repoNameWithOwner}
            >
              <FolderGit2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <span className="truncate">{config.repoNameWithOwner}</span>
            </button>
          )}

          {config.showGithub && config.projectUrl && (
            <button
              type="button"
              onClick={() => void window.rail.openExternal(config.projectUrl!)}
              className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium transition-colors"
              title={t('overview.boardLink')}
            >
              <ExternalLink className="w-3 h-3 text-[var(--text-muted)]" />
              <span>{t('overview.boardLink')}</span>
            </button>
          )}

          {config.showGithub &&
            (autoSyncState === 'enable' || autoSyncState === 'update') &&
            githubProjectId ? (
              <button
                type="button"
                disabled={wfBusy === 'setting_up'}
                onClick={() => void setupProjectWorkflowSync({ projectId: githubProjectId })}
                className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium disabled:opacity-45 transition-colors"
              >
                <RefreshCw className={`w-3 h-3 ${wfBusy === 'setting_up' ? 'animate-spin' : ''}`} />
                <span>{autoSyncLabel}</span>
              </button>
            ) : config.showGithub ? (
              <span
                className={`inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full border font-medium ${
                  autoSyncState === 'active'
                    ? 'bg-[#22C55E]/12 border-[#22C55E]/25 text-[#22A06B]'
                    : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                <RefreshCw
                  className={`w-3 h-3 ${autoSyncState === 'checking' || autoSyncState === 'enabling' ? 'animate-spin' : ''}`}
                />
                <span>{autoSyncLabel}</span>
              </span>
            ) : null}
        </div>

        {wfError && (
          <div className="flex items-center gap-2 text-[length:var(--fs-meta)] leading-snug text-amber-600 dark:text-amber-400">
            <span className="break-words">
              {t(resolveUserErrorMessageKey(wfError.raw, wfError.context))}
            </span>
            {isRetryableUserError(wfError.raw) && (
              <button
                type="button"
                disabled={Boolean(wfBusy)}
                onClick={() => {
                  if (!githubProjectId) return
                  if (wfError.context === 'workflow_setup') {
                    void setupProjectWorkflowSync({ projectId: githubProjectId })
                  } else {
                    void checkProjectWorkflowSync(githubProjectId, {
                      expectedRepo: project.defaultRepoNameWithOwner,
                      force: true
                    })
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-current/25 hover:bg-amber-500/10 font-medium shrink-0 disabled:opacity-45 transition-colors"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${wfBusy ? 'animate-spin' : ''}`} />
                <span>{t('common.retry')}</span>
              </button>
            )}
          </div>
        )}

        <section className="space-y-2 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-secondary)]">
              {t('overview.description')}
            </h2>
            {!editingDesc && (
              <button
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
                onChange={(e) => setDraftDesc(e.target.value)}
                rows={4}
                placeholder={t('overview.descPlaceholder')}
                className="w-full p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[length:var(--fs-base)] text-[var(--text-primary)] outline-none resize-y"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => setEditingDesc(false)}
                  className="px-2.5 py-1 rounded-md text-[length:var(--fs-meta)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={saveDescription}
                  className="px-3 py-1 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-semibold"
                >
                  {t('overview.saveDesc')}
                </button>
              </div>
            </div>
          ) : (
            <div
              onClick={() => {
                setDraftDesc(currentDescription)
                setEditingDesc(true)
              }}
              className="rounded-[8px] px-3 py-2.5 -mx-3 hover:bg-[var(--bg-hover)] cursor-text text-[length:var(--fs-base)] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap transition-colors"
            >
              {currentDescription || (
                <span className="text-[var(--text-muted)]">{t('overview.descEmpty')}</span>
              )}
            </div>
          )}
        </section>

        {(config.showGithub || milestones.length > 0) && (
          <section className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center justify-between">
              <h2 className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-secondary)]">
                {t('properties.milestones')}
              </h2>
              <button
                onClick={() => openCreateIssueModal()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('overview.milestoneBadge')}</span>
              </button>
            </div>

            {milestones.length === 0 ? (
              <p className="text-[length:var(--fs-sm)] text-[var(--text-muted)] py-1">
                {t('overview.milestonesEmpty')}
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
                {milestones.map((node) => (
                  <button
                    key={node.issue.projectItemId}
                    onClick={() => selectIssue(node.issue.projectItemId)}
                    className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] text-left transition-colors"
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <StatusIcon statusName={node.issue.statusName} size={14} />
                      <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                        #{node.issue.number}
                      </span>
                      <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                        {node.issue.title}
                      </span>
                    </span>
                    <ProgressRingPill completed={node.progressCompleted} total={node.progressTotal} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  )
}
