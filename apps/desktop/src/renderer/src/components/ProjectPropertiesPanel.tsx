import React, { useEffect, useMemo, useState } from 'react'
import {
  Bot,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  Lock,
  MessageSquareText,
  StickyNote
} from 'lucide-react'
import type { WorkstreamBrief } from '@rail/core/brief'
import { compressHomePath } from '../../../shared/agent-dispatch'
import {
  buildLocalActivityFeed,
  buildLocalProgress,
  buildLocalTrend,
  taskIdentity,
  type LocalActivityItem,
  type LocalProgressRow
} from '../../../shared/local-milestones'
import {
  formatWorkerProfileSummary,
  orchestratorHostLabel,
  statusFilterCondition,
  type WorkerProfileLike
} from '../../../shared/project-views'
import {
  emptyLocalProjectData,
  resolveVisibleWorkstreamId,
  subscribeSharedProjectData
} from '../../../shared/project-workspace'
import { buildWorkspaceRepoDisplays, resolveLeadAccount } from '../../../shared/repo-display'
import type {
  LocalProjectData,
  LocalTaskRow,
  RailWorkspace,
  WorkspaceWorkstream
} from '../../../shared/types'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountAvatar, PlatformIcon } from './AccountAvatar'
import { AccountRepoLabel } from './AccountRepoLabel'
import { LocalMilestonesCard } from './LocalMilestonesCard'
import { formatRelativeTime, MiniProgressRing, StatusIcon } from './StatusIcons'
import { TaskDetailDrawer } from './TaskDetailDrawer'

type BreakdownTab = 'status' | 'priority'

const STATUS_LABEL_KEYS: Record<string, MessageKey> = {
  backlog: 'taskDrawer.statusBacklog',
  todo: 'taskDrawer.statusTodo',
  in_progress: 'taskDrawer.statusInProgress',
  in_review: 'taskDrawer.statusInReview',
  staging: 'taskDrawer.statusStaging',
  done: 'taskDrawer.statusDone',
  canceled: 'taskDrawer.statusCanceled'
}

const PRIORITY_LABEL_KEYS: Record<string, MessageKey> = {
  Urgent: 'taskDrawer.priorityUrgent',
  High: 'taskDrawer.priorityHigh',
  Medium: 'taskDrawer.priorityMedium',
  Low: 'taskDrawer.priorityLow'
}

const CHART_WIDTH = 240
const CHART_BASE = 76
const CHART_TOP = 12
const CHART_HEIGHT_SPAN = CHART_BASE - CHART_TOP

function chartY(pct: number): number {
  const clamped = Math.min(1, Math.max(0, pct))
  return CHART_BASE - clamped * CHART_HEIGHT_SPAN
}

function buildTrendChart(trend: ReturnType<typeof buildLocalTrend>): {
  scopeD: string
  startedD: string
  completedD: string
  areaD: string
  currentX: number
  startedY: number
  completedY: number
} {
  if (trend.length === 0) {
    return {
      scopeD: `M0,${CHART_BASE} L${CHART_WIDTH},${CHART_BASE}`,
      startedD: '',
      completedD: '',
      areaD: `M0,${CHART_BASE} L${CHART_WIDTH},${CHART_BASE} Z`,
      currentX: 34,
      startedY: CHART_BASE,
      completedY: CHART_BASE
    }
  }
  const firstAt = trend[0].at
  const lastAt = trend[trend.length - 1].at
  const span = lastAt - firstAt
  const coords = trend.map((point, index) => {
    const x =
      trend.length === 1
        ? 0
        : span > 0
          ? ((point.at - firstAt) / span) * CHART_WIDTH
          : (index / (trend.length - 1)) * CHART_WIDTH
    return {
      x,
      scopeY: chartY(point.scopePct),
      startedY: chartY(point.startedPct),
      completedY: chartY(point.completedPct)
    }
  })
  const line = (pick: (coord: (typeof coords)[number]) => number): string =>
    coords.map((coord, index) => `${index === 0 ? 'M' : 'L'}${coord.x.toFixed(1)},${pick(coord).toFixed(1)}`).join(' ')
  const last = coords[coords.length - 1]
  const first = coords[0]
  const scopeD = line((coord) => coord.scopeY)
  const startedD = line((coord) => coord.startedY)
  const completedD = line((coord) => coord.completedY)
  const areaD = `${scopeD} L${last.x.toFixed(1)},${CHART_BASE} L${first.x.toFixed(1)},${CHART_BASE} Z`
  return {
    scopeD,
    startedD,
    completedD,
    areaD,
    currentX: last.x,
    startedY: last.startedY,
    completedY: last.completedY
  }
}

