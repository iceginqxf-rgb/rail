import React, { useEffect, useMemo, useState } from 'react'
import type { WorkstreamBrief } from '@rail/core/brief'
import {
  buildActivityProgress,
  cleanLocalUsername,
  statusDisplayLabel,
  statusEntriesFromBrief,
  statusFilterCondition
} from '../../../shared/project-views'
import {
  resolveVisibleWorkstreamId,
  subscribeSharedProjectData,
  type NativeTaskRow
} from '../../../shared/project-workspace'
import type { RailWorkspace, WorkspaceWorkstream } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { PlatformIcon } from './AccountAvatar'
import { formatShortDate, StatusIcon } from './StatusIcons'

export function ProjectActivity({
  workspace,
  workstream,
  compact = false
}: {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
  compact?: boolean
}): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const {
    localRevision,
    osUsername,
    loadOsIdentity,
    setActiveTab,
    setFilters
  } = useRailStore()
  const workstreamId = resolveVisibleWorkstreamId(workspace, workstream.id)
  const scopeKey = `${workspace.root}::${workstreamId ?? ''}`
  const [briefState, setBriefState] = useState<WorkstreamBrief | null>(null)
  const [tasksState, setTasksState] = useState<NativeTaskRow[]>([])
  const [dataScope, setDataScope] = useState(scopeKey)

  useEffect(() => {
    if (!workstreamId) {
      setDataScope(scopeKey)
      setBriefState(null)
      setTasksState([])
      return
    }
    const api = window.rail.workstream
    return subscribeSharedProjectData({
      api,
      root: workspace.root,
      workstreamId,
      revision: localRevision,
      onData: (data) => {
        setDataScope(scopeKey)
        setBriefState(data.brief)
        setTasksState(data.local.tasks)
      },
      onError: () => {
        setDataScope(scopeKey)
        setBriefState(null)
        setTasksState([])
      },
      onWatchError: () => {
        setDataScope(scopeKey)
        setBriefState(null)
        setTasksState([])
      }
    })
  }, [scopeKey, workspace.root, workstreamId, localRevision])

  const inScope = dataScope === scopeKey
  const brief = inScope ? briefState : null
  const tasks = inScope ? tasksState : []

  useEffect(() => {
    if (!osUsername) void loadOsIdentity()
  }, [osUsername, loadOsIdentity])

  const statusEntries = useMemo(() => statusEntriesFromBrief(brief?.board), [brief?.board])
  const progress = useMemo(() => buildActivityProgress(statusEntries), [statusEntries])
  const recentTasks = useMemo(
    () => [...tasks].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, 12),
    [tasks]
  )
  const localUser = cleanLocalUsername(osUsername)

  const jumpToStatus = (label: string, key: string): void => {
    setFilters([statusFilterCondition(label, key)])
    setActiveTab('tasks')
  }

  if (!workstreamId) {
    return (
      <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
        <div className={`max-w-[680px] mx-auto ${compact ? 'px-4 py-5' : 'px-6 py-8'}`}>
          <div className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-5 text-[length:var(--fs-sm)] text-[var(--text-muted)]">
            {t('workspace.noWorkstream')}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg-canvas)]">
      <div className={`max-w-[680px] mx-auto ${compact ? 'px-4 py-5 space-y-5' : 'px-6 py-8 space-y-6'}`}>
        <div className="flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
          <PlatformIcon />
          <span className="text-[length:var(--fs-ui)] font-semibold truncate">
            {localUser || t('activity.localUser')}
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
                  {t('activity.progressSummary', { done: progress.completed, total: progress.total })}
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
                    onClick={() => jumpToStatus(segment.label, segment.key)}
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
                    onClick={() => jumpToStatus(segment.label, segment.key)}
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
          {recentTasks.length > 0 ? (
            <div className="space-y-0.5">
              {recentTasks.map((task) => {
                const label = statusDisplayLabel(task.status)
                return (
                  <button
                    key={task.id}
                    type="button"
                    onClick={() => setActiveTab('tasks')}
                    className="w-full px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 text-left transition-colors"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <StatusIcon statusName={label} size={13} />
                      <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                        {task.id}
                      </span>
                      <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate">
                        {task.title}
                      </span>
                    </span>
                    <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0 whitespace-nowrap">
                      {formatShortDate(task.updatedAt, resolvedLanguage)}
                    </span>
                  </button>
                )
              })}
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
