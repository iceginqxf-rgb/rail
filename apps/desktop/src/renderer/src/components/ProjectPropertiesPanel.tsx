import React, { useEffect, useMemo, useState } from 'react'
import type { WorkstreamBrief } from '@rail/core/brief'
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  KeyRound,
  Lock,
  MapPin,
  Plus,
  RefreshCw,
  X
} from 'lucide-react'
import { compressHomePath, normalizeRepoKey } from '../../../shared/agent-dispatch'
import { boardAccountLogin, boardOwner } from '../../../shared/project-navigation'
import {
  getProjectMilestones,
  isCompletedStatus,
  isMilestoneCompleted,
  normalizeStatusKey
} from '../../../shared/helpers'
import {
  buildProjectPropertiesModel,
  buildRelocationCandidates,
  recoveryCandidatesFor
} from '../../../shared/project-views'
import type {
  IssueAssignee,
  IssueLabel,
  LocalBoard,
  ProjectFieldOption,
  RailIssue,
  RailProject,
  RepoSummary,
  WorkstreamProject
} from '../../../shared/types'
import { isRetryableUserError, resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountAvatar, PlatformIcon } from './AccountAvatar'
import {
  formatShortDate,
  MiniProgressRing,
  StatusIcon,
  UnassignedAvatar
} from './StatusIcons'

type BreakdownTab = 'assignees' | 'labels'

