import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Link2,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Tag,
  Terminal,
  Trash2,
  Unlock,
  UserPlus,
  X
} from 'lucide-react'
import { makeWorktreeKey } from '../../../shared/agent-dispatch'
import {
  extractAgentSessionsFromSignals,
  extractCommentAgentSessions,
  mergeAgentSessions
} from '../../../shared/agent-sessions'
import {
  getOpenBlockers,
  isCompletedStatus,
  isPullRequestHeadOid,
  parseBlockedBy,
  parseCachedAgentSessions
} from '../../../shared/helpers'
import { stripMarkdownHtmlComments } from '../../../shared/markdown'
import type {
  IssueAssignee,
  IssueLabel,
  ProjectFieldOption,
  PullRequestMergeMethod,
  RailComment,
  RailIssue,
  RailLinkedPR,
  RailProject,
  RailTimelineEvent
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentSessionBadges, AgentSessionPill } from './AgentBadge'
import { AssigneePicker, collectAssigneeCandidates } from './AssigneePicker'
import { MarkdownContent } from './MarkdownContent'
import { PriorityPicker } from './PriorityPicker'
import { StatusHoverTooltip, StatusPicker } from './StatusPicker'
import { SubIssuePopover } from './SubIssuePopover'
import {
  formatRelativeTime,
  MiniProgressRing,
  PriorityBadge,
  ProgressRingPill,
  StatusIcon,
  UnassignedAvatar
} from './StatusIcons'

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export function IssueDetailDrawer({
  issue,
  project,
  allProjectIssues,
  allViewIssues,
  statusOptions,
  priorityOptions,
  compact
}: {
  issue: RailIssue
  project: RailProject
  allProjectIssues: RailIssue[]
  allViewIssues?: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
  compact: boolean
}): React.ReactElement {
  const { resolvedLanguage, t } = useI18n()
  const {
    snapshot,
    selectProject,
    selectIssue,
    updateStatus,
    updatePriority,
    updateAssignees,
    updateIssueContent,
    createIssue,
    addComment,
    mergePullRequest,
    markPullRequestReady,
    openDispatchModal,
    refreshWorktreeStatuses,
    setWorktreeLock,
    removeWorktree,
    openWorktreePath,
    worktreeStatusByKey,
    showToast,
    commentsByIssueId,
    timelineByIssueId,
    linkedPrsByIssueId,
    loadingCommentsFor
  } = useRailStore()

  const assigneeCandidates = useMemo(() => collectAssigneeCandidates(snapshot), [snapshot])

  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(issue.title)
  const [editingBody, setEditingBody] = useState(false)
  const [bodyDraft, setBodyDraft] = useState(issue.body)
  const [newSubTitle, setNewSubTitle] = useState('')
  const [addingSub, setAddingSub] = useState(false)
  const [subsCollapsed, setSubsCollapsed] = useState(false)
  const [hideCompletedSubs, setHideCompletedSubs] = useState(false)
  const [commentDraft, setCommentDraft] = useState('')
  const [mergeMethodByPr, setMergeMethodByPr] = useState<Record<string, PullRequestMergeMethod>>({})
  const [openMergeMenuPrId, setOpenMergeMenuPrId] = useState<string | null>(null)
  const [prBusyId, setPrBusyId] = useState<string | null>(null)
  const [prErrorById, setPrErrorById] = useState<Record<string, string>>({})
  const [priorityTarget, setPriorityTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [statusTarget, setStatusTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [assigneeTarget, setAssigneeTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [statusHoverTarget, setStatusHoverTarget] = useState<{
    issue: RailIssue
    anchorRect: DOMRect
  } | null>(null)
  const [subIssuePopoverAnchor, setSubIssuePopoverAnchor] = useState<DOMRect | null>(null)
  const [wtBusy, setWtBusy] = useState(false)
  const [wtLockBusy, setWtLockBusy] = useState(false)
  const [wtForcePrompt, setWtForcePrompt] = useState<{
    dirtyCount: number
    aheadCount: number
    isLocked: boolean
  } | null>(null)
  const [wtError, setWtError] = useState<string | null>(null)
  const [wtDeleteBranch, setWtDeleteBranch] = useState(false)
  const hoverTimerRef = useRef<number | null>(null)
  const statusBtnRef = useRef<HTMLButtonElement>(null)
  const assigneeBtnRef = useRef<HTMLButtonElement>(null)

  const clearStatusHover = (): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
    setStatusHoverTarget(null)
  }

  const scheduleStatusHover = (targetIssue: RailIssue, el: HTMLButtonElement): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      setStatusHoverTarget({ issue: targetIssue, anchorRect: el.getBoundingClientRect() })
    }, 160)
  }

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    setTitleDraft(issue.title)
    setBodyDraft(issue.body)
    setEditingTitle(false)
    setEditingBody(false)
    setAddingSub(false)
    setNewSubTitle('')
    setPriorityTarget(null)
    setStatusTarget(null)
    setAssigneeTarget(null)
    setSubIssuePopoverAnchor(null)
    setOpenMergeMenuPrId(null)
    setPrBusyId(null)
    setPrErrorById({})
    setWtBusy(false)
    setWtLockBusy(false)
    setWtForcePrompt(null)
    setWtError(null)
    setWtDeleteBranch(false)
    clearStatusHover()
  }, [issue.projectItemId, issue.title, issue.body])

  useEffect(() => {
    if (!openMergeMenuPrId) return
    const onMouseDown = () => setOpenMergeMenuPrId(null)
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [openMergeMenuPrId])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 's' && key !== 'a') return

      const target = e.target as HTMLElement | null
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable
      if (isInput || statusTarget || priorityTarget || assigneeTarget || subIssuePopoverAnchor) return

      if (key === 's' && statusBtnRef.current) {
        e.preventDefault()
        clearStatusHover()
        setPriorityTarget(null)
        setAssigneeTarget(null)
        setStatusTarget({ issue, anchorRect: statusBtnRef.current.getBoundingClientRect() })
      } else if (key === 'a' && assigneeBtnRef.current) {
        e.preventDefault()
        clearStatusHover()
        setStatusTarget(null)
        setPriorityTarget(null)
        setAssigneeTarget({ issue, anchorRect: assigneeBtnRef.current.getBoundingClientRect() })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [issue, statusTarget, priorityTarget, assigneeTarget, subIssuePopoverAnchor])

  const navList =
    allViewIssues && allViewIssues.length > 0 ? allViewIssues : allProjectIssues
  const currentIdx = navList.findIndex((i) => i.projectItemId === issue.projectItemId)
  const prevIssue = currentIdx > 0 ? navList[currentIdx - 1] : null
  const nextIssue =
    currentIdx >= 0 && currentIdx < navList.length - 1 ? navList[currentIdx + 1] : null

  const subIssues = useMemo(
    () =>
      allProjectIssues
        .filter((i) => i.parentIssueId === issue.issueId)
        .sort((a, b) => a.number - b.number),
    [allProjectIssues, issue.issueId]
  )

  const ancestors = useMemo(() => {
    const byId = new Map<string, RailIssue>()
    for (const i of allProjectIssues) byId.set(i.issueId, i)
    const chain: RailIssue[] = []
    const visited = new Set<string>([issue.issueId])
    let curParentId = issue.parentIssueId
    while (curParentId && !visited.has(curParentId)) {
      visited.add(curParentId)
      const p = byId.get(curParentId)
      if (!p) break
      chain.unshift(p)
      curParentId = p.parentIssueId
    }
    return chain
  }, [allProjectIssues, issue.issueId, issue.parentIssueId])

  const parentIssue = ancestors.length > 0 ? ancestors[ancestors.length - 1] : null

  const parentSiblings = useMemo(() => {
    if (!parentIssue) return []
    return allProjectIssues
      .filter((i) => i.parentIssueId === parentIssue.issueId)
      .sort((a, b) => a.number - b.number)
  }, [allProjectIssues, parentIssue])

  const parentSubStats = useMemo(() => {
    if (!parentIssue) return null
    const total = Math.max(parentIssue.subIssuesTotal, parentSiblings.length)
    const done =
      parentSiblings.length > 0
        ? Math.max(
            parentIssue.subIssuesCompleted,
            parentSiblings.filter((s) => s.state === 'CLOSED' || isCompletedStatus(s.statusName))
              .length
          )
        : parentIssue.subIssuesCompleted
    return { done, total }
  }, [parentIssue, parentSiblings])

  const comments = commentsByIssueId[issue.issueId] ?? []
  const timelineEvents = timelineByIssueId[issue.issueId] ?? []
  const linkedPrs = linkedPrsByIssueId[issue.issueId] ?? []
  const isLoadingComments = loadingCommentsFor === issue.issueId

  const worktreeKey =
    issue.repoNameWithOwner && issue.number > 0
      ? makeWorktreeKey(issue.repoNameWithOwner, issue.number)
      : ''
  const issueWorktree = useMemo(() => {
    if (!worktreeKey) return null
    return (
      snapshot?.worktrees.find(
        (w) => makeWorktreeKey(w.repoNameWithOwner, w.issueNumber) === worktreeKey
      ) ?? null
    )
  }, [snapshot?.worktrees, worktreeKey])
  const issueWorktreeStatus = worktreeKey ? worktreeStatusByKey[worktreeKey] ?? null : null

  useEffect(() => {
    if (issueWorktree) {
      void refreshWorktreeStatuses()
    }
  }, [snapshot?.worktrees, refreshWorktreeStatuses])

  const shouldHighlightCleanup =
    Boolean(issueWorktree) &&
    (issue.state === 'CLOSED' ||
      isCompletedStatus(issue.statusName) ||
      linkedPrs.some((pr) => pr.state === 'MERGED'))

  const blockedByRefs = useMemo(() => parseBlockedBy(issue), [issue])
  const openBlockers = useMemo(
    () => getOpenBlockers(issue, snapshot?.issues ?? []),
    [issue, snapshot?.issues]
  )
  const openBlockerIds = useMemo(
    () => new Set(openBlockers.map((b) => b.id)),
    [openBlockers]
  )
  const isWorktreeLocked = Boolean(issueWorktreeStatus?.locked ?? (issueWorktree?.locked || issueWorktree?.blockerReason))
  const isManuallyLocked = Boolean(issueWorktreeStatus?.manualLocked ?? issueWorktree?.locked)
  const worktreeLockReason = issueWorktreeStatus?.lockReason ?? issueWorktree?.lockReason ?? issueWorktree?.blockerReason ?? null

  const formatForceReasons = (prompt: {
    dirtyCount: number
    aheadCount: number
    isLocked: boolean
  }): string => {
    const parts: string[] = []
    if (prompt.dirtyCount > 0) parts.push(t('drawer.confirmForceDirty', { count: prompt.dirtyCount }))
    if (prompt.aheadCount > 0) parts.push(t('drawer.confirmForceAhead', { count: prompt.aheadCount }))
    if (prompt.isLocked) parts.push(t('drawer.confirmForceLocked'))
    if (parts.length === 0) parts.push(t('drawer.confirmForceLocked'))
    return t('drawer.confirmForceLead', { reasons: parts.join(' · ') })
  }

  const handleOpenBlocker = (ref: (typeof blockedByRefs)[number]): void => {
    const matched = snapshot?.issues.find(
      (candidate) =>
        candidate.issueId === ref.id ||
        (ref.repoNameWithOwner &&
          candidate.repoNameWithOwner === ref.repoNameWithOwner &&
          candidate.number === ref.number)
    )
    if (matched) {
      if (matched.projectId !== project.id) {
        selectProject(matched.projectId)
      }
      selectIssue(matched.projectItemId)
      return
    }
    if (ref.url) {
      void window.rail.openExternal(ref.url)
    }
  }

  const handleToggleWorktreeLock = async (): Promise<void> => {
    if (!issueWorktree) return
    setWtLockBusy(true)
    setWtError(null)
    try {
      await setWorktreeLock({
        repoNameWithOwner: issueWorktree.repoNameWithOwner,
        issueNumber: issueWorktree.issueNumber,
        locked: !isManuallyLocked,
        reason: !isManuallyLocked ? 'manual' : null
      })
      setWtForcePrompt(null)
      showToast(
        !isManuallyLocked
          ? t('toast.worktreeLocked', { number: issueWorktree.issueNumber })
          : t('toast.worktreeUnlocked', { number: issueWorktree.issueNumber })
      )
    } catch (err) {
      setWtError(err instanceof Error ? err.message : String(err))
    } finally {
      setWtLockBusy(false)
    }
  }

  const handleCleanupWorktree = async (force = false): Promise<void> => {
    if (!issueWorktree) return
    setWtBusy(true)
    setWtError(null)
    try {
      const res = await removeWorktree({
        repoNameWithOwner: issueWorktree.repoNameWithOwner,
        issueNumber: issueWorktree.issueNumber,
        force,
        deleteBranch: wtDeleteBranch
      })
      if (res.removed) {
        setWtForcePrompt(null)
        setWtError(null)
        showToast(t('toast.worktreeCleaned', { number: issueWorktree.issueNumber }))
      } else if (res.needsForce) {
        setWtForcePrompt({
          dirtyCount: res.dirtyCount ?? 0,
          aheadCount: res.aheadCount ?? 0,
          isLocked: Boolean(res.isLocked)
        })
        setWtError(null)
      } else if (res.error) {
        setWtError(res.error)
        showToast(t('toast.worktreeRemoveFailed', { error: res.error }))
      }
    } finally {
      setWtBusy(false)
    }
  }

  const handleMergePr = async (pr: RailLinkedPR, method: PullRequestMergeMethod): Promise<void> => {
    const { id: prId, headRefOid } = pr
    if (!isPullRequestHeadOid(headRefOid) ||
        !window.confirm(t('drawer.confirmReviewedHead', { number: pr.number, oid: headRefOid }))) return
    setOpenMergeMenuPrId(null)
    setPrBusyId(prId)
    setPrErrorById((prev) => {
      const next = { ...prev }
      delete next[prId]
      return next
    })
    try {
      await mergePullRequest({
        accountLogin: issue.accountLogin,
        projectId: project.id,
        issueId: issue.issueId,
        pullRequestId: prId,
        expectedHeadOid: headRefOid,
        mergeMethod: method
      })
    } catch (err) {
      setPrErrorById((prev) => ({
        ...prev,
        [prId]: err instanceof Error ? err.message : String(err)
      }))
    } finally {
      setPrBusyId((cur) => (cur === prId ? null : cur))
    }
  }

  const handleMarkPrReady = async (prId: string): Promise<void> => {
    setPrBusyId(prId)
    setPrErrorById((prev) => {
      const next = { ...prev }
      delete next[prId]
      return next
    })
    try {
      await markPullRequestReady(issue.accountLogin, issue.issueId, prId)
    } catch (err) {
      setPrErrorById((prev) => ({
        ...prev,
        [prId]: err instanceof Error ? err.message : String(err)
      }))
    } finally {
      setPrBusyId((cur) => (cur === prId ? null : cur))
    }
  }

  const activityFeed = useMemo(() => {
    type FeedItem =
      | { type: 'event'; event: RailTimelineEvent; ts: number }
      | { type: 'comment'; comment: RailComment; ts: number }

    const items: FeedItem[] = []
    for (const ev of timelineEvents) {
      items.push({ type: 'event', event: ev, ts: Date.parse(ev.createdAt) || 0 })
    }
    for (const c of comments) {
      items.push({ type: 'comment', comment: c, ts: Date.parse(c.createdAt) || 0 })
    }
    items.sort((a, b) => a.ts - b.ts)

    if (timelineEvents.length === 0) {
      items.unshift({
        type: 'event',
        ts: 0,
        event: {
          id: `${issue.issueId}:fallback-updated`,
          kind: 'created',
          actorLogin: issue.accountLogin,
          actorAvatarUrl: '',
          summary: 'updated',
          createdAt: issue.updatedAt
        }
      })
    }

    return items
  }, [timelineEvents, comments, issue.issueId, issue.accountLogin, issue.updatedAt])

  const agentSessions = useMemo(() => {
    const cached = parseCachedAgentSessions(issue)
    if (comments.length > 0) {
      const live = extractAgentSessionsFromSignals({
        chunks: [issue.body, ...comments.map((c) => c.body)],
        botLogins: comments.map((c) => c.authorLogin)
      })
      return mergeAgentSessions(live, cached)
    }
    return cached
  }, [issue.body, issue.agentSessionsJson, comments])

  const assignees = useMemo(() => parseJsonArray<IssueAssignee>(issue.assigneesJson), [issue.assigneesJson])
  const labels = useMemo(() => parseJsonArray<IssueLabel>(issue.labelsJson), [issue.labelsJson])

  const subCompletedCount = subIssues.filter(
    (s) => s.state === 'CLOSED' || isCompletedStatus(s.statusName)
  ).length
  const totalSubs = Math.max(issue.subIssuesTotal, subIssues.length)
  const doneSubs =
    subIssues.length > 0
      ? Math.max(issue.subIssuesCompleted, subCompletedCount)
      : issue.subIssuesCompleted

  const handleSaveTitle = (): void => {
    setEditingTitle(false)
    const trimmed = titleDraft.trim()
    if (trimmed && trimmed !== issue.title) {
      void updateIssueContent({
        issueId: issue.issueId,
        projectItemId: issue.projectItemId,
        title: trimmed
      })
    } else {
      setTitleDraft(issue.title)
    }
  }

  const handleSaveBody = (): void => {
    setEditingBody(false)
    if (bodyDraft !== issue.body) {
      void updateIssueContent({
        issueId: issue.issueId,
        projectItemId: issue.projectItemId,
        body: bodyDraft
      })
    }
  }

  const handleCreateSubIssue = (e: React.FormEvent): void => {
    e.preventDefault()
    const title = newSubTitle.trim()
    if (!title || !issue.repoId) return
    const todoOpt =
      statusOptions.find((o) => o.name.toLowerCase() === 'todo') ?? statusOptions[0] ?? null
    void createIssue({
      projectId: project.id,
      accountLogin: issue.accountLogin,
      repoId: issue.repoId,
      repoNameWithOwner: issue.repoNameWithOwner,
      title,
      parentIssueId: issue.issueId,
      statusOptionId: todoOpt?.id ?? null,
      statusName: todoOpt?.name ?? 'Todo'
    })
    setNewSubTitle('')
    setAddingSub(false)
  }

  const handlePostComment = (e: React.FormEvent): void => {
    e.preventDefault()
    const text = commentDraft.trim()
    if (!text) return
    void addComment(issue.accountLogin, issue.issueId, text)
    setCommentDraft('')
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)] overflow-hidden">
      {/* Linear Secondary Page Top Breadcrumb Bar (full ancestor path) */}
      <header
        className={`h-[46px] shrink-0 flex items-center justify-between bg-[var(--bg-canvas)] select-none ${
          compact ? 'px-3 gap-2' : 'px-5 gap-3'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            onClick={() => selectIssue(null)}
            className="inline-flex items-center gap-1.5 min-w-0 hover:opacity-85 transition-opacity shrink-0"
            title={t('drawer.backToList')}
          >
            {compact && <ArrowLeft className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />}
            <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
            <span
              className={`inline-flex items-center px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate ${
                compact ? 'max-w-[100px]' : 'max-w-[160px]'
              }`}
            >
              {project.title}
            </span>
          </button>

          {ancestors.map((anc) => (
            <React.Fragment key={anc.issueId}>
              <span className="text-[length:var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">›</span>
              <button
                onClick={() => selectIssue(anc.projectItemId)}
                className="text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums shrink-0 transition-colors"
                title={anc.title}
              >
                {anc.number > 0 ? `#${anc.number}` : anc.title}
              </button>
            </React.Fragment>
          ))}

          <span className="text-[length:var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">›</span>

          <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-id)] tabular-nums shrink-0">
            {issue.number > 0 ? `#${issue.number}` : t('common.syncing')}
          </span>

          {!compact && (
            <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate">
              {issue.title}
            </span>
          )}

          {issue.syncOutcome === 'uncertain' ? (
            <span
              className="text-[length:var(--fs-xs)] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 font-medium shrink-0"
              title={t('error.writeUnconfirmed')}
            >
              {t('common.syncUnconfirmed')}
            </span>
          ) : (
            issue.pendingSync && (
              <span className="text-[length:var(--fs-xs)] px-1.5 py-0.5 rounded-full bg-amber-500/12 text-[#E5A00D] font-medium shrink-0">
                {t('common.pendingSync')}
              </span>
            )
          )}

          {issue.url && (
            <button
              onClick={() => void window.rail.openExternal(issue.url)}
              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
              title={t('common.openInGithub')}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {issue.repoNameWithOwner && issue.number > 0 && (
            <button
              type="button"
              onClick={() => openDispatchModal(issue)}
              className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] transition-colors mr-1"
              title={t('drawer.dispatchTooltip')}
            >
              <Terminal className="w-3 h-3 text-[var(--accent-text)] shrink-0" />
              {!compact && <span>{t('drawer.dispatchBtn')}</span>}
              {issueWorktree && <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />}
            </button>
          )}

          {!compact && currentIdx >= 0 && (
            <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums mr-1">
              {currentIdx + 1} / {navList.length}
            </span>
          )}

          <button
            disabled={!prevIssue}
            onClick={() => prevIssue && selectIssue(prevIssue.projectItemId)}
            className="w-[26px] h-[26px] rounded-full border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 transition-colors"
            title={t('drawer.prevIssue')}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>

          <button
            disabled={!nextIssue}
            onClick={() => nextIssue && selectIssue(nextIssue.projectItemId)}
            className="w-[26px] h-[26px] rounded-full border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 transition-colors"
            title={t('drawer.nextIssue')}
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => selectIssue(null)}
            className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ml-1 transition-colors"
            title={t('drawer.backToList')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>
      <div className="rail-hairline-divider" />

      {/* Main 2-column body */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left spacious document pane */}
        <div className="flex-1 min-w-0 overflow-y-auto bg-[var(--bg-canvas)]">
          <div
            className={`max-w-[820px] mx-auto ${
              compact ? 'px-4 py-5 space-y-5' : 'px-12 py-10 space-y-7'
            }`}
          >
            {/* Title + subtle Sub-issue of breadcrumb */}
            <div className="space-y-3">
              {(issue.syncOutcome === 'uncertain' || issue.syncOutcome === 'failed') && (
                <div className="px-3 py-2 rounded-[8px] bg-amber-500/12 border border-amber-500/25 text-[length:var(--fs-meta)] text-amber-600 dark:text-amber-400">
                  {t(issue.syncOutcome === 'failed' ? 'error.writeStopped' : 'error.writeUnconfirmed')}
                </div>
              )}
              {editingTitle ? (
                <input
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={handleSaveTitle}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveTitle()
                    if (e.key === 'Escape') {
                      setTitleDraft(issue.title)
                      setEditingTitle(false)
                    }
                  }}
                  className={`w-full px-2.5 py-1.5 -mx-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-strong)] font-semibold tracking-[-0.02em] leading-[1.3] text-[var(--text-primary)] focus:outline-none ${
                    compact ? 'text-[19px]' : 'text-[calc(var(--fs-title)+9px)]'
                  }`}
                />
              ) : (
                <h1
                  onClick={() => setEditingTitle(true)}
                  className={`font-semibold tracking-[-0.02em] leading-[1.3] text-[var(--text-primary)] cursor-text hover:bg-[var(--bg-hover)] rounded-[7px] px-2 -mx-2 py-1 transition-colors ${
                    compact ? 'text-[19px]' : 'text-[calc(var(--fs-title)+9px)]'
                  }`}
                  title={t('drawer.editTitleTooltip')}
                >
                  {issue.title}
                </h1>
              )}

              {parentIssue && (
                <div className="flex flex-wrap items-center gap-2 text-[length:var(--fs-ui)] text-[var(--text-muted)] min-w-0">
                  <button
                    onClick={() => selectIssue(parentIssue.projectItemId)}
                    className="inline-flex items-center gap-2 hover:text-[var(--text-primary)] transition-colors min-w-0 max-w-full"
                  >
                    <span className="shrink-0">{t('drawer.subIssueOf')}</span>
                    <StatusIcon statusName={parentIssue.statusName} size={13} />
                    <span className="tabular-nums font-medium text-[var(--text-id)] shrink-0">
                      #{parentIssue.number}
                    </span>
                    <span
                      className={`truncate text-[var(--text-secondary)] ${
                        compact ? 'max-w-full' : 'max-w-[360px]'
                      }`}
                    >
                      {parentIssue.title}
                    </span>
                  </button>
                  {parentSubStats && parentSubStats.total > 0 && (
                    <ProgressRingPill
                      completed={parentSubStats.done}
                      total={parentSubStats.total}
                      onClick={
                        parentSiblings.length > 0
                          ? (e) => {
                              e.stopPropagation()
                              clearStatusHover()
                              setStatusTarget(null)
                              setPriorityTarget(null)
                              setAssigneeTarget(null)
                              setSubIssuePopoverAnchor(e.currentTarget.getBoundingClientRect())
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
              )}

              {/* Compact-mode quick Status / Priority / Assignee / Labels bar */}
              {compact && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={(e) => {
                      clearStatusHover()
                      setPriorityTarget(null)
                      setAssigneeTarget(null)
                      setStatusTarget({ issue, anchorRect: e.currentTarget.getBoundingClientRect() })
                    }}
                    className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] transition-colors"
                  >
                    <StatusIcon statusName={issue.statusName} size={13} />
                    <span>{issue.statusName || 'Todo'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      clearStatusHover()
                      setStatusTarget(null)
                      setAssigneeTarget(null)
                      setPriorityTarget({
                        issue,
                        anchorRect: e.currentTarget.getBoundingClientRect()
                      })
                    }}
                    className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] transition-colors"
                  >
                    <PriorityBadge
                      priorityName={issue.priorityName}
                      showLabel={false}
                      subtleWhenEmpty={false}
                    />
                    <span>{issue.priorityName || t('common.noPriority')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      clearStatusHover()
                      setStatusTarget(null)
                      setPriorityTarget(null)
                      setAssigneeTarget({
                        issue,
                        anchorRect: e.currentTarget.getBoundingClientRect()
                      })
                    }}
                    className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] max-w-[160px] transition-colors"
                    title={t('drawer.assignTooltip')}
                  >
                    {assignees.length > 0 ? (
                      <>
                        {assignees[0].avatarUrl ? (
                          <img
                            src={assignees[0].avatarUrl}
                            alt={assignees[0].login}
                            className="w-3.5 h-3.5 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <span className="w-3.5 h-3.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9px] font-semibold flex items-center justify-center uppercase shrink-0">
                            {assignees[0].login.slice(0, 1)}
                          </span>
                        )}
                        <span className="truncate">
                          {assignees.map((a) => a.login).join(', ')}
                        </span>
                      </>
                    ) : (
                      <>
                        <UnassignedAvatar size={14} />
                        <span className="text-[var(--text-muted)]">{t('drawer.assignLabel')}</span>
                      </>
                    )}
                  </button>

                  {labels.map((l) => (
                    <span
                      key={l.name}
                      className="inline-flex items-center gap-1.5 h-[26px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]"
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full shrink-0"
                        style={{
                          backgroundColor: l.color
                            ? `#${l.color.replace(/^#/, '')}`
                            : 'var(--border-strong)'
                        }}
                      />
                      <span>{l.name}</span>
                    </span>
                  ))}
                </div>
              )}
              {/* Compact-mode blocked-by warning strip */}
              {compact && openBlockers.length > 0 && (
                <div className="mt-2 p-2 rounded-[8px] bg-amber-500/10 border border-amber-500/25 flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] font-medium text-amber-600 dark:text-amber-400">
                    <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('drawer.blockedByLabel')}</span>
                  </span>
                  {openBlockers.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => handleOpenBlocker(b)}
                      className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-elevated)] border border-amber-500/30 text-[11px] font-medium text-[var(--text-primary)] hover:underline"
                    >
                      <span className="tabular-nums text-[var(--text-id)]">#{b.number}</span>
                      <span className="truncate max-w-[160px]">{b.title}</span>
                    </button>
                  ))}
                </div>
              )}
              {/* Compact-mode isolated worktree card */}
              {compact && issueWorktree && (
                <div className="mt-2 p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] min-w-0">
                      <GitBranch className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                      <span className="font-mono truncate">{issueWorktree.branchName}</span>
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {isWorktreeLocked && (
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400"
                          title={worktreeLockReason ?? undefined}
                        >
                          <Lock className="w-2.5 h-2.5" />
                          <span>{t(issueWorktreeStatus?.nativeLocked ? 'drawer.worktreeLocked' : 'drawer.worktreeLockPending')}</span>
                        </span>
                      )}
                      {issueWorktreeStatus && (issueWorktreeStatus.aheadCount ?? 0) > 0 && (
                        <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-sky-500/12 text-sky-600 dark:text-sky-400 tabular-nums">
                          ↑{issueWorktreeStatus.aheadCount}
                        </span>
                      )}
                      {issueWorktreeStatus && issueWorktreeStatus.behindCount > 0 && (
                        <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400 tabular-nums">
                          ↓{issueWorktreeStatus.behindCount}
                        </span>
                      )}
                      <span
                        className={`px-1.5 py-[1px] rounded-full text-[10px] font-medium ${
                          issueWorktreeStatus && !issueWorktreeStatus.exists
                            ? 'bg-red-500/12 text-red-500'
                            : issueWorktreeStatus && issueWorktreeStatus.dirtyCount > 0
                              ? 'bg-amber-500/12 text-[#E5A00D]'
                              : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {issueWorktreeStatus && !issueWorktreeStatus.exists
                          ? t('drawer.worktreeMissing')
                          : issueWorktreeStatus && issueWorktreeStatus.dirtyCount > 0
                            ? t('drawer.worktreeDirty', { count: issueWorktreeStatus.dirtyCount })
                            : t('drawer.worktreeClean')}
                      </span>
                    </div>
                  </div>
                  {shouldHighlightCleanup && (
                    <div className="text-[length:var(--fs-xs)] text-emerald-600 dark:text-emerald-400">
                      {t('drawer.worktreeMergeReady')}
                    </div>
                  )}
                  {wtForcePrompt && (
                    <div className="text-[length:var(--fs-xs)] leading-snug text-amber-600 dark:text-amber-400">
                      {formatForceReasons(wtForcePrompt)}
                    </div>
                  )}
                  {wtError && (
                    <div className="text-[length:var(--fs-xs)] leading-snug text-red-500 break-words">
                      {wtError}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void openWorktreePath(issueWorktree.worktreePath, 'terminal')}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
                    >
                      <Terminal className="w-3 h-3" />
                      <span>{t('drawer.openWorktreeTerminal')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void openWorktreePath(issueWorktree.worktreePath, 'finder')}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{t('drawer.openWorktreeFinder')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={wtLockBusy}
                      onClick={() => void handleToggleWorktreeLock()}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50"
                    >
                      {isManuallyLocked ? (
                        <Unlock className="w-3 h-3" />
                      ) : (
                        <Lock className="w-3 h-3" />
                      )}
                      <span>
                        {isManuallyLocked ? t('drawer.unfreezeWorktree') : t('drawer.freezeWorktree')}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={wtBusy}
                      onClick={() => void handleCleanupWorktree(wtForcePrompt !== null)}
                      className={`inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] border text-[length:var(--fs-xs)] font-medium disabled:opacity-50 ${
                        wtForcePrompt !== null
                          ? 'bg-red-500/12 border-red-500/30 text-red-500'
                          : shouldHighlightCleanup
                            ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                            : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>
                        {wtForcePrompt !== null
                          ? t('drawer.forceCleanupWorktree')
                          : t('drawer.cleanupWorktree')}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Linear-style Prominent Top Sub-issues Section (when sub-issues exist) */}
            {(subIssues.length > 0 || totalSubs > 0) && (() => {
              const visibleSubIssues = hideCompletedSubs
                ? subIssues.filter(
                    (s) => s.state !== 'CLOSED' && !isCompletedStatus(s.statusName)
                  )
                : subIssues

              return (
                <section className="space-y-1.5">
                  <div className="flex items-center justify-between pb-2 border-b border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={() => setSubsCollapsed((c) => !c)}
                      className="inline-flex items-center gap-2 text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] hover:opacity-85 transition-opacity"
                    >
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-[var(--text-secondary)] transition-transform duration-150 ${
                          subsCollapsed ? '-rotate-90' : ''
                        }`}
                      />
                      <span>{t('drawer.subIssues')}</span>
                      <MiniProgressRing pct={doneSubs / Math.max(1, totalSubs)} size={14} />
                      <span className="text-[length:var(--fs-meta)] font-normal text-[var(--text-muted)] tabular-nums">
                        {doneSubs}/{totalSubs}
                      </span>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setHideCompletedSubs((v) => !v)}
                        className={`w-[28px] h-[28px] rounded-[6px] flex items-center justify-center transition-colors ${
                          hideCompletedSubs
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                        }`}
                        title={
                          hideCompletedSubs
                            ? t('drawer.showAllSubs')
                            : t('drawer.hideCompletedSubs')
                        }
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSubsCollapsed(false)
                          setAddingSub((v) => !v)
                        }}
                        className="w-[28px] h-[28px] rounded-[6px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                        title={t('drawer.addSubIssue')}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {!subsCollapsed && (
                    <div className="pt-1 space-y-0.5">
                      {visibleSubIssues.map((sub) => {
                        const subAssignees = parseJsonArray<IssueAssignee>(sub.assigneesJson)
                        const subAssignee = subAssignees[0] ?? null
                        return (
                          <div
                            key={sub.projectItemId}
                            onClick={() => selectIssue(sub.projectItemId)}
                            className="group/sub h-[38px] px-3 -mx-3 rounded-[7px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 cursor-pointer transition-colors"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-1">
                              <button
                                type="button"
                                onMouseEnter={(e) => {
                                  if (!statusTarget) scheduleStatusHover(sub, e.currentTarget)
                                }}
                                onMouseLeave={clearStatusHover}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  clearStatusHover()
                                  setPriorityTarget(null)
                                  setAssigneeTarget(null)
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setStatusTarget((prev) =>
                                    prev?.issue.projectItemId === sub.projectItemId
                                      ? null
                                      : { issue: sub, anchorRect: rect }
                                  )
                                }}
                                className="p-0.5 -m-0.5 rounded hover:bg-[var(--bg-hover)] shrink-0"
                              >
                                <StatusIcon statusName={sub.statusName} size={14} />
                              </button>

                              <span className="text-[length:var(--fs-meta)] text-[var(--text-id)] tabular-nums shrink-0">
                                #{sub.number}
                              </span>

                              <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                                {sub.title}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  clearStatusHover()
                                  setStatusTarget(null)
                                  setAssigneeTarget(null)
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setPriorityTarget((prev) =>
                                    prev?.issue.projectItemId === sub.projectItemId
                                      ? null
                                      : { issue: sub, anchorRect: rect }
                                  )
                                }}
                                className="w-[22px] h-[22px] rounded flex items-center justify-center hover:bg-[var(--bg-hover)] opacity-75 group-hover/sub:opacity-100 transition-opacity"
                                title={t('icon.priority', {
                                  label: sub.priorityName || t('common.noPriority')
                                })}
                              >
                                <PriorityBadge
                                  priorityName={sub.priorityName}
                                  showLabel={false}
                                  subtleWhenEmpty={true}
                                />
                              </button>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  clearStatusHover()
                                  setStatusTarget(null)
                                  setPriorityTarget(null)
                                  const rect = e.currentTarget.getBoundingClientRect()
                                  setAssigneeTarget((prev) =>
                                    prev?.issue.projectItemId === sub.projectItemId
                                      ? null
                                      : { issue: sub, anchorRect: rect }
                                  )
                                }}
                                className="w-[22px] h-[22px] rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] transition-colors"
                                title={
                                  subAssignee
                                    ? t('board.assigneeTooltip', { login: subAssignee.login })
                                    : t('board.unassignedTooltip')
                                }
                              >
                                {subAssignee ? (
                                  subAssignee.avatarUrl ? (
                                    <img
                                      src={subAssignee.avatarUrl}
                                      alt={subAssignee.login}
                                      className="w-4 h-4 rounded-full object-cover"
                                    />
                                  ) : (
                                    <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9.5px] font-semibold flex items-center justify-center uppercase">
                                      {subAssignee.login.slice(0, 1)}
                                    </span>
                                  )
                                ) : (
                                  <UnassignedAvatar size={15} />
                                )}
                              </button>
                            </div>
                          </div>
                        )
                      })}

                      {visibleSubIssues.length === 0 && (
                        <div className="px-2 py-2 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                          {t('drawer.allSubsDoneHint')}
                        </div>
                      )}

                      {addingSub && (
                        <form onSubmit={handleCreateSubIssue} className="flex items-center gap-2 pt-2">
                          <input
                            autoFocus
                            value={newSubTitle}
                            onChange={(e) => setNewSubTitle(e.target.value)}
                            placeholder={t('drawer.subIssuePlaceholder')}
                            className="flex-1 h-[32px] px-3 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[length:var(--fs-ui)] text-[var(--text-primary)] outline-none"
                          />
                          <button
                            type="submit"
                            className="h-[32px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                          >
                            {t('common.create')}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setAddingSub(false)
                              setNewSubTitle('')
                            }}
                            className="h-[32px] px-2.5 rounded-[7px] text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                          >
                            {t('common.cancel')}
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </section>
              )
            })()}

            {/* Borderless Markdown Description directly on canvas */}
            <section className="group/desc relative min-w-0 max-w-full">
              {!editingBody && (
                <button
                  onClick={() => setEditingBody(true)}
                  className="float-right text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] opacity-0 group-hover/desc:opacity-100 px-2 py-0.5 rounded hover:bg-[var(--bg-hover)] transition-opacity"
                >
                  {t('common.edit')}
                </button>
              )}

              {editingBody ? (
                <div className="space-y-2.5">
                  <textarea
                    autoFocus
                    rows={10}
                    value={bodyDraft}
                    onChange={(e) => setBodyDraft(e.target.value)}
                    placeholder={t('drawer.descPlaceholder')}
                    className="w-full p-3.5 rounded-[10px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[calc(var(--fs-base)+1px)] leading-relaxed text-[var(--text-primary)] focus:outline-none resize-y"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => {
                        setBodyDraft(issue.body)
                        setEditingBody(false)
                      }}
                      className="h-[28px] px-3 rounded-[6px] text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      onClick={handleSaveBody}
                      className="h-[28px] px-3.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-ui)] font-medium"
                    >
                      {t('common.save')}
                    </button>
                  </div>
                </div>
              ) : (
                <div
                  onDoubleClick={() => setEditingBody(true)}
                  className="text-[calc(var(--fs-base)+1px)] leading-[1.72] text-[var(--text-primary)] cursor-text min-w-0 max-w-full"
                >
                  {stripMarkdownHtmlComments(issue.body).trim() ? (
                    <MarkdownContent content={issue.body} />
                  ) : (
                    <button
                      onClick={() => setEditingBody(true)}
                      className="text-[calc(var(--fs-base)+1px)] text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                    >
                      {t('drawer.noDesc')}
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* Coding Agent Sessions */}
            {agentSessions.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {agentSessions.map((session, idx) => (
                  <AgentSessionPill
                    key={`${session.provider}-${session.url ?? session.sessionId ?? idx}`}
                    session={session}
                    variant="drawer"
                    onOpen={(url) => void window.rail.openExternal(url)}
                  />
                ))}
              </div>
            )}

            {/* Subtle + Add sub-issues button when issue has no sub-issues yet */}
            {subIssues.length === 0 && totalSubs === 0 && (
              <section className="space-y-2">
                {addingSub ? (
                  <form onSubmit={handleCreateSubIssue} className="flex items-center gap-2 pt-1">
                    <input
                      autoFocus
                      value={newSubTitle}
                      onChange={(e) => setNewSubTitle(e.target.value)}
                      placeholder={t('drawer.subIssuePlaceholder')}
                      className="flex-1 h-[32px] px-3 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[length:var(--fs-ui)] text-[var(--text-primary)] outline-none"
                    />
                    <button
                      type="submit"
                      className="h-[32px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                    >
                      {t('common.create')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingSub(false)
                        setNewSubTitle('')
                      }}
                      className="h-[32px] px-2.5 rounded-[7px] text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
                    >
                      {t('common.cancel')}
                    </button>
                  </form>
                ) : (
                  <button
                    onClick={() => setAddingSub(true)}
                    className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] px-2 py-1 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t('drawer.addSubIssues')}</span>
                  </button>
                )}
              </section>
            )}

            {/* Linked Pull Requests & One-click Merge section */}
            {linkedPrs.length > 0 && (
              <section className="pt-6 border-t border-[var(--border-subtle)] space-y-3 min-w-0 max-w-full">
                <div className="flex items-center gap-2">
                  <h2 className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                    {t('drawer.pullRequests')}
                  </h2>
                  <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
                    {linkedPrs.length}
                  </span>
                </div>

                <div className="space-y-2.5 min-w-0 max-w-full">
                  {linkedPrs.map((pr) => {
                    const selectedMethod = mergeMethodByPr[pr.id] ?? 'MERGE'
                    const busy = prBusyId === pr.id
                    const errMsg = prErrorById[pr.id]
                    const menuOpen = openMergeMenuPrId === pr.id
                    const methodLabel =
                      selectedMethod === 'SQUASH'
                        ? 'Squash'
                        : selectedMethod === 'REBASE'
                          ? 'Rebase'
                          : 'Merge'
                    const hasConflict = pr.mergeable === 'CONFLICTING'

                    return (
                      <div
                        key={pr.id}
                        className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] px-4 py-3 space-y-2 min-w-0 max-w-full"
                      >
                        <div
                          className={
                            compact
                              ? 'flex flex-col items-stretch gap-2'
                              : 'flex items-center justify-between gap-3'
                          }
                        >
                          <button
                            type="button"
                            onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                            className="flex items-start gap-2 min-w-0 text-left group/pr"
                            title={t('drawer.openPrTooltip')}
                          >
                            {pr.state === 'MERGED' ? (
                              <GitMerge className="w-3.5 h-3.5 text-[#8957E5] shrink-0 mt-0.5" />
                            ) : pr.state === 'CLOSED' ? (
                              <GitPullRequestClosed className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
                            ) : pr.isDraft ? (
                              <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 mt-0.5" />
                            ) : (
                              <GitPullRequest className="w-3.5 h-3.5 text-[#3FB950] shrink-0 mt-0.5" />
                            )}
                            <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-id)] tabular-nums shrink-0 mt-[1px]">
                              #{pr.number}
                            </span>
                            <span
                              className={`text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] group-hover/pr:underline ${
                                compact ? 'line-clamp-2' : 'truncate'
                              }`}
                            >
                              {pr.title}
                            </span>
                          </button>

                          <div
                            className={`shrink-0 relative flex items-center gap-1.5 ${
                              compact ? 'justify-end' : ''
                            }`}
                          >
                            {pr.state === 'MERGED' ? (
                              <span className="inline-flex items-center gap-1 h-[24px] px-2 rounded-full bg-[#8957E5]/14 text-[#8957E5] text-[length:var(--fs-xs)] font-medium">
                                <GitMerge className="w-3 h-3" />
                                <span>{t('drawer.merged')}</span>
                              </span>
                            ) : pr.state === 'CLOSED' ? (
                              <span className="inline-flex items-center h-[24px] px-2 rounded-full bg-[var(--bg-surface)] text-[var(--text-muted)] text-[length:var(--fs-xs)] font-medium">
                                {t('drawer.closed')}
                              </span>
                            ) : pr.isDraft ? (
                              <>
                                <span className="inline-flex items-center h-[24px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[length:var(--fs-xs)] font-medium">
                                  {t('drawer.draft')}
                                </span>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleMarkPrReady(pr.id)}
                                  className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-semibold disabled:opacity-50 transition-colors"
                                >
                                  {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                                  <span>{t('drawer.readyForReview')}</span>
                                </button>
                              </>
                            ) : (
                              <div
                                className="relative inline-flex items-center"
                                onMouseDown={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  disabled={busy || hasConflict || !isPullRequestHeadOid(pr.headRefOid)}
                                  onClick={() => void handleMergePr(pr, selectedMethod)}
                                  className="inline-flex items-center gap-1.5 h-[26px] pl-2.5 pr-2 rounded-l-[6px] bg-[#2EA043] hover:bg-[#3FB950] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] text-white text-[length:var(--fs-meta)] font-semibold disabled:opacity-45 transition-colors"
                                  title={
                                    hasConflict
                                      ? t('drawer.conflictDisabled')
                                      : t('drawer.mergeWithMethod', {
                                          method: methodLabel,
                                          number: pr.number
                                        })
                                  }
                                >
                                  {busy ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <GitMerge className="w-3 h-3" />
                                  )}
                                  <span>{methodLabel}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy || !isPullRequestHeadOid(pr.headRefOid)}
                                  onClick={() =>
                                    setOpenMergeMenuPrId((cur) => (cur === pr.id ? null : pr.id))
                                  }
                                  className="inline-flex items-center justify-center w-[22px] h-[26px] rounded-r-[6px] bg-[#2EA043] hover:bg-[#3FB950] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] border-l border-white/25 text-white disabled:opacity-45 transition-colors"
                                  title={t('drawer.switchMergeMethod')}
                                >
                                  <ChevronDown className="w-3 h-3" />
                                </button>

                                {menuOpen && (
                                  <div className="absolute right-0 top-[30px] w-[236px] rounded-[9px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-1 z-30">
                                    {(
                                      [
                                        {
                                          method: 'MERGE' as PullRequestMergeMethod,
                                          title: t('drawer.mergeMethodMerge'),
                                          desc: t('drawer.mergeMethodMergeDesc')
                                        },
                                        {
                                          method: 'SQUASH' as PullRequestMergeMethod,
                                          title: t('drawer.mergeMethodSquash'),
                                          desc: t('drawer.mergeMethodSquashDesc')
                                        },
                                        {
                                          method: 'REBASE' as PullRequestMergeMethod,
                                          title: t('drawer.mergeMethodRebase'),
                                          desc: t('drawer.mergeMethodRebaseDesc')
                                        }
                                      ] as const
                                    ).map((opt) => (
                                      <button
                                        key={opt.method}
                                        type="button"
                                        onClick={() => {
                                          setMergeMethodByPr((prev) => ({
                                            ...prev,
                                            [pr.id]: opt.method
                                          }))
                                          setOpenMergeMenuPrId(null)
                                        }}
                                        className="w-full px-2.5 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] text-left flex items-start justify-between gap-2 transition-colors"
                                      >
                                        <div className="min-w-0">
                                          <div className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
                                            {opt.title}
                                          </div>
                                          <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                                            {opt.desc}
                                          </div>
                                        </div>
                                        {selectedMethod === opt.method && (
                                          <Check className="w-3.5 h-3.5 text-[var(--accent)] shrink-0 mt-0.5" />
                                        )}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                          {pr.headRefName && pr.baseRefName && (
                            <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-secondary)] truncate max-w-full sm:max-w-[320px]">
                              {pr.headRefName} → {pr.baseRefName}
                            </span>
                          )}
                          <span className="tabular-nums">
                            <span className="text-[#3FB950]">+{pr.additions}</span>{' '}
                            <span className="text-rose-400">-{pr.deletions}</span> · {pr.changedFiles}{' '}
                            files
                          </span>

                          {pr.checksState === 'SUCCESS' && (
                            <span className="inline-flex items-center gap-1 text-[#3FB950]">
                              <CheckCircle2 className="w-3 h-3" />
                              <span>{t('drawer.checksPassed')}</span>
                            </span>
                          )}
                          {(pr.checksState === 'PENDING' || pr.checksState === 'EXPECTED') && (
                            <span className="inline-flex items-center gap-1 text-[#E5A00D]">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              <span>{t('drawer.checksPending')}</span>
                            </span>
                          )}
                          {(pr.checksState === 'FAILURE' || pr.checksState === 'ERROR') && (
                            <span className="inline-flex items-center gap-1 text-rose-400">
                              <AlertTriangle className="w-3 h-3" />
                              <span>{t('drawer.checksFailed')}</span>
                            </span>
                          )}

                          {hasConflict && (
                            <span className="inline-flex items-center gap-1 text-rose-400">
                              <AlertTriangle className="w-3 h-3" />
                              <span>{t('drawer.mergeConflicts')}</span>
                            </span>
                          )}
                        </div>

                        {errMsg && (
                          <div className="text-[length:var(--fs-xs)] text-rose-400 pt-1 break-words">
                            {errMsg}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Activity Timeline & Comment Cards section */}
            <section className="pt-6 border-t border-[var(--border-subtle)] space-y-4 min-w-0 max-w-full">
              <div className="flex items-center justify-between">
                <h2 className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                  {t('drawer.activitySection')}
                </h2>
                {isLoadingComments && (
                  <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                    {t('drawer.loadingActivity')}
                  </span>
                )}
              </div>

              <div className="space-y-3 min-w-0 max-w-full">
                {activityFeed.map((item) => {
                  if (item.type === 'event') {
                    const ev = item.event
                    const localMatch =
                      ev.targetNumber !== undefined
                        ? allProjectIssues.find((i) => i.number === ev.targetNumber)
                        : undefined

                    const renderEventIcon = () => {
                      if (ev.kind === 'created') {
                        return ev.actorAvatarUrl ? (
                          <img
                            src={ev.actorAvatarUrl}
                            alt={ev.actorLogin}
                            className="w-4 h-4 rounded-full object-cover shrink-0"
                          />
                        ) : (
                          <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9px] font-semibold flex items-center justify-center uppercase shrink-0">
                            {ev.actorLogin.slice(0, 1)}
                          </span>
                        )
                      }
                      if (ev.kind === 'referenced_commit') {
                        return (
                          <GitCommitHorizontal className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        )
                      }
                      if (ev.kind === 'cross_referenced') {
                        return <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      }
                      if (ev.kind === 'labeled' || ev.kind === 'unlabeled') {
                        return <Tag className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      }
                      if (ev.kind === 'assigned' || ev.kind === 'unassigned') {
                        return (
                          <UserPlus className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        )
                      }
                      if (ev.kind === 'closed') {
                        return (
                          <CheckCircle2 className="w-3.5 h-3.5 text-[var(--status-done)] shrink-0" />
                        )
                      }
                      if (ev.kind === 'reopened') {
                        return (
                          <RotateCcw className="w-3.5 h-3.5 text-[var(--status-progress)] shrink-0" />
                        )
                      }
                      return <Pencil className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    }

                    return (
                      <div
                        key={ev.id}
                        className="flex items-start gap-2.5 py-1 px-1 text-[length:var(--fs-meta)] leading-[1.5] text-[var(--text-muted)] min-w-0"
                      >
                        <span className="w-4 h-[19px] flex items-center justify-center shrink-0">
                          {renderEventIcon()}
                        </span>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 min-w-0">
                          <span className="font-medium text-[var(--text-secondary)]">
                            {ev.actorLogin}
                          </span>
                          <span>{ev.summary}</span>

                          {ev.targetLabel && (
                            ev.targetColor ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: `#${ev.targetColor.replace(/^#/, '')}` }}
                                />
                                <span>{ev.targetLabel}</span>
                              </span>
                            ) : localMatch ? (
                              <button
                                type="button"
                                onClick={() => selectIssue(localMatch.projectItemId)}
                                className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline-offset-2 hover:underline text-left max-w-[380px] truncate"
                              >
                                {ev.targetLabel}
                              </button>
                            ) : ev.targetUrl ? (
                              <button
                                type="button"
                                onClick={() => void window.rail.openExternal(ev.targetUrl!)}
                                className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] underline-offset-2 hover:underline text-left max-w-[380px] truncate"
                              >
                                {ev.targetLabel}
                              </button>
                            ) : (
                              <span className="text-[var(--text-secondary)] truncate max-w-[360px]">
                                {ev.targetLabel}
                              </span>
                            )
                          )}

                          {ev.createdAt && (
                            <>
                              <span className="opacity-50">·</span>
                              <span className="tabular-nums">
                                {formatRelativeTime(ev.createdAt, resolvedLanguage)}
                              </span>
                            </>
                          )}

                          {ev.agentSessions && ev.agentSessions.length > 0 && (
                            <AgentSessionBadges
                              sessions={ev.agentSessions}
                              variant="activity"
                              maxVisible={2}
                              onOpen={(url) => void window.rail.openExternal(url)}
                            />
                          )}
                        </div>
                      </div>
                    )
                  }

                  const c = item.comment
                  const commentSessions =
                    c.agentSessions && c.agentSessions.length > 0
                      ? c.agentSessions
                      : extractCommentAgentSessions(c)
                  const hasVisibleCommentBody =
                    stripMarkdownHtmlComments(c.body).trim().length > 0
                  return (
                    <div
                      key={c.id}
                      className="group/cmt rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] overflow-hidden min-w-0 max-w-full"
                    >
                      <div
                        className={`px-4 pt-3.5 ${
                          hasVisibleCommentBody ? 'pb-2' : 'pb-3.5'
                        } flex items-center justify-between gap-2`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                          {c.authorAvatarUrl ? (
                            <img
                              src={c.authorAvatarUrl}
                              alt={c.authorLogin}
                              className="w-[18px] h-[18px] rounded-full object-cover shrink-0"
                            />
                          ) : (
                            <span className="w-[18px] h-[18px] rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9.5px] font-semibold flex items-center justify-center uppercase shrink-0">
                              {c.authorLogin.slice(0, 1)}
                            </span>
                          )}
                          <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate">
                            {c.authorLogin}
                          </span>
                          <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                            {formatRelativeTime(c.createdAt, resolvedLanguage)}
                          </span>
                          {commentSessions.length > 0 && (
                            <AgentSessionBadges
                              sessions={commentSessions}
                              variant="activity"
                              maxVisible={2}
                              onOpen={(url) => void window.rail.openExternal(url)}
                            />
                          )}
                        </div>

                        {c.url && (
                          <button
                            type="button"
                            onClick={() => void window.rail.openExternal(c.url)}
                            className="p-1 rounded text-[var(--text-muted)] opacity-0 group-hover/cmt:opacity-100 hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-opacity shrink-0"
                            title={t('drawer.viewCommentOnGithub')}
                          >
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      {hasVisibleCommentBody && (
                        <div className="px-4 pb-4 text-[calc(var(--fs-base)+1px)] leading-[1.68] text-[var(--text-primary)] min-w-0 overflow-hidden">
                          <MarkdownContent content={c.body} />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>

              {/* Leave a comment floating card */}
              <form
                onSubmit={handlePostComment}
                className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-2.5"
              >
                <textarea
                  rows={2}
                  value={commentDraft}
                  onChange={(e) => setCommentDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault()
                      handlePostComment(e)
                    }
                  }}
                  placeholder={t('drawer.commentPlaceholder')}
                  className="w-full bg-transparent text-[calc(var(--fs-base)+1px)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none resize-none leading-relaxed"
                />
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                    {t('drawer.sendHint')}
                  </span>
                  <button
                    type="submit"
                    disabled={!commentDraft.trim()}
                    className="w-[26px] h-[26px] rounded-full bg-[var(--bg-active-nav)] hover:bg-[var(--btn-primary-bg)] hover:text-[var(--btn-primary-text)] disabled:opacity-35 flex items-center justify-center text-[var(--text-primary)] transition-colors"
                    title={t('drawer.sendComment')}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                </div>
              </form>
            </section>
          </div>
        </div>

        {/* Right seamless Properties rail (Linear Image 1 style) */}
        {!compact && (
          <aside className="w-[300px] shrink-0 bg-[var(--bg-canvas)] overflow-y-auto px-7 py-9 space-y-7 select-none">
            {/* Properties */}
            <section className="space-y-3">
              <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                {t('drawer.propertiesTitle')}
              </div>

              <div className="space-y-2 text-[length:var(--fs-ui)]">
                <button
                  ref={statusBtnRef}
                  type="button"
                  onMouseEnter={(e) => {
                    if (!statusTarget) scheduleStatusHover(issue, e.currentTarget)
                  }}
                  onMouseLeave={clearStatusHover}
                  onClick={(e) => {
                    clearStatusHover()
                    setPriorityTarget(null)
                    setAssigneeTarget(null)
                    const rect = e.currentTarget.getBoundingClientRect()
                    setStatusTarget((prev) =>
                      prev?.issue.projectItemId === issue.projectItemId
                        ? null
                        : { issue, anchorRect: rect }
                    )
                  }}
                  className="w-full h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-left transition-colors"
                >
                  <StatusIcon statusName={issue.statusName} size={14} />
                  <span className="font-medium text-[var(--text-primary)] truncate">
                    {issue.statusName || 'Todo'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    clearStatusHover()
                    setStatusTarget(null)
                    setAssigneeTarget(null)
                    const rect = e.currentTarget.getBoundingClientRect()
                    setPriorityTarget((prev) =>
                      prev?.issue.projectItemId === issue.projectItemId
                        ? null
                        : { issue, anchorRect: rect }
                    )
                  }}
                  className="w-full h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-left transition-colors"
                >
                  <PriorityBadge
                    priorityName={issue.priorityName}
                    showLabel={false}
                    subtleWhenEmpty={false}
                  />
                  <span className="font-medium text-[var(--text-primary)] truncate">
                    {issue.priorityName || t('common.noPriority')}
                  </span>
                </button>

                <button
                  ref={assigneeBtnRef}
                  type="button"
                  onClick={(e) => {
                    clearStatusHover()
                    setStatusTarget(null)
                    setPriorityTarget(null)
                    const rect = e.currentTarget.getBoundingClientRect()
                    setAssigneeTarget((prev) =>
                      prev?.issue.projectItemId === issue.projectItemId
                        ? null
                        : { issue, anchorRect: rect }
                    )
                  }}
                  className="w-full h-[30px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-left transition-colors"
                  title={t('drawer.assignTooltip')}
                >
                  {assignees.length > 0 ? (
                    <>
                      {assignees[0].avatarUrl ? (
                        <img
                          src={assignees[0].avatarUrl}
                          alt={assignees[0].login}
                          className="w-4 h-4 rounded-full object-cover shrink-0"
                        />
                      ) : (
                        <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9.5px] font-semibold flex items-center justify-center uppercase shrink-0">
                          {assignees[0].login.slice(0, 1)}
                        </span>
                      )}
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        {assignees.map((a) => a.login).join(', ')}
                      </span>
                    </>
                  ) : (
                    <>
                      <UnassignedAvatar size={15} />
                      <span className="font-medium text-[var(--text-muted)]">
                        {t('drawer.assignLabel')}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </section>

            {/* Labels */}
            <section className="space-y-2.5">
              <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                {t('properties.labels')}
              </div>
              {labels.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {labels.map((l) => (
                    <span
                      key={l.name}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]"
                    >
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{
                          backgroundColor: l.color
                            ? `#${l.color.replace(/^#/, '')}`
                            : 'var(--border-strong)'
                        }}
                      />
                      <span>{l.name}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                  {t('drawer.emptyLabels')}
                </div>
              )}
            </section>

            {/* Project */}
            <section className="space-y-2.5">
              <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                {t('drawer.project')}
              </div>
              <button
                onClick={() => selectIssue(null)}
                className="inline-flex items-center gap-1.5 hover:opacity-85 transition-opacity"
                title={t('drawer.backToProject')}
              >
                <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
                <span className="inline-flex items-center px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate max-w-[200px]">
                  {project.title}
                </span>
              </button>
            </section>

            {/* Repository */}
            <section className="space-y-2">
              <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                {t('drawer.repository')}
              </div>
              <div className="flex items-center justify-between gap-2 text-[length:var(--fs-meta)] text-[var(--text-secondary)]">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span className="truncate">{issue.repoNameWithOwner}</span>
                </span>
                {issue.url && (
                  <button
                    onClick={() => void window.rail.openExternal(issue.url)}
                    className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                    title={t('drawer.openIssueInGithub')}
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
            </section>

            {/* Blocked by */}
            {blockedByRefs.length > 0 && (
              <section className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                    {t('drawer.blockedByLabel')}
                  </span>
                  {openBlockers.length > 0 && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400">
                      <ShieldAlert className="w-2.5 h-2.5" />
                      <span>{openBlockers.length}</span>
                    </span>
                  )}
                </div>
                <div className="space-y-1">
                  {blockedByRefs.map((ref) => {
                    const isOpenBlocker = openBlockerIds.has(ref.id)
                    return (
                      <button
                        key={ref.id}
                        type="button"
                        onClick={() => handleOpenBlocker(ref)}
                        className="w-full h-[28px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                        title={ref.title}
                      >
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isOpenBlocker ? 'bg-[#E5A00D]' : 'bg-[#22C55E]'
                            }`}
                          />
                          <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-id)] tabular-nums shrink-0">
                            #{ref.number}
                          </span>
                          <span className="text-[length:var(--fs-meta)] text-[var(--text-secondary)] truncate">
                            {ref.title}
                          </span>
                        </span>
                        <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                          {isOpenBlocker ? t('drawer.blockerOpen') : t('drawer.blockerDone')}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {/* Isolated Worktree */}
            {issueWorktree && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                    {t('drawer.worktreeTitle')}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {isWorktreeLocked && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        title={worktreeLockReason ?? undefined}
                      >
                        <Lock className="w-2.5 h-2.5" />
                        <span>{t(issueWorktreeStatus?.nativeLocked ? 'drawer.worktreeLocked' : 'drawer.worktreeLockPending')}</span>
                      </span>
                    )}
                    <span
                      className={`px-1.5 py-[1px] rounded-full text-[10px] font-medium ${
                        issueWorktreeStatus && !issueWorktreeStatus.exists
                          ? 'bg-red-500/12 text-red-500'
                          : issueWorktreeStatus && issueWorktreeStatus.dirtyCount > 0
                            ? 'bg-amber-500/12 text-[#E5A00D]'
                            : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {issueWorktreeStatus && !issueWorktreeStatus.exists
                        ? t('drawer.worktreeMissing')
                        : issueWorktreeStatus && issueWorktreeStatus.dirtyCount > 0
                          ? t('drawer.worktreeDirty', { count: issueWorktreeStatus.dirtyCount })
                          : t('drawer.worktreeClean')}
                    </span>
                  </div>
                </div>

                <div className="p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-mono text-[var(--text-primary)] min-w-0">
                      <GitBranch className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                      <span className="truncate">{issueWorktree.branchName}</span>
                    </div>
                    {issueWorktreeStatus &&
                      ((issueWorktreeStatus.aheadCount ?? 0) > 0 || issueWorktreeStatus.behindCount > 0) && (
                        <div className="flex items-center gap-1 shrink-0 tabular-nums text-[10px] font-medium">
                          {(issueWorktreeStatus.aheadCount ?? 0) > 0 && (
                            <span
                              className="px-1.5 py-[1px] rounded-full bg-sky-500/12 text-sky-600 dark:text-sky-400"
                              title={t('drawer.worktreeAheadHint', {
                                count: issueWorktreeStatus.aheadCount ?? 0
                              })}
                            >
                              ↑{issueWorktreeStatus.aheadCount}
                            </span>
                          )}
                          {issueWorktreeStatus.behindCount > 0 && (
                            <span
                              className="px-1.5 py-[1px] rounded-full bg-amber-500/12 text-amber-600 dark:text-amber-400"
                              title={t('drawer.worktreeBehindHint', {
                                count: issueWorktreeStatus.behindCount,
                                base: issueWorktreeStatus.baseRef ?? 'origin/main'
                              })}
                            >
                              ↓{issueWorktreeStatus.behindCount}
                            </span>
                          )}
                        </div>
                      )}
                  </div>
                  <div
                    className="text-[length:var(--fs-xs)] font-mono text-[var(--text-muted)] truncate"
                    title={issueWorktree.worktreePath}
                  >
                    {issueWorktree.worktreePath}
                  </div>

                  {shouldHighlightCleanup && (
                    <div className="text-[length:var(--fs-xs)] leading-snug text-emerald-600 dark:text-emerald-400">
                      {t('drawer.worktreeMergeReady')}
                    </div>
                  )}

                  {wtForcePrompt && (
                    <div className="text-[length:var(--fs-xs)] leading-snug text-amber-600 dark:text-amber-400">
                      {formatForceReasons(wtForcePrompt)}
                    </div>
                  )}

                  {wtError && (
                    <div className="text-[length:var(--fs-xs)] leading-snug text-red-500 break-words">
                      {wtError}
                    </div>
                  )}

                  <label className="flex items-center gap-1.5 text-[length:var(--fs-xs)] text-[var(--text-secondary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={wtDeleteBranch}
                      onChange={(e) => setWtDeleteBranch(e.target.checked)}
                      className="accent-[var(--accent)] w-3 h-3"
                    />
                    <span>{t('drawer.deleteBranchLabel')}</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => void openWorktreePath(issueWorktree.worktreePath, 'terminal')}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)] transition-colors"
                    >
                      <Terminal className="w-3 h-3" />
                      <span>{t('drawer.openWorktreeTerminal')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void openWorktreePath(issueWorktree.worktreePath, 'finder')}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)] transition-colors"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{t('drawer.openWorktreeFinder')}</span>
                    </button>
                    <button
                      type="button"
                      disabled={wtLockBusy}
                      onClick={() => void handleToggleWorktreeLock()}
                      className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
                    >
                      {isManuallyLocked ? (
                        <Unlock className="w-3 h-3" />
                      ) : (
                        <Lock className="w-3 h-3" />
                      )}
                      <span>
                        {isManuallyLocked ? t('drawer.unfreezeWorktree') : t('drawer.freezeWorktree')}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={wtBusy}
                      onClick={() => void handleCleanupWorktree(wtForcePrompt !== null)}
                      className={`inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] border text-[length:var(--fs-xs)] font-medium disabled:opacity-50 transition-colors ${
                        wtForcePrompt !== null
                          ? 'bg-red-500/12 border-red-500/35 text-red-500 hover:bg-red-500/20'
                          : shouldHighlightCleanup
                            ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/20'
                            : 'bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>
                        {wtForcePrompt !== null
                          ? t('drawer.forceCleanupWorktree')
                          : t('drawer.cleanupWorktree')}
                      </span>
                    </button>
                  </div>
                </div>
              </section>
            )}

            {/* Linked Pull Requests summary */}
            {linkedPrs.length > 0 && (
              <section className="space-y-2">
                <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  {t('drawer.pullRequests')}
                </div>
                <div className="space-y-1">
                  {linkedPrs.map((pr) => (
                    <button
                      key={`side-pr-${pr.id}`}
                      type="button"
                      onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                      className="w-full h-[28px] px-2 -mx-2 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                      title={pr.title}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        {pr.state === 'MERGED' ? (
                          <GitMerge className="w-3.5 h-3.5 text-[#8957E5] shrink-0" />
                        ) : pr.state === 'CLOSED' ? (
                          <GitPullRequestClosed className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        ) : (
                          <GitPullRequest
                            className={`w-3.5 h-3.5 shrink-0 ${
                              pr.isDraft ? 'text-[var(--text-muted)]' : 'text-[#3FB950]'
                            }`}
                          />
                        )}
                        <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] tabular-nums shrink-0">
                          #{pr.number}
                        </span>
                        <span className="text-[length:var(--fs-meta)] text-[var(--text-secondary)] truncate">
                          {pr.title}
                        </span>
                      </span>
                      <ExternalLink className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </aside>
        )}
      </div>

      {priorityTarget && (
        <PriorityPicker
          issue={priorityTarget.issue}
          priorityOptions={priorityOptions}
          anchorRect={priorityTarget.anchorRect}
          onClose={() => setPriorityTarget(null)}
          onSelect={(optionId, priorityName) => {
            const targetIssue = priorityTarget.issue
            void updatePriority({
              projectId: project.id,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              priorityOptionId: optionId,
              priorityName
            })
          }}
        />
      )}

      {statusHoverTarget &&
        !statusTarget &&
        !priorityTarget &&
        !assigneeTarget &&
        !subIssuePopoverAnchor && (
        <StatusHoverTooltip
          statusName={statusHoverTarget.issue.statusName}
          updatedAt={statusHoverTarget.issue.updatedAt}
          anchorRect={statusHoverTarget.anchorRect}
        />
      )}

      {statusTarget && (
        <StatusPicker
          issue={statusTarget.issue}
          statusOptions={statusOptions}
          anchorRect={statusTarget.anchorRect}
          onClose={() => setStatusTarget(null)}
          onSelect={(optionId, statusName) => {
            const targetIssue = statusTarget.issue
            void updateStatus({
              projectId: project.id,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              statusOptionId: optionId,
              statusName
            })
          }}
        />
      )}

      {assigneeTarget && (
        <AssigneePicker
          issue={assigneeTarget.issue}
          candidates={assigneeCandidates}
          anchorRect={assigneeTarget.anchorRect}
          onClose={() => setAssigneeTarget(null)}
          onSelect={(nextAssignees) => {
            const targetIssue = assigneeTarget.issue
            void updateAssignees({
              projectId: project.id,
              projectItemId: targetIssue.projectItemId,
              issueId: targetIssue.issueId,
              assignees: nextAssignees
            })
          }}
        />
      )}

      {subIssuePopoverAnchor && parentSiblings.length > 0 && (
        <SubIssuePopover
          subIssues={parentSiblings}
          anchorRect={subIssuePopoverAnchor}
          onClose={() => setSubIssuePopoverAnchor(null)}
          onSelectSubIssue={(sub) => selectIssue(sub.projectItemId)}
        />
      )}
    </div>
  )
}
