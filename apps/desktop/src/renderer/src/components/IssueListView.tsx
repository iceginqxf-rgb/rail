import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ChevronDown, FolderGit2, Layers, MessageSquare, Plus, ShieldAlert, X } from 'lucide-react'
import { AGENT_PROVIDER_META } from '../../../shared/agent-sessions'
import {
  shouldCollapseContainerBadges,
  shouldCollapseRowBadges
} from '../../../shared/agent-badge-layout'
import type {
  AgentProviderId,
  AgentSession,
  FontSizePreference,
  IssueAssignee,
  IssueLabel,
  ProjectField,
  ProjectFieldOption,
  RailIssue,
  RailProject,
  RailPullRequest
} from '../../../shared/types'
import {
  buildIssueByIdMap,
  buildIssuePullRequestsIndex,
  buildIssueTreeForProject,
  EMPTY_PULL_REQUESTS,
  getOpenBlockers,
  lookupIssuePullRequests,
  parseCachedAgentSessions,
  statusSortRank,
  type IssueTreeNode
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
import { PriorityPicker } from './PriorityPicker'
import { PullRequestPill } from './PullRequestPill'
import { StatusHoverTooltip, StatusPicker } from './StatusPicker'
import { SubIssuePopover } from './SubIssuePopover'
import {
  formatShortDate,
  formatTimeInStatus,
  PriorityBadge,
  ProgressRingPill,
  StatusIcon,
  UnassignedAvatar
} from './StatusIcons'

interface Props {
  project: RailProject | null
  issues: RailIssue[]
  fields: ProjectField[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
  hiddenByFiltersCount?: number
}

interface GroupNodeEntry {
  node: IssueTreeNode
  visibleChildren: RailIssue[]
  dimmed: boolean
}

interface IssueGroup {
  key: string
  label: string
  kind: 'status' | 'priority' | 'assignee' | 'agent' | 'repo' | 'none'
  avatarUrl?: string
  agentProvider?: AgentProviderId
  entries: GroupNodeEntry[]
  matchingCount: number
}

function parseFirstAssignee(assigneesJson: string): IssueAssignee | null {
  const arr = parseIssueJsonArray<IssueAssignee>(assigneesJson)
  return arr.length > 0 ? arr[0] : null
}

function AdaptiveTitleWithBadges({
  title,
  isClosed,
  sessions,
  pendingSync,
  pendingSyncTitle,
  containerCompact,
  fontSize,
  layoutTrigger,
  onOpenAgentUrl
}: {
  title: string
  isClosed: boolean
  sessions: AgentSession[]
  pendingSync: boolean
  pendingSyncTitle: string
  containerCompact: boolean
  fontSize: FontSizePreference
  layoutTrigger: string
  onOpenAgentUrl: (url: string) => void
}) {
  const slotRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLSpanElement | null>(null)
  const badgesRef = useRef<HTMLSpanElement | null>(null)
  const expandedBadgesWidthRef = useRef<{ key: string; width: number } | null>(null)
  const [rowCollapsed, setRowCollapsed] = useState(false)

  const sessionsKey = sessions
    .map((s) => `${s.provider}:${s.label}:${s.status ?? ''}:${s.sessionId ?? s.url ?? ''}`)
    .join('|')
  const measureKey = `${sessionsKey}::${fontSize}`
  const effectiveIconOnly = containerCompact || rowCollapsed

  useLayoutEffect(() => {
    if (containerCompact) return
    const slotEl = slotRef.current
    const titleEl = titleRef.current
    const badgesEl = badgesRef.current
    if (!slotEl || !titleEl || !badgesEl) return

    if (!rowCollapsed) {
      const w = Math.ceil(badgesEl.getBoundingClientRect().width)
      if (w > 0) {
        expandedBadgesWidthRef.current = { key: measureKey, width: w }
      }
    }

    const expandedWidth =
      expandedBadgesWidthRef.current?.key === measureKey
        ? expandedBadgesWidthRef.current.width
        : 0

    if (expandedWidth <= 0) {
      if (rowCollapsed) {
        setRowCollapsed(false)
      }
      return
    }

    const nextCollapsed = shouldCollapseRowBadges({
      availableWidth: slotEl.clientWidth,
      titleNaturalWidth: titleEl.scrollWidth,
      expandedBadgesWidth: expandedWidth,
      extraWidth: pendingSync ? 14 : 0,
      gapWidth: 8,
      currentlyCollapsed: rowCollapsed
    })

    if (nextCollapsed !== rowCollapsed) {
      setRowCollapsed(nextCollapsed)
    }
  }, [containerCompact, rowCollapsed, measureKey, title, pendingSync, layoutTrigger])

  return (
    <div ref={slotRef} className="flex-1 min-w-0 flex items-center gap-2 mr-3">
      <span
        ref={titleRef}
        className={`min-w-0 text-[length:var(--fs-base)] font-medium tracking-[-0.006em] truncate ${
          isClosed ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'
        }`}
      >
        {title}
      </span>

      <span ref={badgesRef} className="shrink-0 inline-flex items-center">
        <AgentSessionBadges
          sessions={sessions}
          variant="list"
          iconOnly={effectiveIconOnly}
          onOpen={onOpenAgentUrl}
        />
      </span>

      {pendingSync && (
        <span
          className="shrink-0 w-1.5 h-1.5 rounded-full bg-[#E5A00D]"
          title={pendingSyncTitle}
        />
      )}
    </div>
  )
}

const EMPTY_ISSUES: RailIssue[] = []
const EMPTY_PRS: RailPullRequest[] = []

export const IssueListView = memo(function IssueListView({
  project,
  issues,
  fields,
  statusOptions,
  priorityOptions,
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
    nestedSubIssues,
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
      nestedSubIssues: s.nestedSubIssues,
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

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [collapsedParents, setCollapsedParents] = useState<Record<string, boolean>>({})
  const [priorityPickerTarget, setPriorityPickerTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [statusPickerTarget, setStatusPickerTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [assigneePickerTarget, setAssigneePickerTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [subIssuePopoverTarget, setSubIssuePopoverTarget] = useState<{
    groupKey: string
    parentIssue: RailIssue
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
  const hoveredRowIssueRef = useRef<RailIssue | null>(null)
  const statusBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const assigneeBtnRefs = useRef<Map<string, HTMLButtonElement>>(new Map())
  const listContainerRef = useRef<HTMLDivElement | null>(null)
  const [listWidth, setListWidth] = useState(0)
  const [containerCompact, setContainerCompact] = useState(false)

  const hasIssues = issues.length > 0
  useLayoutEffect(() => {
    const el = listContainerRef.current
    if (!el) return

    const updateWidth = (rawWidth: number) => {
      const width = Math.round(rawWidth)
      if (width <= 0) return
      setListWidth((prev) => (Math.abs(prev - width) >= 1 ? width : prev))
      setContainerCompact((prev) => shouldCollapseContainerBadges(width, prev))
    }

    updateWidth(el.clientWidth)

    let rafId: number | null = null
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const nextWidth = entry.contentRect.width
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        updateWidth(nextWidth)
      })
    })
    observer.observe(el)

    return () => {
      observer.disconnect()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [hasIssues])

  const fontSize: FontSizePreference = snapshot?.settings.fontSize ?? 'md'
  const displayLayoutKey = `${listWidth}:${fontSize}:${displayProperties.priority ? 1 : 0}:${displayProperties.id ? 1 : 0}:${displayProperties.status ? 1 : 0}:${displayProperties.labels ? 1 : 0}:${displayProperties.repo ? 1 : 0}:${displayProperties.comments ? 1 : 0}:${displayProperties.timeInStatus ? 1 : 0}:${displayProperties.assignee ? 1 : 0}:${displayProperties.updated ? 1 : 0}`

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

  const { topLevel } = useMemo(() => buildIssueTreeForProject(issues), [issues])

  const fieldsByProject = useMemo(() => {
    const map = new Map<string, ProjectField[]>()
    for (const f of fields) {
      const list = map.get(f.projectId) ?? []
      list.push(f)
      map.set(f.projectId, list)
    }
    return map
  }, [fields])

  const idWidthClass = useMemo(() => {
    let maxNumber = 0
    for (const issue of issues) {
      if (issue.number > maxNumber) maxNumber = issue.number
    }
    if (maxNumber >= 1000) return 'w-[44px]'
    if (maxNumber >= 100) return 'w-[36px]'
    return 'w-[30px]'
  }, [issues])

  const groups = useMemo<IssueGroup[]>(() => {
    const sortedTopLevel = [...topLevel].sort((a, b) =>
      compareIssuesWithDisplay(
        a.issue,
        b.issue,
        ordering,
        orderingDirection,
        orderCompletedByRecency
      )
    )

    const buildFlatEntries = (nodes: IssueTreeNode[]): GroupNodeEntry[] => {
      if (showSubIssues) {
        return nodes.map((node) => ({
          node,
          visibleChildren: node.children,
          dimmed: false
        }))
      }
      const flat: GroupNodeEntry[] = []
      for (const node of nodes) {
        flat.push({ node, visibleChildren: [], dimmed: false })
        for (const child of node.children) {
          flat.push({
            node: { issue: child, children: [], progressCompleted: 0, progressTotal: 0 },
            visibleChildren: [],
            dimmed: false
          })
        }
      }
      return flat
    }

    const applyDir = <T,>(arr: T[]): T[] => (groupingDirection === 'desc' ? [...arr].reverse() : arr)

    if (grouping === 'none') {
      const entries = buildFlatEntries(sortedTopLevel)
      const matchingCount = entries.reduce((sum, e) => sum + 1 + e.visibleChildren.length, 0)
      return [{ key: 'all', label: t('header.groupNone'), kind: 'none', entries, matchingCount }]
    }

    if (grouping === 'priority') {
      const map = new Map<string, IssueTreeNode[]>()
      const defaultOrder = ['Urgent', 'High', 'Medium', 'Low', 'No priority']
      for (const label of defaultOrder) map.set(label, [])
      for (const opt of priorityOptions) {
        if (!map.has(opt.name)) map.set(opt.name, [])
      }
      for (const node of sortedTopLevel) {
        const key = node.issue.priorityName || 'No priority'
        const list = map.get(key) ?? []
        list.push(node)
        map.set(key, list)
      }
      const res: IssueGroup[] = Array.from(map.entries())
        .filter(([, nodes]) => showEmptyGroups || nodes.length > 0)
        .map(([label, nodes]) => {
          const entries = buildFlatEntries(nodes)
          const matchingCount = entries.reduce((sum, e) => sum + 1 + e.visibleChildren.length, 0)
          return { key: label, label, kind: 'priority', entries, matchingCount }
        })
      return applyDir(res)
    }

    if (grouping === 'assignee') {
      const map = new Map<string, { label: string; avatarUrl?: string; nodes: IssueTreeNode[] }>()
      for (const node of sortedTopLevel) {
        const first = parseFirstAssignee(node.issue.assigneesJson)
        const key = first ? first.login.toLowerCase() : '__unassigned__'
        const bucket = map.get(key) ?? {
          label: first ? first.login : t('common.unassigned'),
          avatarUrl: first?.avatarUrl,
          nodes: []
        }
        bucket.nodes.push(node)
        map.set(key, bucket)
      }
      const res: IssueGroup[] = Array.from(map.entries())
        .sort(([ak, a], [bk, b]) => {
          if (ak === '__unassigned__') return 1
          if (bk === '__unassigned__') return -1
          return a.label.localeCompare(b.label)
        })
        .map(([key, bucket]) => {
          const entries = buildFlatEntries(bucket.nodes)
          const matchingCount = entries.reduce((sum, e) => sum + 1 + e.visibleChildren.length, 0)
          return {
            key,
            label: bucket.label,
            kind: 'assignee',
            avatarUrl: bucket.avatarUrl,
            entries,
            matchingCount
          }
        })
      return applyDir(res)
    }

    if (grouping === 'agent') {
      const map = new Map<
        string,
        { label: string; provider?: AgentProviderId; nodes: IssueTreeNode[] }
      >()
      for (const node of sortedTopLevel) {
        const firstSession = parseCachedAgentSessions(node.issue)[0]
        const key = firstSession ? firstSession.provider : '__none__'
        const provider = firstSession?.provider
        const label = provider ? AGENT_PROVIDER_META[provider].label : t('filter.agentNone')
        const bucket = map.get(key) ?? { label, provider, nodes: [] }
        bucket.nodes.push(node)
        map.set(key, bucket)
      }
      const res: IssueGroup[] = Array.from(map.entries())
        .sort(([ak, a], [bk, b]) => {
          if (ak === '__none__') return 1
          if (bk === '__none__') return -1
          return a.label.localeCompare(b.label)
        })
        .map(([key, bucket]) => {
          const entries = buildFlatEntries(bucket.nodes)
          const matchingCount = entries.reduce((sum, e) => sum + 1 + e.visibleChildren.length, 0)
          return {
            key,
            label: bucket.label,
            kind: 'agent',
            agentProvider: bucket.provider,
            entries,
            matchingCount
          }
        })
      return applyDir(res)
    }

    if (grouping === 'repo') {
      const map = new Map<string, IssueTreeNode[]>()
      for (const node of sortedTopLevel) {
        const repoShort = node.issue.repoNameWithOwner.split('/').pop() || node.issue.repoNameWithOwner
        const list = map.get(repoShort) ?? []
        list.push(node)
        map.set(repoShort, list)
      }
      const res: IssueGroup[] = Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([label, nodes]) => {
          const entries = buildFlatEntries(nodes)
          const matchingCount = entries.reduce((sum, e) => sum + 1 + e.visibleChildren.length, 0)
          return { key: label, label, kind: 'repo', entries, matchingCount }
        })
      return applyDir(res)
    }

    // Default: grouping === 'status'
    const buckets = new Map<string, { entries: GroupNodeEntry[]; matchingCount: number }>()
    const ensureBucket = (statusLabel: string) => {
      let bucket = buckets.get(statusLabel)
      if (!bucket) {
        bucket = { entries: [], matchingCount: 0 }
        buckets.set(statusLabel, bucket)
      }
      return bucket
    }

    for (const opt of statusOptions) {
      ensureBucket(opt.name)
    }

    for (const node of sortedTopLevel) {
      const parentStatus = node.issue.statusName || 'No Status'

      if (!showSubIssues) {
        const bucket = ensureBucket(parentStatus)
        bucket.entries.push({ node, visibleChildren: [], dimmed: false })
        bucket.matchingCount += 1
        for (const child of node.children) {
          const childStatus = child.statusName || 'No Status'
          const childBucket = ensureBucket(childStatus)
          childBucket.entries.push({
            node: {
              issue: child,
              children: [],
              progressCompleted: 0,
              progressTotal: 0
            },
            visibleChildren: [],
            dimmed: false
          })
          childBucket.matchingCount += 1
        }
        continue
      }

      if (nestedSubIssues === 'all') {
        const parentBucket = ensureBucket(parentStatus)
        parentBucket.entries.push({
          node,
          visibleChildren: node.children,
          dimmed: false
        })
        parentBucket.matchingCount += 1 + node.children.length
        continue
      }

      const matchingParentChildren = node.children.filter(
        (c) => (c.statusName || 'No Status') === parentStatus
      )
      const parentBucket = ensureBucket(parentStatus)
      parentBucket.entries.push({
        node,
        visibleChildren: matchingParentChildren,
        dimmed: false
      })
      parentBucket.matchingCount += 1 + matchingParentChildren.length

      // Group children whose status differs under their own status section with dimmed context parent
      const byOtherStatus = new Map<string, RailIssue[]>()
      for (const child of node.children) {
        const childStatus = child.statusName || 'No Status'
        if (childStatus === parentStatus) continue
        const list = byOtherStatus.get(childStatus) ?? []
        list.push(child)
        byOtherStatus.set(childStatus, list)
      }
      for (const [childStatus, matchingChildren] of byOtherStatus.entries()) {
        const childBucket = ensureBucket(childStatus)
        childBucket.entries.push({
          node,
          visibleChildren: matchingChildren,
          dimmed: true
        })
        childBucket.matchingCount += matchingChildren.length
      }
    }

    const res: IssueGroup[] = Array.from(buckets.entries())
      .filter(([, b]) => showEmptyGroups || b.entries.length > 0)
      .sort(([a], [b]) => statusSortRank(a) - statusSortRank(b))
      .map(([label, b]) => ({
        key: label,
        label,
        kind: 'status',
        entries: b.entries,
        matchingCount: b.matchingCount
      }))
    return applyDir(res)
  }, [
    topLevel,
    grouping,
    groupingDirection,
    ordering,
    orderingDirection,
    orderCompletedByRecency,
    statusOptions,
    priorityOptions,
    showSubIssues,
    nestedSubIssues,
    showEmptyGroups,
    t
  ])

  const openStatusPicker = (issue: RailIssue, rect: DOMRect) => {
    clearHoverTooltip()
    setPriorityPickerTarget(null)
    setAssigneePickerTarget(null)
    setSubIssuePopoverTarget(null)
    setStatusPickerTarget((prev) =>
      prev?.issue.projectItemId === issue.projectItemId ? null : { issue, anchorRect: rect }
    )
  }

  const openPriorityPicker = (issue: RailIssue, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    clearHoverTooltip()
    setStatusPickerTarget(null)
    setAssigneePickerTarget(null)
    setSubIssuePopoverTarget(null)
    const rect = e.currentTarget.getBoundingClientRect()
    setPriorityPickerTarget((prev) =>
      prev?.issue.projectItemId === issue.projectItemId ? null : { issue, anchorRect: rect }
    )
  }

  const openAssigneePicker = (issue: RailIssue, e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation()
    clearHoverTooltip()
    setStatusPickerTarget(null)
    setPriorityPickerTarget(null)
    setSubIssuePopoverTarget(null)
    const rect = e.currentTarget.getBoundingClientRect()
    setAssigneePickerTarget((prev) =>
      prev?.issue.projectItemId === issue.projectItemId ? null : { issue, anchorRect: rect }
    )
  }

  const openSubIssuePopover = (
    groupKey: string,
    parentIssue: RailIssue,
    children: RailIssue[],
    rect: DOMRect
  ) => {
    clearHoverTooltip()
    setStatusPickerTarget(null)
    setPriorityPickerTarget(null)
    setAssigneePickerTarget(null)
    setSubIssuePopoverTarget((prev) =>
      prev?.parentIssue.issueId === parentIssue.issueId && prev.groupKey === groupKey
        ? null
        : { groupKey, parentIssue, subIssues: children, anchorRect: rect }
    )
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 's' && key !== 'a') return

      const target = e.target as HTMLElement | null
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable
      if (
        isInput ||
        statusPickerTarget ||
        priorityPickerTarget ||
        assigneePickerTarget ||
        subIssuePopoverTarget
      ) {
        return
      }

      const targetIssue =
        hoveredRowIssueRef.current ??
        issues.find((i) => i.projectItemId === selectedIssueItemId) ??
        null
      if (!targetIssue) return

      if (key === 's') {
        const btn = statusBtnRefs.current.get(targetIssue.projectItemId)
        if (!btn) return
        e.preventDefault()
        clearHoverTooltip()
        setPriorityPickerTarget(null)
        setAssigneePickerTarget(null)
        setSubIssuePopoverTarget(null)
        setStatusPickerTarget({ issue: targetIssue, anchorRect: btn.getBoundingClientRect() })
      } else if (key === 'a') {
        const btn = assigneeBtnRefs.current.get(targetIssue.projectItemId)
        if (!btn) return
        e.preventDefault()
        clearHoverTooltip()
        setStatusPickerTarget(null)
        setPriorityPickerTarget(null)
        setSubIssuePopoverTarget(null)
        setAssigneePickerTarget({ issue: targetIssue, anchorRect: btn.getBoundingClientRect() })
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    issues,
    selectedIssueItemId,
    statusPickerTarget,
    priorityPickerTarget,
    assigneePickerTarget,
    subIssuePopoverTarget
  ])

  const toggleGroup = (key: string) =>
    setCollapsedGroups((s) => ({ ...s, [key]: !s[key] }))

  const toggleParent = (groupKey: string, issueId: string, e?: React.MouseEvent) => {
    e?.stopPropagation()
    const k = `${groupKey}:${issueId}`
    setCollapsedParents((s) => ({ ...s, [k]: !s[k] }))
  }

  if (issues.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] p-8 gap-2.5 text-center">
        {hiddenByFiltersCount > 0 ? (
          <>
            <p className="text-[length:var(--fs-base)] font-medium text-[var(--text-secondary)]">
              {t('filter.hiddenCount', { count: hiddenByFiltersCount })}
            </p>
            <button
              type="button"
              onClick={clearFilters}
              className="inline-flex items-center gap-1.5 h-[28px] px-3 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)] transition-colors"
            >
              <span>{t('filter.clearFilters')}</span>
              <X className="w-3 h-3 text-[var(--text-muted)]" />
            </button>
          </>
        ) : (
          <>
            <p className="text-[length:var(--fs-base)] font-medium text-[var(--text-secondary)]">
              {t('list.emptyTitle')}
            </p>
            <p className="text-[length:var(--fs-sm)]">{t('list.emptyHint')}</p>
          </>
        )}
      </div>
    )
  }

  const renderIssueRow = (
    issue: RailIssue,
    opts: {
      groupKey: string
      isChild?: boolean
      isLastChild?: boolean
      hasChildren?: boolean
      isExpanded?: boolean
      dimmed?: boolean
      children?: RailIssue[]
      progressCompleted?: number
      progressTotal?: number
    }
  ) => {
    const selected = selectedIssueItemId === issue.projectItemId
    const agentSessions = parseCachedAgentSessions(issue)
    const repoShort = issue.repoNameWithOwner.split('/').pop() || issue.repoNameWithOwner
    const showProgress =
      !opts.isChild && typeof opts.progressTotal === 'number' && opts.progressTotal > 0
    const assignee = parseFirstAssignee(issue.assigneesJson)
    const labels = displayProperties.labels ? parseIssueJsonArray<IssueLabel>(issue.labelsJson) : []

    return (
      <div
        key={`${opts.groupKey}-${opts.dimmed ? 'ctx-' : ''}${issue.projectItemId}`}
        onClick={() => selectIssue(issue.projectItemId)}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          clearHoverTooltip()
          setStatusPickerTarget(null)
          setPriorityPickerTarget(null)
          setAssigneePickerTarget(null)
          setSubIssuePopoverTarget(null)
          setContextMenuTarget({ issue, position: { x: e.clientX, y: e.clientY } })
        }}
        onMouseEnter={() => {
          hoveredRowIssueRef.current = issue
        }}
        onMouseLeave={() => {
          if (hoveredRowIssueRef.current?.projectItemId === issue.projectItemId) {
            hoveredRowIssueRef.current = null
          }
        }}
        className={`group relative flex items-center h-[var(--row-h)] mx-3 rounded-[7px] cursor-pointer transition-colors ${
          opts.isChild ? 'pl-[40px] pr-4' : 'px-4'
        } ${selected ? 'bg-[var(--bg-selected)]' : 'hover:bg-[var(--bg-hover)]'} ${
          opts.dimmed ? 'opacity-50 hover:opacity-80' : ''
        }`}
      >
        {/* Parent downward tree stem when expanded */}
        {!opts.isChild && opts.hasChildren && opts.isExpanded && (
          <div className="pointer-events-none absolute left-[23px] bottom-0 h-[8px] w-px bg-[var(--tree-line)] rounded-t-full" />
        )}

        {/* Linear-style diagonal curved fishbone spine for sub-issues */}
        {opts.isChild && (
          <>
            <div
              className={`pointer-events-none absolute left-[23px] top-0 w-px bg-[var(--tree-line)] ${
                opts.isLastChild ? 'h-[calc(50%-5px)]' : 'bottom-0'
              }`}
            />
            <svg
              width="10"
              height="12"
              viewBox="0 0 10 12"
              fill="none"
              className="pointer-events-none absolute left-[23px] top-[calc(50%-7px)] overflow-visible"
            >
              <path
                d="M 0.5 0 V 2.8 Q 0.5 5.2 2.4 6.3 L 8.5 9.6"
                stroke="var(--tree-line)"
                strokeWidth="1.15"
                strokeLinecap="round"
              />
            </svg>
          </>
        )}

        {/* Priority button (opens searchable PriorityPicker popover) */}
        {displayProperties.priority && (
          <button
            onClick={(e) => openPriorityPicker(issue, e)}
            className="w-[16px] h-[22px] shrink-0 flex items-center justify-center rounded hover:bg-[var(--bg-hover)] mr-1.5"
            title={t('list.priorityTooltip', {
              label: issue.priorityName || t('common.noPriority')
            })}
          >
            <PriorityBadge
              priorityName={issue.priorityName}
              showLabel={false}
              subtleWhenEmpty={true}
            />
          </button>
        )}

        {/* Razor-straight Issue ID column (crisp medium-slate matching Linear) */}
        {displayProperties.id && (
          <span
            className={`${idWidthClass} mr-2 shrink-0 text-[length:var(--fs-meta)] font-[450] text-[var(--text-id)] tabular-nums whitespace-nowrap select-none`}
          >
            #{issue.number}
          </span>
        )}

        {/* Status circle (hover -> Time in status, click / S -> StatusPicker) */}
        {displayProperties.status && (
          <button
            ref={(el) => {
              if (el) statusBtnRefs.current.set(issue.projectItemId, el)
              else statusBtnRefs.current.delete(issue.projectItemId)
            }}
            type="button"
            onMouseEnter={(e) => {
              if (!statusPickerTarget) scheduleHoverTooltip(issue, e.currentTarget)
            }}
            onMouseLeave={clearHoverTooltip}
            onClick={(e) => {
              e.stopPropagation()
              openStatusPicker(issue, e.currentTarget.getBoundingClientRect())
            }}
            className="shrink-0 mr-2 p-0.5 rounded hover:bg-[var(--bg-hover)]"
          >
            <StatusIcon statusName={issue.statusName} size={14} />
          </button>
        )}

        {/* Title (Linear style: PingFang SC + Inter 500 weight) */}
        {displayProperties.amp && agentSessions.length > 0 ? (
          <AdaptiveTitleWithBadges
            title={issue.title}
            isClosed={issue.state === 'CLOSED'}
            sessions={agentSessions}
            pendingSync={issue.pendingSync || issue.syncOutcome === 'uncertain'}
            pendingSyncTitle={
              issue.syncOutcome === 'uncertain'
                ? t('error.writeUnconfirmed')
                : issue.syncOutcome === 'failed'
                  ? t('error.writeStopped')
                  : t('common.pendingSync')
            }
            containerCompact={containerCompact}
            fontSize={fontSize}
            layoutTrigger={`${displayLayoutKey}:${opts.isChild ? 1 : 0}:${labels.length}:${showProgress ? 1 : 0}:${issue.commentsCount > 0 ? 1 : 0}:${assignee ? 1 : 0}`}
            onOpenAgentUrl={(url) => void window.rail.openExternal(url)}
          />
        ) : (
          <div className="flex-1 min-w-0 flex items-center gap-2 pr-3">
            <span
              className={`text-[length:var(--fs-base)] font-medium tracking-[-0.006em] truncate ${
                issue.state === 'CLOSED'
                  ? 'text-[var(--text-secondary)]'
                  : 'text-[var(--text-primary)]'
              }`}
            >
              {issue.title}
            </span>

            {(issue.pendingSync || issue.syncOutcome === 'uncertain') && (
              <span
                className="shrink-0 w-1.5 h-1.5 rounded-full bg-[#E5A00D]"
                title={
                  issue.syncOutcome === 'uncertain'
                    ? t('error.writeUnconfirmed')
                    : issue.syncOutcome === 'failed'
                      ? t('error.writeStopped')
                      : t('common.pendingSync')
                }
              />
            )}
          </div>
        )}

        {/* Minimalist Linear right metadata column */}
        <div className="shrink-0 flex items-center gap-3.5 text-[length:var(--fs-meta)] text-[var(--text-muted)] whitespace-nowrap">
          {(() => {
            const openBlockers = getOpenBlockers(issue, issueById)
            const issuePrs = issuePrIndex
              ? lookupIssuePullRequests(issue, issuePrIndex, linkedPrsByIssueId)
              : EMPTY_PULL_REQUESTS
            return (
              <>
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
                {issuePrs.length > 0 && <PullRequestPill prs={issuePrs} variant="list" />}
              </>
            )
          })()}

          {displayProperties.labels && labels.length > 0 && (
            <div className="hidden sm:flex items-center gap-1">
              {labels.slice(0, 2).map((lbl) => (
                <span
                  key={lbl.name}
                  className="inline-flex items-center gap-1 h-[20px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-secondary)] max-w-[110px]"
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
            </div>
          )}

          {showProgress && (
            <ProgressRingPill
              completed={opts.progressCompleted ?? 0}
              total={opts.progressTotal ?? 0}
              onClick={
                opts.children && opts.children.length > 0
                  ? (e) => {
                      e.stopPropagation()
                      openSubIssuePopover(
                        opts.groupKey,
                        issue,
                        opts.children!,
                        e.currentTarget.getBoundingClientRect()
                      )
                    }
                  : opts.hasChildren
                    ? (e) => toggleParent(opts.groupKey, issue.issueId, e)
                    : undefined
              }
            />
          )}

          {displayProperties.repo && (
            <span
              className="max-w-[120px] truncate text-[var(--text-muted)]"
              title={issue.repoNameWithOwner}
            >
              {repoShort}
            </span>
          )}

          {displayProperties.comments && issue.commentsCount > 0 && (
            <span className="inline-flex items-center gap-1 tabular-nums">
              <MessageSquare className="w-3 h-3 opacity-70" />
              <span>{issue.commentsCount}</span>
            </span>
          )}

          {displayProperties.timeInStatus && (
            <span
              className="tabular-nums text-[length:var(--fs-meta)] text-[var(--text-muted)]"
              title={t('header.propTimeInStatus')}
            >
              {formatTimeInStatus(issue.updatedAt, lang)}
            </span>
          )}

          {/* Clickable Assignee avatar slot -> Assign to... [A] */}
          {displayProperties.assignee && (
            <button
              ref={(el) => {
                if (el) assigneeBtnRefs.current.set(issue.projectItemId, el)
                else assigneeBtnRefs.current.delete(issue.projectItemId)
              }}
              type="button"
              onClick={(e) => openAssigneePicker(issue, e)}
              className="w-[22px] h-[22px] flex items-center justify-center rounded-full hover:bg-[var(--bg-hover)] shrink-0 transition-colors"
              title={
                assignee
                  ? t('list.assigneeTooltip', { login: assignee.login })
                  : t('list.unassignedTooltip')
              }
            >
              {assignee ? (
                assignee.avatarUrl ? (
                  <img
                    src={assignee.avatarUrl}
                    alt={assignee.login}
                    className="w-4 h-4 rounded-full object-cover"
                  />
                ) : (
                  <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9.5px] font-semibold flex items-center justify-center uppercase">
                    {assignee.login.slice(0, 1)}
                  </span>
                )
              ) : (
                <UnassignedAvatar size={15} />
              )}
            </button>
          )}

          {displayProperties.updated && (
            <span className="min-w-[44px] text-right tabular-nums whitespace-nowrap shrink-0">
              {formatShortDate(issue.updatedAt, lang)}
            </span>
          )}
        </div>
      </div>
    )
  }

  const pickerPriorityOptions = priorityPickerTarget
    ? (fieldsByProject
        .get(priorityPickerTarget.issue.projectId)
        ?.find((f) => f.name.toLowerCase() === 'priority')?.options ?? priorityOptions)
    : []

  const pickerStatusOptions = statusPickerTarget
    ? (fieldsByProject
        .get(statusPickerTarget.issue.projectId)
        ?.find((f) => f.name.toLowerCase() === 'status')?.options ?? statusOptions)
    : []

  return (
    <div
      ref={listContainerRef}
      onScroll={clearHoverTooltip}
      className="issue-list-container flex-1 overflow-y-auto py-3 space-y-3.5 relative"
    >
      {groups.map((group) => {
        const isCollapsed = Boolean(collapsedGroups[group.key])

        return (
          <section key={group.key}>
            {/* Solid sticky group header: rows must disappear fully beneath it. */}
            <div className="sticky top-0 z-20 bg-[var(--bg-canvas)]">
            <div
              onClick={() => toggleGroup(group.key)}
              className="group/hdr sticky top-0 z-20 mx-3 px-4 h-[38px] rounded-[7px] flex items-center justify-between bg-[var(--bg-group)] border-b border-[var(--border-subtle)] cursor-pointer select-none"
            >
              <div className="flex items-center gap-2 min-w-0">
                <ChevronDown
                  className={`w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0 transition-transform duration-150 ${
                    isCollapsed ? '-rotate-90' : ''
                  }`}
                />

                {group.kind === 'status' ? (
                  <StatusIcon statusName={group.label} size={14} />
                ) : group.kind === 'priority' ? (
                  <PriorityBadge priorityName={group.label} showLabel={false} subtleWhenEmpty />
                ) : group.kind === 'assignee' ? (
                  group.avatarUrl ? (
                    <img
                      src={group.avatarUrl}
                      alt={group.label}
                      className="w-4 h-4 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <UnassignedAvatar size={14} />
                  )
                ) : group.kind === 'agent' ? (
                  group.agentProvider ? (
                    <AgentProviderIcon provider={group.agentProvider} size={14} />
                  ) : (
                    <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  )
                ) : group.kind === 'none' ? (
                  <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                ) : (
                  <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                )}

                <span className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)] truncate">
                  {group.label}
                </span>
                <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] font-semibold tabular-nums">
                  {group.matchingCount}
                </span>
              </div>

              {project && group.kind === 'status' && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    openCreateIssueModal({ defaultStatus: group.label })
                  }}
                  className="p-1 rounded text-[var(--text-muted)] opacity-0 group-hover/hdr:opacity-100 hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-opacity"
                  title={t('list.newInGroupTooltip', { group: group.label })}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            </div>

            {!isCollapsed && (
              <div className="py-1">
                {group.entries.map((entry) => {
                  const hasChildren = showSubIssues && entry.visibleChildren.length > 0
                  const parentKey = `${group.key}:${entry.node.issue.issueId}`
                  const isExpanded = hasChildren && !collapsedParents[parentKey]
                  const sortedChildren = isExpanded
                    ? [...entry.visibleChildren].sort((a, b) =>
                        compareIssuesWithDisplay(
                          a,
                          b,
                          ordering,
                          orderingDirection,
                          orderCompletedByRecency
                        )
                      )
                    : []

                  return (
                    <div key={`${group.key}-${entry.node.issue.projectItemId}`}>
                      {renderIssueRow(entry.node.issue, {
                        groupKey: group.key,
                        hasChildren,
                        isExpanded,
                        dimmed: entry.dimmed,
                        children: entry.node.children,
                        progressCompleted: entry.node.progressCompleted,
                        progressTotal: entry.node.progressTotal
                      })}
                      {isExpanded &&
                        sortedChildren.map((child, idx) =>
                          renderIssueRow(child, {
                            groupKey: group.key,
                            isChild: true,
                            isLastChild: idx === sortedChildren.length - 1
                          })
                        )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )
      })}

      {hiddenByFiltersCount > 0 && (
        <div className="flex items-center justify-center gap-3 py-5 text-[length:var(--fs-sm)] text-[var(--text-muted)]">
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

      {priorityPickerTarget && (
        <PriorityPicker
          issue={priorityPickerTarget.issue}
          priorityOptions={pickerPriorityOptions}
          anchorRect={priorityPickerTarget.anchorRect}
          onClose={() => setPriorityPickerTarget(null)}
          onSelect={(optionId, priorityName) => {
            const targetIssue = priorityPickerTarget.issue
            void updatePriority({
              projectId: targetIssue.projectId,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              priorityOptionId: optionId,
              priorityName
            })
          }}
        />
      )}

      {statusHoverTarget &&
        !statusPickerTarget &&
        !priorityPickerTarget &&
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
          statusOptions={pickerStatusOptions}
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
          subIssues={[...subIssuePopoverTarget.subIssues].sort((a, b) =>
            compareIssuesWithDisplay(
              a,
              b,
              ordering,
              orderingDirection,
              orderCompletedByRecency
            )
          )}
          anchorRect={subIssuePopoverTarget.anchorRect}
          isInlineExpanded={!collapsedParents[`${subIssuePopoverTarget.groupKey}:${subIssuePopoverTarget.parentIssue.issueId}`]}
          onToggleInlineExpand={() =>
            toggleParent(
              subIssuePopoverTarget.groupKey,
              subIssuePopoverTarget.parentIssue.issueId
            )
          }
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