function activityLabel(item: LocalActivityItem, t: ReturnType<typeof useI18n>['t']): string {
  if (item.kind === 'task_created') return t('activity.taskCreated')
  if (item.kind === 'task_updated') return t('activity.taskUpdated')
  if (item.kind === 'task_completed') return t('activity.taskCompleted')
  if (item.kind === 'task_canceled') return t('activity.taskCanceled')
  if (item.kind === 'ledger') return t('activity.ledgerUpdate')
  return t('activity.threadPost')
}

export function ProjectPropertiesPanel({
  workspace,
  workstream
}: {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const {
    snapshot,
    osUsername,
    loadOsIdentity,
    setActiveTab,
    setFilters,
    showToast
  } = useRailStore()

  const workstreamId = resolveVisibleWorkstreamId(workspace, workstream.id)
  const scopeKey = `${workspace.root}::${workstreamId ?? ''}`
  const [briefState, setBriefState] = useState<WorkstreamBrief | null>(null)
  const [localState, setLocalState] = useState<LocalProjectData>(emptyLocalProjectData)
  const [dataScope, setDataScope] = useState(scopeKey)
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('status')
  const [detailTaskKey, setDetailTaskKey] = useState<string | null>(null)

  useEffect(() => {
    if (!workstreamId) {
      setBriefState(null)
      setLocalState(emptyLocalProjectData())
      setDataScope(scopeKey)
      return
    }
    const api = window.rail.workstream
    return subscribeSharedProjectData({
      api,
      root: workspace.root,
      workstreamId,
      onData: (data) => {
        setDataScope(scopeKey)
        setBriefState(data.brief)
        setLocalState(data.local)
      },
      onError: () => {
        setDataScope(scopeKey)
        setBriefState(null)
        setLocalState(emptyLocalProjectData())
      },
      onWatchError: () => {
        setDataScope(scopeKey)
        setBriefState(null)
        setLocalState(emptyLocalProjectData())
      }
    })
  }, [scopeKey, workspace.root, workstreamId])

  useEffect(() => {
    setDetailTaskKey(null)
    setBreakdownTab('status')
  }, [workspace.root, workstreamId])

  const inScope = dataScope === scopeKey
  const brief = inScope ? briefState : null
  const local = inScope ? localState : emptyLocalProjectData()

  const lead = useMemo(
    () => resolveLeadAccount(workspace.repos, snapshot?.accounts),
    [workspace.repos, snapshot?.accounts]
  )

  useEffect(() => {
    if (!lead && !osUsername) void loadOsIdentity()
  }, [lead, osUsername, loadOsIdentity])

  const repoDisplays = useMemo(
    () => buildWorkspaceRepoDisplays(workspace.repos, snapshot?.accounts),
    [workspace.repos, snapshot?.accounts]
  )

  const progress = useMemo(() => buildLocalProgress(local.tasks), [local.tasks])
  const trend = useMemo(() => buildLocalTrend(local.tasks), [local.tasks])
  const chart = useMemo(() => buildTrendChart(trend), [trend])
  const activity = useMemo(
    () => buildLocalActivityFeed({ tasks: local.tasks, ledger: local.ledger, threads: local.threads }, 5),
    [local.tasks, local.ledger, local.threads]
  )
  const detailTask: LocalTaskRow | null = detailTaskKey
    ? local.tasks.find((task) => taskIdentity(task) === detailTaskKey) ?? null
    : null

  const preferredCli = snapshot?.settings.preferredAgentCli ?? null
  const effectiveProfile = useMemo<WorkerProfileLike | null>(
    () => local.profile ?? (preferredCli ? { provider: preferredCli } : null),
    [local.profile, preferredCli]
  )
  const workerSummary = formatWorkerProfileSummary(effectiveProfile)
  const hostText = orchestratorHostLabel(brief?.state.orchestratorHost) ?? t('overview.hostUnmanaged')

  const workflowStatus = workstream.archived
    ? { label: t('properties.workflowArchived'), tone: 'text-[var(--text-muted)]' }
    : workstream.active
      ? { label: t('properties.workflowActive'), tone: 'text-[#22A06B]' }
      : { label: t('properties.workflowInactive'), tone: 'text-[var(--text-muted)]' }

  const openDirectory = async (): Promise<void> => {
    const ok = await window.rail.openLocalDirectory(workspace.root).catch(() => false)
    if (!ok) showToast(t('workspace.error'), 'waiting')
  }

  const jumpToRow = (row: LocalProgressRow): void => {
    if (breakdownTab !== 'status') return
    setFilters([statusFilterCondition(row.label, row.key)])
    setActiveTab('tasks')
  }

  const openActivityItem = (item: LocalActivityItem): void => {
    const task = item.taskId
      ? local.tasks.find((candidate) => candidate.id === item.taskId)
      : undefined
    if (task) setDetailTaskKey(taskIdentity(task))
  }

  const breakdownRows = breakdownTab === 'status' ? progress.statusRows : progress.priorityRows
  const breakdownLabel = (row: LocalProgressRow): string => {
    if (breakdownTab === 'priority') {
      if (row.key === 'none') return t('common.noPriority')
      const key = PRIORITY_LABEL_KEYS[row.key]
      return key ? t(key) : row.label
    }
    const key = STATUS_LABEL_KEYS[row.key]
    return key ? t(key) : row.label
  }

  if (!workstreamId) {
    return (
      <aside className="w-[340px] 2xl:w-[352px] shrink-0 bg-transparent overflow-y-auto p-3 space-y-3 select-none">
        <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4">
          <p className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">
            {t('workspace.noWorkstream')}
          </p>
        </section>
      </aside>
    )
  }

  return (
    <aside className="w-[340px] 2xl:w-[352px] shrink-0 bg-transparent overflow-y-auto p-3 space-y-3 select-none">
      {/* Card 1: Read-only properties */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3">
        <h2 className="text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
          {t('properties.title')}
        </h2>

        <div className="grid grid-cols-[88px_1fr] items-start gap-x-2 gap-y-2.5 text-[length:var(--fs-meta)]">
          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)] pt-0.5">
            {t('properties.workflowStatus')}
          </span>
          <span className={`inline-flex items-center gap-1.5 font-medium ${workflowStatus.tone}`}>
            <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />
            <span>{workflowStatus.label}</span>
          </span>

          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)] pt-0.5">
            {t('properties.owner')}
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] min-w-0">
            {lead ? (
              <>
                <AccountAvatar login={lead.login} avatarUrl={lead.avatarUrl} />
                <span className="truncate">@{lead.login}</span>
              </>
            ) : (
              <>
                <PlatformIcon />
                <span className="truncate">{osUsername || t('activity.localUser')}</span>
              </>
            )}
          </span>

          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)]">
            {t('properties.updatedAt')}
          </span>
          <span className="text-[var(--text-primary)] font-medium tabular-nums">
            {formatRelativeTime(workstream.updatedAt || workspace.updatedAt, lang) || '—'}
          </span>

          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)] pt-0.5">
            {t('overview.hostLabel')}
          </span>
          <span className="inline-flex flex-wrap items-center gap-1.5 font-medium text-[var(--text-primary)] min-w-0">
            <Bot className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span>{hostText}</span>
            <span className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded-full bg-[var(--bg-surface)] text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
              <Lock className="w-2.5 h-2.5" />
              {t('properties.localMode')}
            </span>
            {workerSummary && (
              <span
                className="text-[length:var(--fs-xs)] font-normal text-[var(--text-muted)] truncate"
                title={`${t('overview.workerLabel')}: ${workerSummary.text}`}
              >
                {workerSummary.text}
              </span>
            )}
          </span>

          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)] pt-0.5">
            {t('properties.repos')}
          </span>
          <div className="space-y-1 min-w-0">
            {repoDisplays.length === 0 ? (
              <div className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                <Lock className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span>{t('overview.onlyLocal')}</span>
              </div>
            ) : (
              repoDisplays.map((repo) => (
                <div
                  key={repo.id}
                  className="flex items-center gap-2 rounded-[7px] bg-[var(--bg-surface)] px-2 py-1.5 min-w-0"
                >
                  {repo.isGitHub ? (
                    <>
                      <AccountRepoLabel
                        login={repo.login ?? undefined}
                        avatarUrl={repo.avatarUrl}
                        repoName={repo.name}
                        className="min-w-0 flex-1"
                      />
                      {repo.githubUrl && (
                        <button
                          type="button"
                          onClick={() => void window.rail.openExternal(repo.githubUrl!)}
                          title={t('common.openInGithub')}
                          aria-label={t('common.openInGithub')}
                          className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <span
                        className="flex-1 min-w-0 text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate"
                        title={repo.path ?? repo.name}
                      >
                        {repo.name}
                      </span>
                    </>
                  )}
                </div>
              ))
            )}
          </div>

          <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)] pt-0.5">
            {t('properties.localDir')}
          </span>
          <div className="min-w-0 space-y-1">
            <button
              type="button"
              onClick={() => void openDirectory()}
              title={`${t('properties.openDir')} · ${workspace.root}`}
              className="inline-flex items-center gap-1.5 max-w-full text-left text-[var(--text-primary)] hover:text-[var(--accent-text)] transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span className="truncate select-text">{compressHomePath(workspace.root)}</span>
            </button>
            {workspace.missing && (
              <div className="text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
                {t('sidebar.missingDirectory')}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Card 2: Local milestones */}
      <LocalMilestonesCard
        key={`milestones:${scopeKey}`}
        tasks={local.tasks}
        workspaceRoot={workspace.root}
        workstreamId={workstreamId}
        variant="preview"
      />

      {/* Card 3: Local progress + trend + status/priority breakdown */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3.5">
        <h2 className="text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
          {t('properties.progress')}
        </h2>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
              <span className="w-1.5 h-1.5 rounded-xs bg-[var(--text-muted)]" />
              <span>{t('properties.scope')}</span>
            </div>
            <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
              {progress.total}
            </div>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
              <span className="w-1.5 h-1.5 rounded-xs bg-[#E5A00D]" />
              <span>{t('properties.started')}</span>
            </div>
            <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
              {progress.started}
            </div>
          </div>
          <div>
            <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
              <span className="w-1.5 h-1.5 rounded-xs bg-[var(--accent)]" />
              <span>{t('properties.completedMetric')}</span>
            </div>
            <div className="text-[length:var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
              {progress.completed}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <svg
            viewBox={`0 0 ${CHART_WIDTH} 86`}
            className="w-full h-[110px] overflow-visible"
            role="img"
            aria-label={t('properties.progress')}
          >
            <defs>
              <linearGradient id="localBurnupGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--text-muted)" stopOpacity="0.14" />
                <stop offset="100%" stopColor="var(--text-muted)" stopOpacity="0.01" />
              </linearGradient>
            </defs>
            <path d={chart.areaD} fill="url(#localBurnupGrad)" />
            <path
              d={chart.scopeD}
              fill="none"
              stroke="var(--text-muted)"
              strokeOpacity="0.45"
              strokeWidth="1.25"
            />
            <line
              x1={chart.currentX}
              y1={CHART_TOP}
              x2={chart.currentX}
              y2={CHART_BASE}
              stroke="var(--border-strong)"
              strokeWidth="1"
            />
            <line
              x1="0"
              y1={CHART_BASE}
              x2={CHART_WIDTH}
              y2={CHART_BASE}
              stroke="var(--border-subtle)"
              strokeWidth="1"
            />
            {chart.startedD && (
              <path d={chart.startedD} fill="none" stroke="#E5A00D" strokeWidth="1.5" />
            )}
            {chart.completedD && (
              <path d={chart.completedD} fill="none" stroke="var(--accent)" strokeWidth="1.5" />
            )}
            {trend.length > 0 && (
              <>
                <line
                  x1={chart.currentX}
                  y1={CHART_BASE}
                  x2={chart.currentX}
                  y2={Math.min(chart.startedY, chart.completedY) - 6}
                  stroke="var(--accent)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
                <circle cx={chart.currentX} cy={chart.startedY} r="2.6" fill="#E5A00D" />
                <circle cx={chart.currentX} cy={chart.completedY} r="2.6" fill="var(--accent)" />
              </>
            )}
          </svg>

          <div className="flex items-center justify-between text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
            <span>
              {formatRelativeTime(trend[0]?.t ?? progress.range.start ?? workstream.updatedAt, lang) ||
                t('common.today')}
            </span>
            <span>{t('properties.target')}</span>
          </div>
        </div>

        <div className="pt-1 space-y-2.5">
          <div className="grid grid-cols-2 p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => setBreakdownTab('status')}
              aria-pressed={breakdownTab === 'status'}
              className={`h-[28px] rounded-full text-[length:var(--fs-sm)] font-medium transition-colors ${
                breakdownTab === 'status'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('properties.status')}
            </button>
            <button
              type="button"
              onClick={() => setBreakdownTab('priority')}
              aria-pressed={breakdownTab === 'priority'}
              className={`h-[28px] rounded-full text-[length:var(--fs-sm)] font-medium transition-colors ${
                breakdownTab === 'priority'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('properties.priority')}
            </button>
          </div>

          {breakdownRows.length === 0 ? (
            <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
              {t('properties.noTaskData')}
            </div>
          ) : (
            <div className="space-y-1">
              {breakdownRows.map((row) => {
                const content = (
                  <>
                    <span className="flex items-center gap-2 min-w-0">
                      {breakdownTab === 'status' ? (
                        <StatusIcon statusName={row.key} size={13} />
                      ) : (
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: row.color }}
                        />
                      )}
                      <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                        {breakdownLabel(row)}
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                      <MiniProgressRing pct={row.pct} size={13} />
                      <span>{t('properties.pctOfTotal', { pct: row.percent, total: row.count })}</span>
                    </span>
                  </>
                )
                if (breakdownTab === 'status') {
                  return (
                    <button
                      key={`${breakdownTab}:${row.key}`}
                      type="button"
                      onClick={() => jumpToRow(row)}
                      className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                    >
                      {content}
                    </button>
                  )
                }
                return (
                  <div
                    key={`${breakdownTab}:${row.key}`}
                    className="w-full px-1 py-1 -mx-1 flex items-center justify-between gap-2 text-left"
                  >
                    {content}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </section>

      {/* Card 4: Local activity */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
            {t('properties.activity')}
          </h2>
          <button
            type="button"
            onClick={() => setActiveTab('activity')}
            className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            {t('properties.seeAll')}
          </button>
        </div>

        {activity.length === 0 ? (
          <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
            {t('activity.noRecent')}
          </div>
        ) : (
          <div className="space-y-1">
            {activity.map((item) => {
              const label = activityLabel(item, t)
              const clickable = Boolean(item.taskId && local.tasks.some((task) => task.id === item.taskId))
              const body = (
                <>
                  <span className="shrink-0 flex items-center">
                    {item.taskId ? (
                      <StatusIcon statusName={item.status ?? 'todo'} size={12} />
                    ) : item.kind === 'ledger' ? (
                      <StickyNote className="w-3 h-3 text-[var(--accent-text)]" />
                    ) : (
                      <MessageSquareText className="w-3 h-3 text-[var(--text-muted)]" />
                    )}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                      {label}
                      {item.author ? ` · ${item.author}` : ''}
                    </span>
                    <span className="block text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                      {item.title ?? item.text}
                    </span>
                  </span>
                  <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums shrink-0">
                    {formatRelativeTime(item.ts, lang)}
                  </span>
                </>
              )
              return clickable ? (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openActivityItem(item)}
                  className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-2 text-left transition-colors"
                >
                  {body}
                </button>
              ) : (
                <div
                  key={item.id}
                  className="w-full px-1 py-1 -mx-1 flex items-center gap-2 min-w-0"
                >
                  {body}
                </div>
              )
            })}
          </div>
        )}
      </section>

      <TaskDetailDrawer
        key={`drawer:${scopeKey}`}
        task={detailTask}
        tasks={local.tasks}
        workspaceRoot={workspace.root}
        workstreamId={workstreamId}
        onClose={() => setDetailTaskKey(null)}
      />
    </aside>
  )
}
