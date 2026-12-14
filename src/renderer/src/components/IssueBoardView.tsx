import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ChevronDown, EyeOff, FolderGit2, Layers, MessageSquare, Plus, ShieldAlert, X } from 'lucide-react'
import { AGENT_PROVIDER_META } from '../../../shared/agent-sessions'
import type {
  AgentProviderId,
  IssueAssignee,
  IssueLabel,
  ProjectFieldOption,
  RailIssue,
  RailProject,
  RailPullRequest
} from '../../../shared/types'
import {
  buildIssueByIdMap,
  buildIssuePullRequestsIndex,
  EMPTY_PULL_REQUESTS,
  getOpenBlockers,
  lookupIssuePullRequests,
  parseCachedAgentSessions,
  statusSortRank
} from '../../../shared/helpers'
import {
  compareIssuesWithDisplay,
  parseIssueJsonArray
} from '../../../shared/issue-filters'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon, AgentSessionBadges } from './AgentBadge'
import { AssigneePicker, collectAssigneeCandidates } from './AssigneePicker'
import { IssueContextMenu } from './IssueContextMenu'
import { PullRequestPill } from './PullRequestPill'
import {
  formatShortDate,
  formatTimeInStatus,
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
  hiddenByFiltersCount?: number
}

interface BoardColumn {
  key: string
  optionId: string
  label: string
  kind: 'status' | 'priority' | 'assignee' | 'agent' | 'repo' | 'none'
  avatarUrl?: string
  agentProvider?: AgentProviderId
  items: RailIssue[]
}

const EMPTY_ISSUES: RailIssue[] = []
const EMPTY_PRS: RailPullRequest[] = []