const MILESTONE_PREVIEW_LIMIT = 4

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export function ProjectPropertiesPanel({
  project,
  workspace = null,
  boardId,
  githubProjectId = project.id,
  issues,
  repos
}: {
  project: RailProject
  workspace?: WorkstreamProject | null
  boardId?: string
  githubProjectId?: string | null
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  repos: RepoSummary[]
}): React.ReactElement {
  const {
    snapshot,
    setProjectDefaultRepo,
    setActiveTab,
    addFilter,
    selectIssue,
    openCreateIssueModal,
    workflowSyncByProjectId,
    workflowSyncBusyByProjectId,
    workflowSyncErrorByProjectId,
    checkProjectWorkflowSync,
    setupProjectWorkflowSync,
    setRepoLocalPath,
    showToast,
    recoveries,
    osUsername,
    loadOsIdentity,
    relocateWorkspace
  } = useRailStore()

  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('assignees')
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({})
  const [milestonesExpanded, setMilestonesExpanded] = useState(false)
  const [showCustomPat, setShowCustomPat] = useState(false)
  const [customPat, setCustomPat] = useState('')
  const [brief, setBrief] = useState<WorkstreamBrief | null>(null)
  const [relocateOpen, setRelocateOpen] = useState(false)
  const [relocateLoading, setRelocateLoading] = useState(false)
  const [relocateCandidates, setRelocateCandidates] = useState<string[]>([])
  const [relocateBusyPath, setRelocateBusyPath] = useState<string | null>(null)
  const { t, resolvedLanguage: lang } = useI18n()
  const root = workspace?.workspaceRoot ?? null

  useEffect(() => {
    setMilestonesExpanded(false)
    setRelocateOpen(false)
    setRelocateCandidates([])
  }, [project.id])

  useEffect(() => {
    if (!root) {
      setBrief(null)
      return
    }
    let alive = true
    void window.rail.workstream
      .getProjectBrief(root, boardId)
      .then((value) => {
        if (alive) setBrief(value)
      })
      .catch(() => {
        if (alive) setBrief(null)
      })
    return () => {
      alive = false
    }
  }, [root, boardId])

  const wfStatus = githubProjectId ? workflowSyncByProjectId[githubProjectId] ?? null : null
  const wfBusy = githubProjectId ? workflowSyncBusyByProjectId[githubProjectId] : undefined
  const wfChecking = wfBusy === 'checking' && !wfStatus
  const wfSettingUp = wfBusy === 'setting_up'
  const wfError = githubProjectId ? workflowSyncErrorByProjectId[githubProjectId] ?? null : null

  useEffect(() => {
    if (!githubProjectId) return
    void checkProjectWorkflowSync(githubProjectId, {
      expectedRepo: project.defaultRepoNameWithOwner
    })
  }, [githubProjectId, project.defaultRepoNameWithOwner, checkProjectWorkflowSync])

  const handleSetupWorkflow = async (overridePat?: string): Promise<void> => {
    if (!githubProjectId) return
    const res = await setupProjectWorkflowSync({
      projectId: githubProjectId,
      customSecretToken: overridePat?.trim() || undefined
    })
    if (res && overridePat?.trim()) {
      setCustomPat('')
      setShowCustomPat(false)
    }
  }

  const hostBoard = workspace?.hostBoard ?? workspace?.board
  const resolvedHostLogin = hostBoard
    ? boardAccountLogin(hostBoard, snapshot?.projects ?? [], snapshot?.accounts ?? []) ??
      workspace?.hostBoard?.accountLogin ??
      workspace?.board?.accountLogin ??
      null
    : null
  const resolvedLogin = project.accountLogin || resolvedHostLogin || ''
  const account = snapshot?.accounts.find(
    (a) => a.login.toLowerCase() === resolvedLogin.toLowerCase()
  )
  const accRepos = repos.filter((r) => r.accountLogin === resolvedLogin)
  const boundLocalPath = project.defaultRepoNameWithOwner
    ? snapshot?.repoLocalPaths?.[normalizeRepoKey(project.defaultRepoNameWithOwner)] ?? null
    : null
  const propertiesModel = useMemo(
    () =>
      buildProjectPropertiesModel({
        project,
        workspace,
        projects: snapshot?.projects ?? [],
        knownAccounts: snapshot?.accounts ?? [],
        taskSource: brief?.state?.taskSource,
        login: account?.login ?? resolvedHostLogin,
        avatarUrl: account?.avatarUrl ?? null,
        localUsername: osUsername,
        platform: typeof window !== 'undefined' ? window.rail?.platform : '',
        localPath: workspace?.workspaceRoot ?? boundLocalPath ?? null
      }),
    [
      project,
      workspace,
      snapshot?.projects,
      snapshot?.accounts,
      brief?.state?.taskSource,
      account?.login,
      account?.avatarUrl,
      resolvedHostLogin,
      osUsername,
      boundLocalPath
    ]
  )

  useEffect(() => {
    if (propertiesModel.mode === 'private' && !osUsername) void loadOsIdentity()
  }, [propertiesModel.mode, osUsername, loadOsIdentity])

  const expectedBoard = useMemo<LocalBoard | null>(() => {
    const repo = propertiesModel.repoNameWithOwner
    if (!repo) return null
    const board = workspace?.hostBoard ?? workspace?.board
    if (board?.repo && normalizeRepoKey(board.repo) === normalizeRepoKey(repo)) {
      return {
        id: board.id,
        number: board.number,
        ...(board.owner ? { owner: board.owner } : {}),
        repo
      }
    }
    if (project.number > 0) {
      const owner = boardOwner(project)
      return {
        id: project.id,
        number: project.number,
        ...(owner ? { owner } : {}),
        repo
      }
    }
    return { id: '', number: 0, repo }
  }, [propertiesModel.repoNameWithOwner, workspace?.hostBoard, workspace?.board, project])

  const scanRelocateCandidates = async (): Promise<string[]> => {
    const repo = propertiesModel.repoNameWithOwner
    const recoveryPaths = recoveryCandidatesFor(recoveries, {
      repo,
      path: propertiesModel.localPath,
      title: project.title,
      board: expectedBoard
    })
    let scanned: string[] = []
    try {
      scanned = await window.rail.scanLocalCandidates({
        name: project.title,
        repo,
        currentPath: propertiesModel.localPath,
        boardId: expectedBoard?.id || null,
        boardNumber: expectedBoard?.number || null,
        boardOwner: expectedBoard?.owner || null
      })
    } catch {
      scanned = []
    }
    return buildRelocationCandidates({
      currentPath: propertiesModel.localPath,
      candidates: recoveryPaths,
      scanned
    })
  }

  const toggleRelocate = async (): Promise<void> => {
    if (relocateOpen) {
      setRelocateOpen(false)
      return
    }
    setRelocateOpen(true)
    setRelocateLoading(true)
    try {
      setRelocateCandidates(await scanRelocateCandidates())
    } finally {
      setRelocateLoading(false)
    }
  }

  const applyCandidate = async (candidate: string): Promise<void> => {
    setRelocateBusyPath(candidate)
    try {
      if (propertiesModel.showRepo && propertiesModel.repoNameWithOwner) {
        const res = await relocateWorkspace({
          currentPath: propertiesModel.localPath,
          replacement: candidate,
          repo: propertiesModel.repoNameWithOwner,
          title: project.title,
          board: expectedBoard
        })
        showToast(t('toast.repoBound', { path: compressHomePath(res.root) }))
        setRelocateOpen(false)
      } else if (propertiesModel.localPath) {
        await relocateWorkspace({
          currentPath: propertiesModel.localPath,
          replacement: candidate,
          title: project.title
        })
        setRelocateOpen(false)
      }
    } catch {
      showToast(t('workspace.error'), 'waiting')
    } finally {
      setRelocateBusyPath(null)
    }
  }

  const pickManualDirectory = async (): Promise<void> => {
    if (propertiesModel.showRepo && propertiesModel.repoNameWithOwner) {
      try {
        const picked = await window.rail.pickLocalRepoDir(propertiesModel.repoNameWithOwner)
        if (picked.canceled || !picked.path) return
        if (!picked.validation?.valid || picked.validation.remoteMatches === false) {
          showToast(t('workspace.error'), 'waiting')
          return
        }
        const res = await relocateWorkspace({
          currentPath: propertiesModel.localPath,
          replacement: picked.validation.repoRoot ?? picked.path,
          repo: propertiesModel.repoNameWithOwner,
          title: project.title,
          board: expectedBoard
        })
        showToast(t('toast.repoBound', { path: compressHomePath(res.root) }))
        setRelocateOpen(false)
      } catch {
        showToast(t('workspace.error'), 'waiting')
      }
      return
    }
    try {
      const picked = await window.rail.pickLocalRepoDir()
      if (picked.canceled || !picked.path) return
      if (propertiesModel.localPath) {
        await relocateWorkspace({
          currentPath: propertiesModel.localPath,
          replacement: picked.path,
          title: project.title
        })
      }
      setRelocateOpen(false)
    } catch {
      showToast(t('workspace.error'), 'waiting')
    }
  }

  const stats = useMemo(() => {
    const scope = issues.length
    let started = 0
    let completed = 0

    for (const issue of issues) {
      const key = normalizeStatusKey(issue.statusName || 'Todo')
      if (issue.state === 'CLOSED' || isCompletedStatus(issue.statusName || 'Todo')) {
        completed++
      } else if (key === 'in_progress' || key === 'in_review') {
        started++
      }
    }

    const completedPct = scope > 0 ? Math.round((completed / scope) * 100) : 0
    const startedPct = scope > 0 ? Math.round((started / scope) * 100) : 0
    return { scope, started, completed, completedPct, startedPct }
  }, [issues])

  const milestones = useMemo(() => getProjectMilestones(issues), [issues])
  const hasMoreMilestones = milestones.length > MILESTONE_PREVIEW_LIMIT
  const visibleMilestones =
    hasMoreMilestones && !milestonesExpanded
      ? milestones.slice(0, MILESTONE_PREVIEW_LIMIT)
      : milestones
  const hiddenMilestoneCount = Math.max(0, milestones.length - MILESTONE_PREVIEW_LIMIT)

  const assigneeRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; avatarUrl?: string; total: number; completed: number }
    >()

    for (const issue of issues) {
      const assignees = parseJsonArray<IssueAssignee>(issue.assigneesJson)
      const isDone = issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)
      if (assignees.length === 0) {
        const cur = map.get('__unassigned__') ?? {
          key: '__unassigned__',
          label: t('common.unassigned'),
          total: 0,
          completed: 0
        }
        cur.total += 1
        if (isDone) cur.completed += 1
        map.set('__unassigned__', cur)
      } else {
        for (const a of assignees) {
          const cur = map.get(a.login) ?? {
            key: a.login,
            label: a.login,
            avatarUrl: a.avatarUrl,
            total: 0,
            completed: 0
          }
          cur.total += 1
          if (isDone) cur.completed += 1
          map.set(a.login, cur)
        }
      }
    }

    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
  }, [issues, t])

  const labelRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; color?: string; total: number; completed: number }
    >()

    for (const issue of issues) {
      const labels = parseJsonArray<IssueLabel>(issue.labelsJson)
      const isDone = issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)
      if (labels.length === 0) {
        const cur = map.get('__nolabel__') ?? {
          key: '__nolabel__',
          label: t('common.noLabel'),
          total: 0,
          completed: 0
        }
        cur.total += 1
        if (isDone) cur.completed += 1
        map.set('__nolabel__', cur)
      } else {
        for (const l of labels) {
          const cur = map.get(l.name) ?? {
            key: l.name,
            label: l.name,
            color: l.color,
            total: 0,
            completed: 0
          }
          cur.total += 1
          if (isDone) cur.completed += 1
          map.set(l.name, cur)
        }
      }
    }

    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
  }, [issues, t])

  const latestIssue = useMemo(
    () =>
      [...issues].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0] ?? null,
    [issues]
  )

  const toggleSection = (key: string) =>
    setCollapsedSections((s) => ({ ...s, [key]: !s[key] }))

  const activeEndY = Math.max(12, 74 - Math.round(stats.completedPct * 0.56))
  const startedEndY = Math.max(
    10,
    74 - Math.round((stats.completedPct + stats.startedPct) * 0.56)
  )

  return (
    <aside className="w-[352px] shrink-0 bg-transparent overflow-y-auto p-3 space-y-3 select-none">
      {/* Card 1: Properties */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('properties')}
            className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.title')}</span>
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.properties ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => openCreateIssueModal()}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('header.newIssueTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {!collapsedSections.properties && (
          <div className="space-y-2.5 text-[length:var(--fs-ui)]">
            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[length:var(--fs-sm)] font-medium">
                {t('properties.taskSource')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                {propertiesModel.showRepo ? (
                  <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                ) : (
                  <Lock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                )}
                <span>{t(propertiesModel.taskSourceKey)}</span>
              </span>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[length:var(--fs-sm)] font-medium">
                {t('properties.lead')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] min-w-0">
                {propertiesModel.lead.kind === 'github' && propertiesModel.lead.login ? (
                  <>
                    <AccountAvatar
                      login={propertiesModel.lead.login}
                      avatarUrl={propertiesModel.lead.avatarUrl ?? ''}
                    />
                    <span className="truncate">@{propertiesModel.lead.login}</span>
                  </>
                ) : (
                  <>
                    <PlatformIcon />
                    <span className="truncate">
                      {propertiesModel.lead.username || t('activity.localUser')}
                    </span>
                  </>
                )}
              </span>
            </div>

            {propertiesModel.showRepo && (
              <div className="grid grid-cols-[82px_1fr] items-center gap-2">
                <span className="text-[var(--text-muted)] text-[length:var(--fs-sm)] font-medium">
                  {t('properties.repo')}
                </span>
                <div className="flex items-center gap-1.5 min-w-0">
                  {accRepos.length > 0 && githubProjectId ? (
                    <select
                      value={project.defaultRepoId ?? ''}
                      onChange={(e) => {
                        const r = accRepos.find((item) => item.id === e.target.value)
                        void setProjectDefaultRepo(project.id, r?.id ?? null, r?.nameWithOwner ?? null)
                      }}
                      className="flex-1 min-w-0 h-[26px] -ml-1.5 px-1.5 rounded-md bg-transparent hover:bg-[var(--bg-hover)] border border-transparent hover:border-[var(--border-subtle)] focus:border-[var(--border-strong)] text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] focus:outline-none truncate transition-colors"
                      title={t('properties.repoTooltip')}
                    >
                      <option value="">{t('properties.unboundRepo')}</option>
                      {accRepos.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.nameWithOwner}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="truncate text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">
                      {propertiesModel.repoNameWithOwner ?? t('properties.unboundRepo')}
                    </span>
                  )}
                  {propertiesModel.githubUrl && (
                    <button
                      type="button"
                      onClick={() => void window.rail.openExternal(propertiesModel.githubUrl!)}
                      className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0 tabular-nums"
                      title={t('overview.boardLink')}
                    >
                      <span>#{project.number}</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            )}

            {(propertiesModel.localPath ||
              project.defaultRepoNameWithOwner ||
              propertiesModel.repoNameWithOwner) && (
              <div className="space-y-2">
                <div className="grid grid-cols-[82px_1fr] items-start gap-2">
                  <span className="pt-0.5 text-[var(--text-muted)] text-[length:var(--fs-sm)] font-medium">
                    {t('properties.localDir')}
                  </span>
                  <div className="min-w-0 space-y-1.5">
                    {propertiesModel.localPath ? (
                      <div className="flex items-center gap-1 min-w-0">
                        <span
                          className="flex-1 min-w-0 text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate"
                          title={propertiesModel.localPath}
                        >
                          {compressHomePath(propertiesModel.localPath)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (!propertiesModel.localPath) return
                            void window.rail.openLocalDirectory(propertiesModel.localPath).then((ok) => {
                              if (!ok) showToast(t('workspace.error'), 'waiting')
                            })
                          }}
                          className="inline-flex items-center gap-1 h-[24px] px-2 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] shrink-0 transition-colors"
                          title={t('properties.openDir')}
                        >
                          <FolderOpen className="w-3 h-3 text-[var(--text-muted)]" />
                          <span>{t('properties.openDir')}</span>
                        </button>
                        {propertiesModel.showRepo && project.defaultRepoNameWithOwner && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!project.defaultRepoNameWithOwner) return
                              void setRepoLocalPath(project.defaultRepoNameWithOwner, null)
                            }}
                            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                            title={t('properties.clearLocalDir')}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ) : (
                      <div />
                    )}

                    {propertiesModel.canRelocate ? (
                      <button
                        type="button"
                        onClick={() => void toggleRelocate()}
                        aria-expanded={relocateOpen}
                        className="inline-flex items-center gap-1.5 px-1.5 -ml-1.5 h-[24px] rounded-md hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <MapPin className="w-3 h-3 text-[var(--text-muted)]" />
                        <span>{t('properties.relocateDir')}</span>
                      </button>
                    ) : propertiesModel.showRepo && project.defaultRepoNameWithOwner ? (
                      <button
                        type="button"
                        onClick={() => void pickManualDirectory()}
                        className="inline-flex items-center gap-1.5 px-1.5 -ml-1.5 h-[24px] rounded-md hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                      >
                        <FolderOpen className="w-3 h-3 text-[var(--text-muted)]" />
                        <span>{t('properties.bindLocalDir')}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {relocateOpen && (
                  <div className="ml-[90px] p-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
                    {relocateLoading ? (
                      <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                        {t('properties.relocateScanning')}
                      </div>
                    ) : relocateCandidates.length > 0 ? (
                      <>
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">
                          {t('properties.relocateCandidates')}
                        </div>
                        {relocateCandidates.map((candidate) => (
                          <button
                            key={candidate}
                            type="button"
                            disabled={relocateBusyPath !== null}
                            onClick={() => void applyCandidate(candidate)}
                            className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md hover:bg-[var(--bg-hover)] text-left text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] disabled:opacity-45 transition-colors"
                            title={candidate}
                          >
                            <FolderGit2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                            <span className="truncate">{compressHomePath(candidate)}</span>
                          </button>
                        ))}
                      </>
                    ) : (
                      <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)] leading-snug">
                        {t('properties.relocateNoCandidates')}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={relocateBusyPath !== null}
                      onClick={() => void pickManualDirectory()}
                      className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-md hover:bg-[var(--bg-hover)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45 transition-colors"
                    >
                      <FolderOpen className="w-3 h-3 text-[var(--text-muted)]" />
                      <span>{t('properties.relocateManual')}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {propertiesModel.showRepo && githubProjectId && project.defaultRepoNameWithOwner && (
              <div className="space-y-2">
                <div className="grid grid-cols-[82px_1fr] items-center gap-2">
                  <span className="text-[var(--text-muted)] text-[length:var(--fs-sm)]">
                    {t('properties.autoSync')}
                  </span>
                  <div className="flex items-center gap-1.5 min-w-0">
                    {wfChecking ? (
                      <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                        {t('properties.autoSyncChecking')}
                      </span>
                    ) : wfStatus?.ready ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 h-[22px] px-2 rounded-full bg-[#22C55E]/12 text-[#22A06B] text-[length:var(--fs-meta)] font-medium">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                          <span>{t('properties.autoSyncReady')}</span>
                        </span>
                        <button
                          type="button"
                          disabled={wfSettingUp}
                          onClick={() => void handleSetupWorkflow()}
                          className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors"
                          title={t('properties.autoSyncRefreshTooltip')}
                        >
                          <RefreshCw className={`w-3 h-3 ${wfSettingUp ? 'animate-spin' : ''}`} />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={wfSettingUp}
                        onClick={() => void handleSetupWorkflow()}
                        className="inline-flex items-center gap-1 h-[24px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] disabled:opacity-45 transition-colors"
                      >
                        <RefreshCw className={`w-3 h-3 ${wfSettingUp ? 'animate-spin' : ''}`} />
                        <span>
                          {wfSettingUp
                            ? t('properties.autoSyncEnabling')
                            : wfStatus?.hasWorkflow && !wfStatus.projectNumberMatches
                              ? t('properties.autoSyncNeedsUpdate')
                              : t('properties.autoSyncEnable')}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowCustomPat((v) => !v)}
                      className={`p-1 rounded transition-colors ${
                        showCustomPat
                          ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                      title={t('properties.autoSyncCustomPat')}
                    >
                      <KeyRound className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {showCustomPat && (
                  <div className="p-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
                    <input
                      type="password"
                      value={customPat}
                      onChange={(e) => setCustomPat(e.target.value)}
                      placeholder={t('properties.autoSyncPatPlaceholder')}
                      className="w-full h-[26px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--border-strong)]"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          void window.rail.openExternal(
                            'https://github.com/settings/tokens/new?scopes=repo,project,workflow&description=Rail+Project+Sync'
                          )
                        }
                        className="inline-flex items-center gap-1 text-[length:var(--fs-meta)] text-[var(--accent-text)] hover:underline"
                      >
                        <span>{t('properties.autoSyncCreatePatLink')}</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </button>
                      <button
                        type="button"
                        disabled={wfSettingUp}
                        onClick={() => void handleSetupWorkflow(customPat)}
                        className="h-[22px] px-2.5 rounded-full bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium transition-colors"
                      >
                        {t('properties.autoSyncApply')}
                      </button>
                    </div>
                  </div>
                )}

                {wfError && (
                  <div className="flex items-start justify-between gap-2 text-[11px] leading-snug text-amber-600 dark:text-amber-400">
                    <span className="break-words">
                      {t(resolveUserErrorMessageKey(wfError.raw, wfError.context))}
                    </span>
                    {isRetryableUserError(wfError.raw) && (
                      <button
                        type="button"
                        disabled={Boolean(wfBusy)}
                        onClick={() => {
                          if (wfError.context === 'workflow_setup') {
                            void handleSetupWorkflow(customPat)
                          } else {
                            void checkProjectWorkflowSync(githubProjectId, {
                              expectedRepo: project.defaultRepoNameWithOwner,
                              force: true
                            })
                          }
                        }}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-current/25 hover:bg-amber-500/10 font-medium shrink-0 disabled:opacity-45 transition-colors"
                      >
                        <RefreshCw className={`w-2.5 h-2.5 ${wfBusy ? 'animate-spin' : ''}`} />
                        <span>{t('common.retry')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {propertiesModel.showRepo && (
        <>
      {/* Card 2: Milestones */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('milestones')}
            className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.milestones')}</span>
            {milestones.length > 0 && (
              <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums">
                {milestones.length}
              </span>
            )}
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.milestones ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => openCreateIssueModal()}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('properties.newMilestoneTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {!collapsedSections.milestones && (
          milestones.length === 0 ? (
            <p className="text-[length:var(--fs-meta)] leading-relaxed text-[var(--text-muted)]">
              {t('properties.milestonesEmpty')}
            </p>
          ) : (
            <div className="space-y-1">
              <div
                className={`-mx-1.5 px-1.5 space-y-1 ${
                  milestonesExpanded ? 'max-h-[260px] overflow-y-auto' : ''
                }`}
              >
                {visibleMilestones.map((node) => {
                  const pct =
                    node.progressTotal > 0 ? node.progressCompleted / node.progressTotal : 0
                  const completed = isMilestoneCompleted(node)
                  return (
                    <button
                      key={node.issue.projectItemId}
                      onClick={() => selectIssue(node.issue.projectItemId)}
                      title={node.issue.title}
                      className="w-full px-1.5 py-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <MiniProgressRing pct={pct} size={13} />
                        <span
                          className={`text-[length:var(--fs-ui)] font-medium tracking-[-0.006em] truncate ${
                            completed ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'
                          }`}
                        >
                          {node.issue.title}
                        </span>
                      </span>
                      <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                        {node.progressCompleted}/{node.progressTotal}
                      </span>
                    </button>
                  )
                })}
              </div>

              {hasMoreMilestones && (
                <button
                  type="button"
                  onClick={() => setMilestonesExpanded((prev) => !prev)}
                  aria-expanded={milestonesExpanded}
                  className="w-full px-1.5 py-1 -mx-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                >
                  {milestonesExpanded ? (
                    <>
                      <ChevronUp className="w-3 h-3 shrink-0" />
                      <span>{t('properties.milestonesShowLess')}</span>
                    </>
                  ) : (
                    <>
                      <ChevronDown className="w-3 h-3 shrink-0" />
                      <span>{t('properties.milestonesShowMore', { count: hiddenMilestoneCount })}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          )
        )}
      </section>

      {/* Card 3: Progress + Burn-up SVG + Assignees/Labels breakdown */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3.5">
        <button
          onClick={() => toggleSection('progress')}
          className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
        >
          <span>{t('properties.progress')}</span>
          <span className="text-[9px] text-[var(--text-muted)]">
            {collapsedSections.progress ? '▸' : '▾'}
          </span>
        </button>

        {!collapsedSections.progress && (
          <>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[var(--text-muted)]" />
                  <span>{t('properties.scope')}</span>
                </div>
                <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.scope}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[#E5A00D]" />
                  <span>{t('properties.started')}</span>
                </div>
                <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.started}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[var(--accent)]" />
                  <span>{t('properties.completedMetric')}</span>
                </div>
                <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.completed}
                </div>
              </div>
            </div>

            {/* Linear-style burn-up chart SVG */}
            <div className="space-y-1.5">
              <svg viewBox="0 0 240 86" className="w-full h-[110px] overflow-visible">
                <defs>
                  <linearGradient id="railBurnupGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--text-muted)" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="var(--text-muted)" stopOpacity="0.01" />
                  </linearGradient>
                </defs>
                {/* Area under scope plateau */}
                <path
                  d="M0,76 C12,34 18,12 24,12 L240,12 L240,76 Z"
                  fill="url(#railBurnupGrad)"
                />
                {/* Scope curve */}
                <path
                  d="M0,76 C12,34 18,12 24,12 L240,12"
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeOpacity="0.45"
                  strokeWidth="1.25"
                />
                {/* Current day hairline */}
                <line
                  x1="34"
                  y1="12"
                  x2="34"
                  y2="76"
                  stroke="var(--border-strong)"
                  strokeWidth="1"
                />
                {/* Baseline */}
                <line
                  x1="0"
                  y1="76"
                  x2="240"
                  y2="76"
                  stroke="var(--border-subtle)"
                  strokeWidth="1"
                />
                {/* Started & Completed trend lines */}
                <path
                  d={`M0,76 Q18,74 34,${startedEndY}`}
                  fill="none"
                  stroke="#E5A00D"
                  strokeWidth="1.5"
                />
                <path
                  d={`M0,76 Q20,75 34,${activeEndY}`}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="1.5"
                />
                {/* Vertical progress highlight at current day */}
                <line
                  x1="34"
                  y1="76"
                  x2="34"
                  y2={Math.min(activeEndY, startedEndY) - 6}
                  stroke="var(--accent)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
                <circle cx="34" cy={startedEndY} r="2.6" fill="#E5A00D" />
                <circle cx="34" cy={activeEndY} r="2.6" fill="var(--accent)" />
              </svg>

              <div className="flex items-center justify-between text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
                <span>{formatShortDate(project.updatedAt, lang) || t('common.today')}</span>
                <span>{t('properties.target')}</span>
              </div>
            </div>

            {/* Assignees | Labels segmented tabs */}
            <div className="pt-1 space-y-2.5">
              <div className="grid grid-cols-2 p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <button
                  onClick={() => setBreakdownTab('assignees')}
                  className={`h-[28px] rounded-full text-[length:var(--fs-sm)] font-medium transition-colors ${
                    breakdownTab === 'assignees'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('properties.assignees')}
                </button>
                <button
                  onClick={() => setBreakdownTab('labels')}
                  className={`h-[28px] rounded-full text-[length:var(--fs-sm)] font-medium transition-colors ${
                    breakdownTab === 'labels'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('properties.labels')}
                </button>
              </div>

              <div className="space-y-1">
                {breakdownTab === 'assignees'
                  ? assigneeRows.map((row) => {
                      const pct = row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
                      return (
                        <button
                          key={row.key}
                          onClick={() => {
                            if (row.key !== '__unassigned__') {
                              setActiveTab('tasks')
                              addFilter({
                                field: 'assignee',
                                operator: 'is',
                                value: row.label,
                                label: row.label,
                                avatarUrl: row.avatarUrl
                              })
                            }
                          }}
                          className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            {row.avatarUrl ? (
                              <img
                                src={row.avatarUrl}
                                alt={row.label}
                                className="w-4 h-4 rounded-full shrink-0"
                              />
                            ) : (
                              <UnassignedAvatar size={15} />
                            )}
                            <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                              {row.label}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                            <MiniProgressRing pct={pct / 100} size={13} />
                            <span>{t('properties.pctOfTotal', { pct, total: row.total })}</span>
                          </span>
                        </button>
                      )
                    })
                  : labelRows.map((row) => {
                      const pct = row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
                      return (
                        <button
                          key={row.key}
                          onClick={() => {
                            if (row.key !== '__nolabel__') {
                              setActiveTab('tasks')
                              addFilter({
                                field: 'label',
                                operator: 'is',
                                value: row.label,
                                label: row.label,
                                color: row.color
                              })
                            }
                          }}
                          className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: row.color
                                  ? `#${row.color.replace(/^#/, '')}`
                                  : 'var(--border-strong)'
                              }}
                            />
                            <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                              {row.label}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                            <MiniProgressRing pct={pct / 100} size={13} />
                            <span>{t('properties.pctOfTotal', { pct, total: row.total })}</span>
                          </span>
                        </button>
                      )
                    })}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Card 4: Activity */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('activity')}
            className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.activity')}</span>
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.activity ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('activity')}
            className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            {t('properties.seeAll')}
          </button>
        </div>

        {!collapsedSections.activity && (
          <div className="space-y-2">
            {latestIssue ? (
              <button
                onClick={() => selectIssue(latestIssue.projectItemId)}
                className="w-full flex items-center gap-2 text-left text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] transition-colors"
              >
                <StatusIcon statusName={latestIssue.statusName} size={12} />
                <span className="truncate">
                  #{latestIssue.number} {latestIssue.title}
                </span>
              </button>
            ) : (
              <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                {t('activity.noRecent')}
              </div>
            )}

            {propertiesModel.showRepo && project.accountLogin && (
              <div className="flex items-center gap-2 text-[length:var(--fs-sm)] text-[var(--text-secondary)]">
                <FolderGit2 className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
                <span className="truncate">
                  <span className="font-medium text-[var(--text-primary)]">
                    {project.accountLogin}
                  </span>{' '}
                  {t('properties.createdVerb', {
                    date: formatShortDate(project.updatedAt, lang) || t('common.today')
                  })}
                </span>
              </div>
            )}
          </div>
        )}
      </section>
        </>
      )}
    </aside>
  )
}
