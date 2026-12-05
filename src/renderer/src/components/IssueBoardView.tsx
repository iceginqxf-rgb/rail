import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, EyeOff, FolderGit2, MessageSquare, Plus } from 'lucide-react'
import type { IssueAssignee, ProjectFieldOption, RailIssue, RailProject } from '../../../shared/types'
import { parseCachedAgentSessions, statusSortRank } from '../../../shared/helpers'
import { useI18n } from '../i18n'
import { useRailStore, type OrderingMode } from '../store/useRailStore'
import { AgentSessionPill } from './AgentBadge'
import { AssigneePicker, collectAssigneeCandidates } from './AssigneePicker'
import {
  formatShortDate,
  PriorityBadge,
  ProgressRingPill,
  StatusIcon,
  UnassignedAvatar
} from './StatusIcons'
import { StatusHoverTooltip, StatusPicker } from './StatusPicker'
import { SubIssuePopover } from './SubIssuePopover'

interface Props {
  project: RailProject | null
  issues: RailIssue[]
  allProjectIssues?: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions?: ProjectFieldOption[]
  compact?: boolean
}

interface BoardColumn {
  key: string
  optionId: string
  label: string
  kind: 'status' | 'priority' | 'repo'
  items: RailIssue[]
}

function priorityRank(name: string | null | undefined): number {
  const n = (name || '').toLowerCase()
  if (n.includes('urgent') || n.includes('p0')) return 0
  if (n.includes('high') || n.includes('p1')) return 1
  if (n.includes('medium') || n.includes('normal') || n.includes('p2')) return 2
  if (n.includes('low') || n.includes('p3')) return 3
  return 4
}

function compareBoardIssues(a: RailIssue, b: RailIssue, ordering: OrderingMode): number {
  if (ordering === 'updated') {
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  }
  if (ordering === 'number') {
    return b.number - a.number
  }
  const prDiff = priorityRank(a.priorityName) - priorityRank(b.priorityName)
  if (prDiff !== 0) return prDiff
  return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
}

