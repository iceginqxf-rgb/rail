import React, { useEffect, useMemo, useState } from 'react'
import type { WorkstreamBrief } from '@rail/core/brief'
import {
  buildActivityProgress,
  resolveProjectViewMode,
  resolveViewerIdentity,
  statusDisplayLabel,
  statusEntriesFromBrief,
  statusEntriesFromIssues
} from '../../../shared/project-views'
import type {
  ProjectFieldOption,
  RailIssue,
  RailProject,
  WorkstreamProject
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountAvatar, PlatformIcon } from './AccountAvatar'
import { formatShortDate, StatusIcon } from './StatusIcons'

interface NativeTaskRow {
  id: string
  title: string
  status: string
  updatedAt: string
}

function readNativeTasks(structured: unknown): NativeTaskRow[] {
  if (!structured || typeof structured !== 'object') return []
  const tasks = (structured as { tasks?: unknown }).tasks
  if (!Array.isArray(tasks)) return []
  const rows: NativeTaskRow[] = []
  for (const item of tasks) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (typeof value.id !== 'string' || typeof value.title !== 'string') continue
    rows.push({
      id: value.id,
      title: value.title,
      status: typeof value.status === 'string' ? value.status : 'todo',
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : ''
    })
  }
  return rows
}

export function ProjectActivity({
  project,
  workspace = null,
  issues,
  statusOptions = [],
  compact = false,
  boardId
}: {
  project: RailProject
  workspace?: WorkstreamProject | null
  issues: RailIssue[]
  statusOptions?: ProjectFieldOption[]
  compact?: boolean
  boardId?: string
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const {
    snapshot,
    selectIssue,
    jumpToStatusFilter,
    setActiveTab,
    osUsername,
    loadOsIdentity
  } = useRailStore()
  const [brief, setBrief] = useState<WorkstreamBrief | null>(null)
  const [nativeTasks, setNativeTasks] = useState<NativeTaskRow[]>([])
  const root = workspace?.workspaceRoot ?? null

  useEffect(() => {
    if (!root) {
      setBrief(null)
      setNativeTasks([])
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
    void window.rail.workstream
      .callTool(root, 'app_get_snapshot', {}, boardId)
      .then((res) => {
        if (alive) setNativeTasks(res.isError ? [] : readNativeTasks(res.structuredContent))
      })
      .catch(() => {
        if (alive) setNativeTasks([])
      })
    return () => {
      alive = false
    }
  }, [root, boardId])

  const mode = resolveProjectViewMode({
    taskSource: brief?.state?.taskSource,
    project,
    workspace
  })

  useEffect(() => {
    if (mode === 'private' && !osUsername) void loadOsIdentity()
  }, [mode, osUsername, loadOsIdentity])

  const githubLogin =
    project.accountLogin ||
    workspace?.hostBoard?.accountLogin ||
    workspace?.board?.accountLogin ||
    ''
  const avatarUrl =
    snapshot?.accounts.find((account) => account.login === githubLogin)?.avatarUrl ?? null
  const identity = resolveViewerIdentity({
    mode,
    login: githubLogin,
    avatarUrl,
    localUsername: osUsername,
    platform: typeof window !== 'undefined' ? window.rail?.platform : ''
  })

  const statusEntries = useMemo(() => {
    if (mode === 'github' && issues.length > 0) {
      return statusEntriesFromIssues(issues, statusOptions)
    }
    return statusEntriesFromBrief(brief?.board)
  }, [mode, issues, statusOptions, brief?.board])

  const progress = useMemo(() => buildActivityProgress(statusEntries), [statusEntries])

  const recentIssues = useMemo(
    () =>
      [...issues]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 12),
    [issues]
  )

  const recentNativeTasks = useMemo(
    () =>
      [...nativeTasks]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 12),
    [nativeTasks]
  )

  const isGithubView = mode === 'github'

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div
        className={`max-w-[680px] mx-auto ${
          compact ? 'px-4 py-5 space-y-5' : 'px-6 py-8 space-y-6'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {isGithubView ? (
            <AccountAvatar login={identity.login ?? ''} avatarUrl={identity.avatarUrl ?? ''} />
          ) : (
            <PlatformIcon />
          )}
          <span className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)] truncate">
            {isGithubView
              ? identity.display
              : identity.display || t('activity.localUser')}
          </span>
        </div>

        <section className="rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <h2 className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)]">
                {t('activity.workDistribution')}
              </h2>
              <div className="text-[length:var(--fs-meta)] text-[var(--text-secondary)] font-medium tabular-nums">
                {t('activity.totalTasks', { total: progress.total })}
              </div>
            </div>
            {progress.total > 0 && (
              <div className="text-right shrink-0">
                <div className="text-[22px] leading-none font-bold tabular-nums text-[var(--text-primary)]">
                  {progress.completedPercent}%
                </div>
                <div className="mt-1 text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
                  {t('activity.progressSummary', {
                    done: progress.completed,
                    total: progress.total
                  })}
                </div>
              </div>
            )}
          </div>

          {progress.total > 0 ? (
            <>
              <div
                className="flex items-stretch gap-[3px] h-[11px] w-full rounded-full overflow-hidden bg-[var(--bg-hover)]"
                role="group"
                aria-label={t('activity.workDistribution')}
              >
                {progress.segments.map((segment) => (
                  <button
                    key={segment.key}
                    type="button"
                    onClick={() => jumpToStatusFilter(segment.label, segment.key)}
                    aria-label={t('activity.openTasksForStatus', { status: segment.label })}
                    title={`${segment.label} · ${segment.count} (${segment.percent}%)`}
                    className="h-full min-w-0 transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:opacity-80"
                    style={{ flexGrow: segment.share, flexBasis: 0, backgroundColor: segment.color }}
                  />
                ))}
              </div>

              <div className="grid grid-cols-[repeat(auto-fit,minmax(112px,1fr))] gap-2">
                {progress.segments.map((segment) => (
                  <button
                    key={segment.key}
                    type="button"
                    onClick={() => jumpToStatusFilter(segment.label, segment.key)}
                    title={t('activity.openTasksForStatus', { status: segment.label })}
                    className="flex items-center gap-2 min-w-0 px-2.5 h-[34px] rounded-[8px] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-left transition-colors"
                  >
                    <StatusIcon statusName={segment.label} size={14} />
                    <span className="text-[14px] font-bold tabular-nums text-[var(--text-primary)] shrink-0">
                      {segment.count}
                    </span>
                    <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] truncate">
                      {segment.label}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
              {t('activity.noTasks')}
            </div>
          )}
        </section>

        <div className="space-y-1.5">
          <div className="text-[length:var(--fs-meta)] font-semibold text-[var(--text-muted)] px-1">
            {t('activity.recentIssues')}
          </div>
          {recentIssues.length > 0 ? (
            <div className="space-y-0.5">
              {recentIssues.map((issue) => (
                <button
                  key={issue.projectItemId}
                  onClick={() => selectIssue(issue.projectItemId)}
                  className="w-full px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 text-left transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <StatusIcon statusName={issue.statusName} size={13} />
                    <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                      #{issue.number}
                    </span>
                    <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate">
                      {issue.title}
                    </span>
                  </span>
                  <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0 whitespace-nowrap">
                    {formatShortDate(issue.updatedAt, lang)}
                  </span>
                </button>
              ))}
            </div>
          ) : !isGithubView && recentNativeTasks.length > 0 ? (
            <div className="space-y-0.5">
              {recentNativeTasks.map((task) => (
                <button
                  key={task.id}
                  onClick={() => setActiveTab('tasks')}
                  className="w-full px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 text-left transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <StatusIcon statusName={statusDisplayLabel(task.status)} size={13} />
                    <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                      {task.id}
                    </span>
                    <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate">
                      {task.title}
                    </span>
                  </span>
                  <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0 whitespace-nowrap">
                    {formatShortDate(task.updatedAt, lang)}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="px-2 py-2 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
              {t('activity.noRecent')}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