export const IssueBoardView = memo(function IssueBoardView({
  project,
  issues,
  allProjectIssues,
  statusOptions,
  priorityOptions = [],
  compact = false,
  hiddenByFiltersCount = 0
}: Props) {
  const { t, resolvedLanguage: lang } = useI18n()
  const {
    snapshot,
    selectedIssueItemId,
    selectIssue,
    grouping,
    groupingDirection,
    ordering,
    orderingDirection,
    orderCompletedByRecency,
    showSubIssues,
    showEmptyGroups,
    displayProperties,
    linkedPrsByIssueId,
    updateStatus,
    updatePriority,
    updateAssignees,
    openCreateIssueModal,
    clearFilters
  } = useRailStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      selectedIssueItemId: s.selectedIssueItemId,
      selectIssue: s.selectIssue,
      grouping: s.grouping,
      groupingDirection: s.groupingDirection,
      ordering: s.ordering,
      orderingDirection: s.orderingDirection,
      orderCompletedByRecency: s.orderCompletedByRecency,
      showSubIssues: s.showSubIssues,
      showEmptyGroups: s.showEmptyGroups,
      displayProperties: s.displayProperties,
      linkedPrsByIssueId: s.linkedPrsByIssueId,
      updateStatus: s.updateStatus,
      updatePriority: s.updatePriority,
      updateAssignees: s.updateAssignees,
      openCreateIssueModal: s.openCreateIssueModal,
      clearFilters: s.clearFilters
    }))
  )

  const allIssues = snapshot?.issues ?? EMPTY_ISSUES
  const allPullRequests = snapshot?.pullRequests ?? EMPTY_PRS
  const issueById = useMemo(() => buildIssueByIdMap(allIssues), [allIssues])
  const issuePrIndex = useMemo(
    () =>
      displayProperties.pullRequests
        ? buildIssuePullRequestsIndex(allPullRequests, allIssues)
        : null,
    [displayProperties.pullRequests, allPullRequests, allIssues]
  )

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
  const [contextMenuTarget, setContextMenuTarget] = useState<{
    issue: RailIssue
    position: { x: number; y: number }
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
    return [...base].sort((a, b) =>
      compareIssuesWithDisplay(a, b, ordering, orderingDirection, orderCompletedByRecency)
    )
  }, [issues, showSubIssues, ordering, orderingDirection, orderCompletedByRecency])

  const allColumns = useMemo<BoardColumn[]>(() => {
    const applyDir = <T,>(arr: T[]): T[] => (groupingDirection === 'desc' ? [...arr].reverse() : arr)

    if (grouping === 'none') {
      return [
        {
          key: 'all',
          optionId: '',
          label: t('header.groupNone'),
          kind: 'none',
          items: boardIssues
        }
      ]
    }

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
      const cols: BoardColumn[] = Array.from(map.entries()).map(([label, bucket]) => ({
        key: label,
        optionId: bucket.optionId,
        label,
        kind: 'priority',
        items: bucket.items
      }))
      return applyDir(cols)
    }

    if (grouping === 'assignee') {
      const map = new Map<string, { label: string; avatarUrl?: string; items: RailIssue[] }>()
      for (const issue of boardIssues) {
        const first = parseIssueJsonArray<IssueAssignee>(issue.assigneesJson)[0]
        const key = first ? first.login.toLowerCase() : '__unassigned__'
        const bucket = map.get(key) ?? {
          label: first ? first.login : t('common.unassigned'),
          avatarUrl: first?.avatarUrl,
          items: []
        }
        bucket.items.push(issue)
        map.set(key, bucket)
      }
      const cols: BoardColumn[] = Array.from(map.entries())
        .sort(([ak, a], [bk, b]) => {
          if (ak === '__unassigned__') return 1
          if (bk === '__unassigned__') return -1
          return a.label.localeCompare(b.label)
        })
        .map(([key, bucket]) => ({
          key,
          optionId: '',
          label: bucket.label,
          kind: 'assignee',
          avatarUrl: bucket.avatarUrl,
          items: bucket.items
        }))
      return applyDir(cols)
    }

    if (grouping === 'agent') {
      const map = new Map<
        string,
        { label: string; provider?: AgentProviderId; items: RailIssue[] }
      >()
      for (const issue of boardIssues) {
        const firstSession = parseCachedAgentSessions(issue)[0]
        const key = firstSession ? firstSession.provider : '__none__'
        const provider = firstSession?.provider
        const label = provider ? AGENT_PROVIDER_META[provider].label : t('filter.agentNone')
        const bucket = map.get(key) ?? { label, provider, items: [] }
        bucket.items.push(issue)
        map.set(key, bucket)
      }
      const cols: BoardColumn[] = Array.from(map.entries())
        .sort(([ak, a], [bk, b]) => {
          if (ak === '__none__') return 1
          if (bk === '__none__') return -1
          return a.label.localeCompare(b.label)
        })
        .map(([key, bucket]) => ({
          key,
          optionId: '',
          label: bucket.label,
          kind: 'agent',
          agentProvider: bucket.provider,
          items: bucket.items
        }))
      return applyDir(cols)
    }

    if (grouping === 'repo') {
      const map = new Map<string, RailIssue[]>()
      for (const issue of boardIssues) {
        const repoShort = issue.repoNameWithOwner.split('/').pop() || issue.repoNameWithOwner
        const list = map.get(repoShort) ?? []
        list.push(issue)
        map.set(repoShort, list)
      }
      const cols: BoardColumn[] = Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([label, items]) => ({
          key: label,
          optionId: '',
          label,
          kind: 'repo',
          items
        }))
      return applyDir(cols)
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
    const cols: BoardColumn[] = Array.from(map.entries())
      .sort(([a], [b]) => statusSortRank(a) - statusSortRank(b))
      .map(([label, bucket]) => ({
        key: label,
        optionId: bucket.optionId,
        label,
        kind: 'status',
        items: bucket.items
      }))
    return applyDir(cols)
  }, [boardIssues, grouping, groupingDirection, statusOptions, priorityOptions, t])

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
                  ) : col.kind === 'assignee' ? (
                    col.avatarUrl ? (
                      <img
                        src={col.avatarUrl}
                        alt={col.label}
                        className="w-4 h-4 rounded-full object-cover shrink-0"
                      />
                    ) : (
                      <UnassignedAvatar size={14} />
                    )
                  ) : col.kind === 'agent' ? (
                    col.agentProvider ? (
                      <AgentProviderIcon provider={col.agentProvider} size={14} />
                    ) : (
                      <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                    )
                  ) : col.kind === 'none' ? (
                    <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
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
                  const cardLabels = displayProperties.labels
                    ? parseIssueJsonArray<IssueLabel>(issue.labelsJson)
                    : []
                  const cardAssignee =
                    parseIssueJsonArray<IssueAssignee>(issue.assigneesJson)[0] ?? null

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
                      onContextMenu={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        clearHoverTooltip()
                        setStatusPickerTarget(null)
                        setAssigneePickerTarget(null)
                        setSubIssuePopoverTarget(null)
                        setContextMenuTarget({ issue, position: { x: e.clientX, y: e.clientY } })
                      }}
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
                        <div className="text-[length:var(--fs-base)] font-medium leading-[1.4] tracking-[-0.006em] text-[var(--text-primary)] line-clamp-2 flex-1 min-w-0">
                          {issue.title}
                        </div>
                      </div>

                      {/* Priority / ID / Progress / Amp / Blockers / PR / Repo chips */}
                      {(() => {
                        const openBlockers = getOpenBlockers(issue, issueById)
                        const issuePrs = issuePrIndex
                          ? lookupIssuePullRequests(issue, issuePrIndex, linkedPrsByIssueId)
                          : EMPTY_PULL_REQUESTS
                        const hasChips =
                          displayProperties.priority ||
                          displayProperties.id ||
                          totalSub > 0 ||
                          (displayProperties.amp && agentSessions.length > 0) ||
                          openBlockers.length > 0 ||
                          issuePrs.length > 0 ||
                          (displayProperties.labels && cardLabels.length > 0) ||
                          displayProperties.repo
                        if (!hasChips) return null
                        return (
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
                                          subIssues: [...childList].sort(
                                            (a, b) => a.number - b.number
                                          ),
                                          anchorRect: e.currentTarget.getBoundingClientRect()
                                        })
                                      }
                                    : undefined
                                }
                              />
                            )}

                            {displayProperties.amp && agentSessions.length > 0 && (
                              <AgentSessionBadges
                                sessions={agentSessions}
                                variant="board"
                                onOpen={(url) => void window.rail.openExternal(url)}
                              />
                            )}

                            {openBlockers.length > 0 && (
                              <span
                                className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-amber-500/12 border border-amber-500/30 text-[10.5px] font-medium text-amber-600 dark:text-amber-400 tabular-nums shrink-0"
                                title={openBlockers.map((b) => `#${b.number} ${b.title}`).join(', ')}
                              >
                                <ShieldAlert className="w-3 h-3 shrink-0" />
                                <span>
                                  {t('list.blockedByShort', { number: openBlockers[0].number })}
                                  {openBlockers.length > 1 ? ` +${openBlockers.length - 1}` : ''}
                                </span>
                              </span>
                            )}

                            {issuePrs.length > 0 && (
                              <PullRequestPill prs={issuePrs} variant="board" />
                            )}

                            {displayProperties.labels &&
                              cardLabels.slice(0, 2).map((lbl) => (
                                <span
                                  key={lbl.name}
                                  className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--text-secondary)] px-1.5 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] max-w-[110px]"
                                >
                                  <span
                                    className="w-1.5 h-1.5 rounded-full shrink-0"
                                    style={{
                                      backgroundColor: lbl.color
                                        ? `#${lbl.color.replace(/^#/, '')}`
                                        : 'var(--border-strong)'
                                    }}
                                  />
                                  <span className="truncate">{lbl.name}</span>
                                </span>
                              ))}

                            {displayProperties.repo && (
                              <span className="text-[10.5px] text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] truncate max-w-[120px]">
                                {repoShort}
                              </span>
                            )}
                          </div>
                        )
                      })()}

                      {/* Footer: Updated Date + Time in status + comments + assignee */}
                      <div className="mt-2 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span className="flex items-center gap-2">
                          {displayProperties.updated && (
                            <span>{formatShortDate(issue.updatedAt, lang)}</span>
                          )}
                          {displayProperties.timeInStatus && (
                            <span className="tabular-nums">
                              {formatTimeInStatus(issue.updatedAt, lang)}
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-2">
                          {displayProperties.comments && issue.commentsCount > 0 && (
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <MessageSquare className="w-3 h-3 opacity-70" />
                              <span>{issue.commentsCount}</span>
                            </span>
                          )}
                          {displayProperties.assignee && (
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
                          )}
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

      {hiddenByFiltersCount > 0 && (
        <div className="shrink-0 h-[34px] px-4 border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-center gap-3 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
          <span>{t('filter.hiddenCount', { count: hiddenByFiltersCount })}</span>
          <button
            type="button"
            onClick={clearFilters}
            className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-0.5 rounded-full hover:bg-[var(--bg-hover)] transition-colors"
          >
            <span>{t('filter.clearFilters')}</span>
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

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

      {contextMenuTarget && (
        <IssueContextMenu
          issue={contextMenuTarget.issue}
          position={contextMenuTarget.position}
          onClose={() => setContextMenuTarget(null)}
        />
      )}
    </div>
  )
})