export function IssueBoardView({
  project,
  issues,
  allProjectIssues,
  statusOptions,
  priorityOptions = [],
  compact = false
}: Props) {
  const { t } = useI18n()
  const {
    snapshot,
    selectedIssueItemId,
    selectIssue,
    grouping,
    ordering,
    showSubIssues,
    showEmptyGroups,
    displayProperties,
    updateStatus,
    updatePriority,
    updateAssignees,
    openCreateIssueModal
  } = useRailStore()

  const assigneeCandidates = useMemo(() => collectAssigneeCandidates(snapshot), [snapshot])

  const [dragOverKey, setDragOverKey] = useState<string | null>(null)
  const [draggingItemId, setDraggingItemId] = useState<string | null>(null)
  const [revealedColumns, setRevealedColumns] = useState<Record<string, boolean>>({})
  const [manuallyHidden, setManuallyHidden] = useState<Record<string, boolean>>({})
  const [hiddenSectionCollapsed, setHiddenSectionCollapsed] = useState(false)
  const [statusPickerTarget, setStatusPickerTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [assigneePickerTarget, setAssigneePickerTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [subIssuePopoverTarget, setSubIssuePopoverTarget] = useState<{
    subIssues: RailIssue[]
    anchorRect: DOMRect
  } | null>(null)
  const [statusHoverTarget, setStatusHoverTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const hoverTimerRef = useRef<number | null>(null)
  const columnRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const clearHoverTooltip = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setStatusHoverTarget(null)
  }

  const scheduleHoverTooltip = (issue: RailIssue, el: HTMLButtonElement) => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      setStatusHoverTarget({ issue, anchorRect: el.getBoundingClientRect() })
    }, 160)
  }

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current)
      }
    }
  }, [])

  const lookupIssues = allProjectIssues && allProjectIssues.length > 0 ? allProjectIssues : issues

  const parentByIssueId = useMemo(() => {
    const map = new Map<string, RailIssue>()
    for (const issue of lookupIssues) {
      map.set(issue.issueId, issue)
    }
    return map
  }, [lookupIssues])

  const childCountsByParentId = useMemo(() => {
    const counts = new Map<string, { total: number; completed: number }>()
    for (const issue of lookupIssues) {
      if (!issue.parentIssueId) continue
      const entry = counts.get(issue.parentIssueId) ?? { total: 0, completed: 0 }
      entry.total += 1
      if (issue.state === 'CLOSED') entry.completed += 1
      counts.set(issue.parentIssueId, entry)
    }
    return counts
  }, [lookupIssues])

  const childrenByParentId = useMemo(() => {
    const map = new Map<string, RailIssue[]>()
    for (const issue of lookupIssues) {
      if (!issue.parentIssueId) continue
      const list = map.get(issue.parentIssueId) ?? []
      list.push(issue)
      map.set(issue.parentIssueId, list)
    }
    return map
  }, [lookupIssues])

  const boardIssues = useMemo(() => {
    const base = showSubIssues ? issues : issues.filter((i) => !i.parentIssueId)
    return [...base].sort((a, b) => compareBoardIssues(a, b, ordering))
  }, [issues, showSubIssues, ordering])

  const allColumns = useMemo<BoardColumn[]>(() => {
    if (grouping === 'priority') {
      const map = new Map<string, { optionId: string; items: RailIssue[] }>()
      const defaults = ['Urgent', 'High', 'Medium', 'Low', 'No priority']
      for (const label of defaults) map.set(label, { optionId: '', items: [] })
      for (const opt of priorityOptions) {
        map.set(opt.name, { optionId: opt.id, items: [] })
      }
      for (const issue of boardIssues) {
        const key = issue.priorityName || 'No priority'
        const bucket = map.get(key) ?? { optionId: issue.priorityOptionId || '', items: [] }
        bucket.items.push(issue)
        map.set(key, bucket)
      }
      return Array.from(map.entries()).map(([label, bucket]) => ({
        key: label,
        optionId: bucket.optionId,
        label,
        kind: 'priority',
        items: bucket.items
      }))
    }

    if (grouping === 'repo') {
      const map = new Map<string, RailIssue[]>()
      for (const issue of boardIssues) {
        const repoShort = issue.repoNameWithOwner.split('/').pop() || issue.repoNameWithOwner
        const list = map.get(repoShort) ?? []
        list.push(issue)
        map.set(repoShort, list)
      }
      return Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([label, items]) => ({
          key: label,
          optionId: '',
          label,
          kind: 'repo',
          items
        }))
    }

    // Default: grouping === 'status'
    const map = new Map<string, { optionId: string; items: RailIssue[] }>()
    for (const opt of statusOptions) {
      map.set(opt.name, { optionId: opt.id, items: [] })
    }
    for (const issue of boardIssues) {
      const key = issue.statusName || 'Todo'
      const bucket = map.get(key) ?? { optionId: issue.statusOptionId || '', items: [] }
      bucket.items.push(issue)
      map.set(key, bucket)
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => statusSortRank(a) - statusSortRank(b))
      .map(([label, bucket]) => ({
        key: label,
        optionId: bucket.optionId,
        label,
        kind: 'status',
        items: bucket.items
      }))
  }, [boardIssues, grouping, statusOptions, priorityOptions])

  const { visibleColumns, hiddenColumns } = useMemo(() => {
    const visible: BoardColumn[] = []
    const hidden: BoardColumn[] = []

    for (const col of allColumns) {
      const isManuallyHidden = Boolean(manuallyHidden[col.key])
      const isRevealed = Boolean(revealedColumns[col.key])
      if (isManuallyHidden) {
        hidden.push(col)
      } else if (col.items.length > 0 || showEmptyGroups || isRevealed) {
        visible.push(col)
      } else {
        hidden.push(col)
      }
    }
    return { visibleColumns: visible, hiddenColumns: hidden }
  }, [allColumns, manuallyHidden, revealedColumns, showEmptyGroups])

  const handleDropOnColumn = (col: BoardColumn, e: React.DragEvent) => {
    e.preventDefault()
    setDragOverKey(null)
    const itemId = e.dataTransfer.getData('text/plain') || draggingItemId
    setDraggingItemId(null)
    if (!itemId) return
    const issue = boardIssues.find((i) => i.projectItemId === itemId)
    if (!issue) return

    if (col.kind === 'status' && col.optionId) {
      if (issue.statusOptionId === col.optionId && issue.statusName === col.label) return
      void updateStatus({
        projectId: issue.projectId,
        projectItemId: issue.projectItemId,
        issueId: issue.issueId,
        statusOptionId: col.optionId,
        statusName: col.label
      })
    } else if (col.kind === 'priority' && col.optionId) {
      if (issue.priorityOptionId === col.optionId && issue.priorityName === col.label) return
      void updatePriority({
        projectId: issue.projectId,
        projectItemId: issue.projectItemId,
        issueId: issue.issueId,
        priorityOptionId: col.optionId,
        priorityName: col.label
      })
    }
  }

  const revealColumn = (key: string) => {
    setManuallyHidden((s) => {
      if (!s[key]) return s
      const next = { ...s }
      delete next[key]
      return next
    })
    setRevealedColumns((s) => ({ ...s, [key]: true }))
  }

  const hideColumn = (key: string) => {
    setRevealedColumns((s) => {
      if (!s[key]) return s
      const next = { ...s }
      delete next[key]
      return next
    })
    setManuallyHidden((s) => ({ ...s, [key]: true }))
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      {compact && visibleColumns.length > 0 && (
        <div className="px-2.5 pt-2 pb-1.5 flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] shrink-0">
          {visibleColumns.map((col) => (
            <button
              key={`jump-${col.key}`}
              type="button"
              onClick={() =>
                columnRefs.current[col.key]?.scrollIntoView({
                  behavior: 'smooth',
                  inline: 'start',
                  block: 'nearest'
                })
              }
              className="inline-flex items-center gap-1.5 h-[24px] px-2 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-primary)] shrink-0 transition-colors"
            >
              {col.kind === 'status' ? (
                <StatusIcon statusName={col.label} size={12} />
              ) : col.kind === 'priority' ? (
                <PriorityBadge priorityName={col.label} showLabel={false} subtleWhenEmpty />
              ) : (
                <FolderGit2 className="w-3 h-3 text-[var(--text-muted)]" />
              )}
              <span>{col.label}</span>
              <span className="text-[10.5px] text-[var(--text-muted)] tabular-nums">
                {col.items.length}
              </span>
            </button>
          ))}
        </div>
      )}

      <div
        className={`flex-1 min-h-0 overflow-x-auto overflow-y-hidden ${
          compact ? 'snap-x snap-mandatory p-2.5' : 'p-3'
        }`}
      >
        <div className={`h-full flex items-stretch min-w-max ${compact ? 'gap-2.5' : 'gap-3'}`}>
          {visibleColumns.map((col) => {
            const isDragOver = dragOverKey === col.key
            const canDrop = (col.kind === 'status' || col.kind === 'priority') && Boolean(col.optionId)

            return (
              <div
                key={col.key}
                ref={(el) => {
                  columnRefs.current[col.key] = el
                }}
                onDragOver={(e) => {
                  if (!canDrop) return
                  e.preventDefault()
                  if (dragOverKey !== col.key) setDragOverKey(col.key)
                }}
                onDragLeave={() => {
                  if (dragOverKey === col.key) setDragOverKey(null)
                }}
                onDrop={(e) => {
                  if (!canDrop) return
                  handleDropOnColumn(col, e)
                }}
                className={`shrink-0 rounded-[10px] bg-[var(--bg-board-col)] flex flex-col max-h-full transition-colors ${
                  compact ? 'w-[calc(100vw-44px)] max-w-[360px] snap-start' : 'w-[308px]'
                } ${
                  isDragOver ? 'ring-1 ring-[var(--accent)]/60 bg-[var(--accent-soft)]/30' : ''
                }`}
              >
              {/* Column header */}
              <div className="h-[38px] px-3 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  {col.kind === 'status' ? (
                    <StatusIcon statusName={col.label} size={14} />
                  ) : col.kind === 'priority' ? (
                    <PriorityBadge priorityName={col.label} showLabel={false} subtleWhenEmpty />
                  ) : (
                    <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  )}
                  <span className="text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                    {col.label}
                  </span>
                  <span className="text-[12px] text-[var(--text-muted)] tabular-nums">
                    {col.items.length}
                  </span>
                </div>

                <div className="flex items-center gap-0.5">
                  <button
                    onClick={() => hideColumn(col.key)}
                    className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    title={t('board.collapseTooltip')}
                  >
                    <EyeOff className="w-3 h-3" />
                  </button>
                  {project && col.kind === 'status' && (
                    <button
                      onClick={() => openCreateIssueModal({ defaultStatus: col.label })}
                      className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      title={t('board.newInColTooltip', { col: col.label })}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Cards list */}
              <div className="flex-1 overflow-y-auto px-2 pb-2 space-y-2">
                {col.items.map((issue) => {
                  const selected = selectedIssueItemId === issue.projectItemId
                  const parentIssue = issue.parentIssueId
                    ? parentByIssueId.get(issue.parentIssueId)
                    : undefined
                  const childProgress = childCountsByParentId.get(issue.issueId)
                  const childList = childrenByParentId.get(issue.issueId) ?? []
                  const totalSub = childProgress?.total ?? issue.subIssuesTotal
                  const completedSub = childProgress?.completed ?? issue.subIssuesCompleted
                  const agentSessions = parseCachedAgentSessions(issue)
                  const repoShort = issue.repoNameWithOwner.split('/').pop() || issue.repoNameWithOwner
                  let cardAssignee: IssueAssignee | null = null
                  try {
                    const parsed = JSON.parse(issue.assigneesJson) as IssueAssignee[]
                    if (Array.isArray(parsed) && parsed.length > 0) cardAssignee = parsed[0]
                  } catch {
                    cardAssignee = null
                  }

                  return (
                    <div
                      key={issue.projectItemId}
                      draggable={col.kind === 'status' || col.kind === 'priority'}
                      onDragStart={(e) => {
                        setDraggingItemId(issue.projectItemId)
                        e.dataTransfer.setData('text/plain', issue.projectItemId)
                      }}
                      onDragEnd={() => {
                        setDraggingItemId(null)
                        setDragOverKey(null)
                      }}
                      onClick={() => selectIssue(issue.projectItemId)}
                      className={`rounded-[8px] bg-[var(--bg-elevated)] px-3 py-2.5 shadow-[var(--shadow-card)] cursor-pointer transition-all ${
                        selected
                          ? 'ring-1 ring-[var(--accent)] bg-[var(--bg-selected)]/40'
                          : 'hover:ring-1 hover:ring-[var(--border-strong)]'
                      } ${draggingItemId === issue.projectItemId ? 'opacity-50' : ''}`}
                    >
                      {/* Parent breadcrumb on sub-issue cards */}
                      {parentIssue && (
                        <div className="text-[11px] text-[var(--text-muted)] truncate mb-1 flex items-center gap-1">
                          <span className="tabular-nums shrink-0">#{parentIssue.number}</span>
                          <span className="opacity-60">›</span>
                          <span className="truncate">{parentIssue.title}</span>
                        </div>
                      )}

                      {/* Status icon + Title (font-medium for crisp PingFang SC + Inter) */}
                      <div className="flex items-start gap-2">
                        {displayProperties.status && (
                          <button
                            type="button"
                            onMouseEnter={(e) => {
                              if (!statusPickerTarget) scheduleHoverTooltip(issue, e.currentTarget)
                            }}
                            onMouseLeave={clearHoverTooltip}
                            onClick={(e) => {
                              e.stopPropagation()
                              clearHoverTooltip()
                              const rect = e.currentTarget.getBoundingClientRect()
                              setStatusPickerTarget((prev) =>
                                prev?.issue.projectItemId === issue.projectItemId
                                  ? null
                                  : { issue, anchorRect: rect }
                              )
                            }}
                            className="mt-[1.5px] p-0.5 -m-0.5 rounded hover:bg-[var(--bg-hover)] shrink-0"
                          >
                            <StatusIcon statusName={issue.statusName} size={14} />
                          </button>
                        )}
                        <div className="text-[var(--fs-base)] font-medium leading-[1.4] tracking-[-0.006em] text-[var(--text-primary)] line-clamp-2 flex-1 min-w-0">
                          {issue.title}
                        </div>
                      </div>

                      {/* Priority / ID / Progress / Amp / Repo chips */}
                      {(displayProperties.priority ||
                        displayProperties.id ||
                        totalSub > 0 ||
                        (displayProperties.amp && agentSessions.length > 0) ||
                        displayProperties.repo) && (
                        <div className="mt-2 flex items-center flex-wrap gap-1.5">
                          {displayProperties.priority && (
                            <span className="inline-flex items-center">
                              <PriorityBadge
                                priorityName={issue.priorityName}
                                showLabel={false}
                                subtleWhenEmpty={true}
                              />
                            </span>
                          )}

                          {displayProperties.id && (
                            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                              #{issue.number}
                            </span>
                          )}

                          {totalSub > 0 && (
                            <ProgressRingPill
                              completed={completedSub}
                              total={totalSub}
                              onClick={
                                childList.length > 0
                                  ? (e) => {
                                      e.stopPropagation()
                                      clearHoverTooltip()
                                      setStatusPickerTarget(null)
                                      setAssigneePickerTarget(null)
                                      setSubIssuePopoverTarget({
                                        subIssues: [...childList].sort((a, b) => a.number - b.number),
                                        anchorRect: e.currentTarget.getBoundingClientRect()
                                      })
                                    }
                                  : undefined
                              }
                            />
                          )}

                          {displayProperties.amp && agentSessions.length > 0 && (
                            <AgentSessionPill
                              session={agentSessions[0]}
                              extraCount={agentSessions.length - 1}
                              variant="board"
                              onOpen={(url) => void window.rail.openExternal(url)}
                            />
                          )}

                          {displayProperties.repo && (
                            <span className="text-[10.5px] text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] truncate max-w-[120px]">
                              {repoShort}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Footer: Updated Date + comments + assignee */}
                      <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span>
                          {displayProperties.updated
                            ? `Updated ${formatShortDate(issue.updatedAt)}`
                            : ''}
                        </span>
                        <div className="flex items-center gap-2">
                          {displayProperties.comments && issue.commentsCount > 0 && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <MessageSquare className="w-3 h-3 opacity-70" />
                              <span>{issue.commentsCount}</span>
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              clearHoverTooltip()
                              setStatusPickerTarget(null)
                              setSubIssuePopoverTarget(null)
                              const rect = e.currentTarget.getBoundingClientRect()
                              setAssigneePickerTarget((prev) =>
                                prev?.issue.projectItemId === issue.projectItemId
                                  ? null
                                  : { issue, anchorRect: rect }
                              )
                            }}
                            className="w-[20px] h-[20px] flex items-center justify-center rounded-full hover:bg-[var(--bg-hover)] transition-colors"
                            title={
                              cardAssignee
                                ? t('board.assigneeTooltip', { login: cardAssignee.login })
                                : t('board.unassignedTooltip')
                            }
                          >
                            {cardAssignee ? (
                              cardAssignee.avatarUrl ? (
                                <img
                                  src={cardAssignee.avatarUrl}
                                  alt={cardAssignee.login}
                                  className="w-4 h-4 rounded-full object-cover"
                                />
                              ) : (
                                <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9px] font-semibold flex items-center justify-center uppercase">
                                  {cardAssignee.login.slice(0, 1)}
                                </span>
                              )
                            ) : (
                              <UnassignedAvatar size={14} />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}

                {project && col.kind === 'status' && (
                  <button
                    onClick={() => openCreateIssueModal({ defaultStatus: col.label })}
                    className="w-full h-[30px] rounded-[7px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                    title={t('board.newInColTooltip', { col: col.label })}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          )
        })}

        {/* Linear-style right-side Hidden columns rail */}
        {hiddenColumns.length > 0 && (
          <div className="w-[172px] shrink-0 pt-1 pl-1 flex flex-col">
            <button
              onClick={() => setHiddenSectionCollapsed((c) => !c)}
              className="flex items-center gap-1.5 px-1.5 py-1.5 mb-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <ChevronDown
                className={`w-3 h-3 transition-transform ${hiddenSectionCollapsed ? '-rotate-90' : ''}`}
              />
              <span>{t('board.hiddenColumns')}</span>
            </button>

            {!hiddenSectionCollapsed && (
              <div className="space-y-1.5">
                {hiddenColumns.map((col) => {
                  const canDrop =
                    (col.kind === 'status' || col.kind === 'priority') && Boolean(col.optionId)
                  const isDragOver = dragOverKey === col.key

                  return (
                    <button
                      key={col.key}
                      onClick={() => revealColumn(col.key)}
                      onDragOver={(e) => {
                        if (!canDrop) return
                        e.preventDefault()
                        if (dragOverKey !== col.key) setDragOverKey(col.key)
                      }}
                      onDragLeave={() => {
                        if (dragOverKey === col.key) setDragOverKey(null)
                      }}
                      onDrop={(e) => {
                        if (!canDrop) return
                        revealColumn(col.key)
                        handleDropOnColumn(col, e)
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] text-[12.5px] transition-colors ${
                        isDragOver
                          ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)] text-[var(--text-primary)]'
                          : 'bg-[var(--bg-board-col)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]'
                      }`}
                      title={t('board.expandColTooltip')}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {col.kind === 'status' ? (
                          <StatusIcon statusName={col.label} size={14} />
                        ) : col.kind === 'priority' ? (
                          <PriorityBadge
                            priorityName={col.label}
                            showLabel={false}
                            subtleWhenEmpty
                          />
                        ) : (
                          <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                        )}
                        <span className="truncate font-normal">{col.label}</span>
                      </span>
                      {col.items.length > 0 && (
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {col.items.length}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>

    {statusHoverTarget &&
        !statusPickerTarget &&
        !assigneePickerTarget &&
        !subIssuePopoverTarget && (
        <StatusHoverTooltip
          statusName={statusHoverTarget.issue.statusName}
          updatedAt={statusHoverTarget.issue.updatedAt}
          anchorRect={statusHoverTarget.anchorRect}
        />
      )}

      {statusPickerTarget && (
        <StatusPicker
          issue={statusPickerTarget.issue}
          statusOptions={statusOptions}
          anchorRect={statusPickerTarget.anchorRect}
          onClose={() => setStatusPickerTarget(null)}
          onSelect={(optionId, statusName) => {
            const targetIssue = statusPickerTarget.issue
            void updateStatus({
              projectId: targetIssue.projectId,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              statusOptionId: optionId,
              statusName
            })
          }}
        />
      )}

      {assigneePickerTarget && (
        <AssigneePicker
          issue={assigneePickerTarget.issue}
          candidates={assigneeCandidates}
          anchorRect={assigneePickerTarget.anchorRect}
          onClose={() => setAssigneePickerTarget(null)}
          onSelect={(assignees) => {
            const targetIssue = assigneePickerTarget.issue
            void updateAssignees({
              projectId: targetIssue.projectId,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              assignees
            })
          }}
        />
      )}

      {subIssuePopoverTarget && (
        <SubIssuePopover
          subIssues={subIssuePopoverTarget.subIssues}
          anchorRect={subIssuePopoverTarget.anchorRect}
          onClose={() => setSubIssuePopoverTarget(null)}
          onSelectSubIssue={(sub) => selectIssue(sub.projectItemId)}
        />
      )}
    </div>
  )
}
