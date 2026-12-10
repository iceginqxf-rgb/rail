import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckCircle2,
  ChevronDown,
  Clock3,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Loader2,
  XCircle
} from 'lucide-react'
import { isPullRequestHeadOid, resolvePrLinkedIssues } from '../../../shared/helpers'
import type {
  PullRequestMergeMethod,
  RailIssue,
  RailLinkedPR,
  RailPullRequest
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

function prSortRank(pr: Pick<RailPullRequest, 'state' | 'isDraft'>): number {
  if (pr.state === 'OPEN' && !pr.isDraft) return 0
  if (pr.state === 'OPEN' && pr.isDraft) return 1
  if (pr.state === 'MERGED') return 2
  return 3
}

/**
 * Resolve all pull requests linked to an issue, preferring full repo PR cache
 * records (`RailPullRequest`) while falling back to drawer-loaded `RailLinkedPR`s.
 */
export function getIssuePullRequests(
  issue: Pick<RailIssue, 'issueId' | 'number' | 'accountLogin' | 'repoNameWithOwner' | 'updatedAt'>,
  allPullRequests: RailPullRequest[],
  linkedPrsByIssueId: Record<string, RailLinkedPR[]>,
  allIssues: RailIssue[] = []
): RailPullRequest[] {
  const byId = new Map<string, RailPullRequest>()
  const issueRepoLower = (issue.repoNameWithOwner || '').toLowerCase()

  for (const pr of allPullRequests) {
    const linked = resolvePrLinkedIssues(pr, allIssues)
    const matched =
      pr.closingIssues?.some((ci) => ci.id === issue.issueId) ||
      linked.some(
        (ci) =>
          ci.id === issue.issueId ||
          (ci.number === issue.number &&
            (ci.repoNameWithOwner || pr.repoNameWithOwner || '').toLowerCase() === issueRepoLower)
      )
    if (matched) {
      byId.set(pr.id, pr)
    }
  }

  for (const linked of linkedPrsByIssueId[issue.issueId] ?? []) {
    if (!byId.has(linked.id)) {
      byId.set(linked.id, {
        ...linked,
        accountLogin: issue.accountLogin,
        repoNameWithOwner: issue.repoNameWithOwner,
        body: '',
        createdAt: linked.mergedAt ?? issue.updatedAt,
        updatedAt: linked.mergedAt ?? issue.updatedAt,
        closingIssues: []
      })
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const rankDiff = prSortRank(a) - prSortRank(b)
    if (rankDiff !== 0) return rankDiff
    return b.number - a.number
  })
}

function PrStatusIcon({
  state,
  isDraft,
  size = 11
}: {
  state: RailPullRequest['state']
  isDraft: boolean
  size?: number
}) {
  if (state === 'MERGED') {
    return <GitMerge style={{ width: size, height: size }} className="text-[#8957E5] shrink-0" />
  }
  if (state === 'CLOSED') {
    return (
      <GitPullRequestClosed
        style={{ width: size, height: size }}
        className="text-[var(--text-muted)] shrink-0"
      />
    )
  }
  return (
    <GitPullRequest
      style={{ width: size, height: size }}
      className={`shrink-0 ${isDraft ? 'text-[var(--text-muted)]' : 'text-[#3FB950]'}`}
    />
  )
}

function ChecksDot({ checksState }: { checksState: RailPullRequest['checksState'] }) {
  if (checksState === 'SUCCESS') {
    return <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E] shrink-0" />
  }
  if (checksState === 'FAILURE' || checksState === 'ERROR') {
    return <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444] shrink-0" />
  }
  if (checksState === 'PENDING' || checksState === 'EXPECTED') {
    return <span className="w-1.5 h-1.5 rounded-full bg-[#E5A00D] shrink-0" />
  }
  return null
}

function ChecksLabel({ checksState }: { checksState: RailPullRequest['checksState'] }) {
  const { t } = useI18n()
  if (checksState === 'SUCCESS') {
    return (
      <span className="inline-flex items-center gap-1 text-[#22C55E]">
        <CheckCircle2 className="w-3 h-3 shrink-0" />
        <span>{t('prs.checksPass')}</span>
      </span>
    )
  }
  if (checksState === 'FAILURE' || checksState === 'ERROR') {
    return (
      <span className="inline-flex items-center gap-1 text-[#EF4444]">
        <XCircle className="w-3 h-3 shrink-0" />
        <span>{t('prs.checksFail')}</span>
      </span>
    )
  }
  if (checksState === 'PENDING' || checksState === 'EXPECTED') {
    return (
      <span className="inline-flex items-center gap-1 text-[#E5A00D]">
        <Clock3 className="w-3 h-3 shrink-0" />
        <span>{t('prs.checksPending')}</span>
      </span>
    )
  }
  return null
}

export function PullRequestPill({
  prs,
  variant = 'list'
}: {
  prs: RailPullRequest[]
  variant?: 'list' | 'board'
}) {
  const { t } = useI18n()
  const { mergePrFromList, markPrReadyFromList } = useRailStore()

  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const hoverOpenTimerRef = useRef<number | null>(null)
  const hoverCloseTimerRef = useRef<number | null>(null)

  const [openMode, setOpenMode] = useState<'closed' | 'hover' | 'pinned'>('closed')
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null)
  const [busyPrId, setBusyPrId] = useState<string | null>(null)
  const [errorByPrId, setErrorByPrId] = useState<Record<string, string>>({})
  const [mergeMethodByPrId, setMergeMethodByPrId] = useState<Record<string, PullRequestMergeMethod>>(
    {}
  )
  const [methodMenuPrId, setMethodMenuPrId] = useState<string | null>(null)

  const primary = prs[0] ?? null

  const clearTimers = () => {
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }

  useEffect(() => clearTimers, [])

  useEffect(() => {
    if (openMode === 'closed') {
      setMethodMenuPrId(null)
      return
    }
    const updateRect = () => {
      if (anchorRef.current) {
        setAnchorRect(anchorRef.current.getBoundingClientRect())
      }
    }
    updateRect()
    window.addEventListener('scroll', updateRect, true)
    window.addEventListener('resize', updateRect)
    return () => {
      window.removeEventListener('scroll', updateRect, true)
      window.removeEventListener('resize', updateRect)
    }
  }, [openMode])

  useEffect(() => {
    if (openMode !== 'pinned') return
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (
        (anchorRef.current && target && anchorRef.current.contains(target)) ||
        (popoverRef.current && target && popoverRef.current.contains(target))
      ) {
        return
      }
      setOpenMode('closed')
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMode('closed')
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openMode])

  const scheduleHoverOpen = () => {
    if (openMode === 'pinned') return
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
    if (openMode === 'hover') return
    hoverOpenTimerRef.current = window.setTimeout(() => {
      hoverOpenTimerRef.current = null
      if (anchorRef.current) {
        setAnchorRect(anchorRef.current.getBoundingClientRect())
        setOpenMode('hover')
      }
    }, 180)
  }

  const scheduleHoverClose = () => {
    if (openMode === 'pinned') return
    if (hoverOpenTimerRef.current !== null) {
      window.clearTimeout(hoverOpenTimerRef.current)
      hoverOpenTimerRef.current = null
    }
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null
      setOpenMode((cur) => (cur === 'hover' ? 'closed' : cur))
    }, 160)
  }

  const popoverStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!anchorRect) return undefined
    const width = 340
    const margin = 12
    const left = Math.max(margin, Math.min(anchorRect.left, window.innerWidth - width - margin))
    const openAbove = anchorRect.bottom + 240 > window.innerHeight && anchorRect.top > 250
    return openAbove
      ? {
          position: 'fixed',
          left,
          bottom: window.innerHeight - anchorRect.top + 6,
          width,
          zIndex: 80
        }
      : {
          position: 'fixed',
          left,
          top: anchorRect.bottom + 6,
          width,
          zIndex: 80
        }
  }, [anchorRect])

  if (!primary) return null

  const handleMarkReady = async (pr: RailPullRequest) => {
    setBusyPrId(pr.id)
    setErrorByPrId((prev) => {
      const next = { ...prev }
      delete next[pr.id]
      return next
    })
    try {
      await markPrReadyFromList(pr)
    } catch (err) {
      setErrorByPrId((prev) => ({
        ...prev,
        [pr.id]: err instanceof Error ? err.message : String(err)
      }))
    } finally {
      setBusyPrId((cur) => (cur === pr.id ? null : cur))
    }
  }

  const handleMerge = async (pr: RailPullRequest, method: PullRequestMergeMethod) => {
    const { headRefOid } = pr
    if (!isPullRequestHeadOid(headRefOid) ||
        !window.confirm(t('drawer.confirmReviewedHead', { number: pr.number, oid: headRefOid }))) return
    setMethodMenuPrId(null)
    setBusyPrId(pr.id)
    setErrorByPrId((prev) => {
      const next = { ...prev }
      delete next[pr.id]
      return next
    })
    try {
      await mergePrFromList(pr, method)
    } catch (err) {
      setErrorByPrId((prev) => ({
        ...prev,
        [pr.id]: err instanceof Error ? err.message : String(err)
      }))
    } finally {
      setBusyPrId((cur) => (cur === pr.id ? null : cur))
    }
  }

  const pillClasses =
    variant === 'board'
      ? 'inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums shrink-0 transition-colors'
      : 'inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums shrink-0 transition-colors'

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onClick={(e) => {
          e.stopPropagation()
          clearTimers()
          if (e.metaKey || e.ctrlKey) {
            if (primary.url) void window.rail.openExternal(primary.url)
            return
          }
          if (anchorRef.current) {
            setAnchorRect(anchorRef.current.getBoundingClientRect())
          }
          setOpenMode((cur) => (cur === 'pinned' ? 'closed' : 'pinned'))
        }}
        className={pillClasses}
        title={`PR #${primary.number}: ${primary.title}`}
      >
        <PrStatusIcon state={primary.state} isDraft={primary.isDraft} size={11} />
        <span>#{primary.number}</span>
        <ChecksDot checksState={primary.checksState} />
        {prs.length > 1 && (
          <span className="text-[9.5px] text-[var(--text-muted)]">+{prs.length - 1}</span>
        )}
      </button>

      {openMode !== 'closed' &&
        anchorRect &&
        createPortal(
          <div
            ref={popoverRef}
            style={popoverStyle}
            onMouseEnter={() => {
              if (hoverCloseTimerRef.current !== null) {
                window.clearTimeout(hoverCloseTimerRef.current)
                hoverCloseTimerRef.current = null
              }
            }}
            onMouseLeave={scheduleHoverClose}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-3 space-y-2.5 select-text"
          >
            {prs.map((pr, idx) => {
              const busy = busyPrId === pr.id
              const method = mergeMethodByPrId[pr.id] ?? 'MERGE'
              const methodLabel =
                method === 'SQUASH' ? 'Squash' : method === 'REBASE' ? 'Rebase' : 'Merge'
              const hasConflict = pr.mergeable === 'CONFLICTING'
              const errMsg = errorByPrId[pr.id]
              const menuOpen = methodMenuPrId === pr.id

              return (
                <div
                  key={pr.id}
                  className={idx > 0 ? 'pt-2.5 border-t border-[var(--border-subtle)] space-y-2' : 'space-y-2'}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                      className="flex items-start gap-1.5 text-left min-w-0 group"
                    >
                      <span className="mt-0.5">
                        <PrStatusIcon state={pr.state} isDraft={pr.isDraft} size={13} />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[length:var(--fs-meta)] font-semibold text-[var(--text-primary)] group-hover:underline leading-snug line-clamp-2">
                          <span className="text-[var(--text-id)] tabular-nums mr-1">
                            #{pr.number}
                          </span>
                          {pr.title}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                      className="w-6 h-6 rounded-[5px] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                      title={t('common.openInGithub')}
                    >
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>

                  {/* Branch & diff / CI metadata */}
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1 font-mono font-medium max-w-[200px] truncate">
                      <GitBranch className="w-3 h-3 shrink-0" />
                      <span className="truncate">{pr.headRefName}</span>
                    </span>
                    <span className="tabular-nums">
                      <span className="text-[#22C55E]">+{pr.additions}</span>
                      <span className="mx-0.5">/</span>
                      <span className="text-[#EF4444]">-{pr.deletions}</span>
                    </span>
                    <ChecksLabel checksState={pr.checksState} />
                    {pr.closingIssues.length > 0 && (
                      <span className="tabular-nums">
                        {t('prs.closesIssuesCount', { count: pr.closingIssues.length })}
                      </span>
                    )}
                  </div>

                  {errMsg && (
                    <div className="text-[length:var(--fs-xs)] font-semibold text-red-500 break-words">
                      {errMsg}
                    </div>
                  )}

                  {/* Quick actions */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)]">
                      {pr.state === 'MERGED'
                        ? t('drawer.merged')
                        : pr.state === 'CLOSED'
                          ? t('drawer.closed')
                          : pr.isDraft
                            ? t('drawer.draft')
                            : hasConflict
                              ? t('prs.hasConflict')
                              : t('prs.readyToMerge')}
                    </span>

                    <div className="flex items-center gap-1.5 relative">
                      {pr.state === 'OPEN' && pr.isDraft && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleMarkReady(pr)}
                          className="inline-flex items-center gap-1 h-[24px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-semibold disabled:opacity-50 transition-colors"
                        >
                          {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                          <span>{t('drawer.readyForReview')}</span>
                        </button>
                      )}

                      {pr.state === 'OPEN' && !pr.isDraft && (
                        <div className="relative inline-flex items-center">
                          <button
                            type="button"
                            disabled={busy || hasConflict || !isPullRequestHeadOid(pr.headRefOid)}
                            onClick={() => void handleMerge(pr, method)}
                            className="inline-flex items-center gap-1 h-[24px] pl-2.5 pr-2 rounded-l-[6px] bg-[#2EA043] hover:bg-[#3FB950] text-white text-[length:var(--fs-xs)] font-semibold disabled:opacity-45 transition-colors"
                            title={
                              hasConflict
                                ? t('drawer.conflictDisabled')
                                : t('drawer.mergeWithMethod', { method: methodLabel })
                            }
                          >
                            {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                            <span>{methodLabel}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy || !isPullRequestHeadOid(pr.headRefOid)}
                            onClick={() =>
                              setMethodMenuPrId((cur) => (cur === pr.id ? null : pr.id))
                            }
                            className="inline-flex items-center justify-center w-[20px] h-[24px] rounded-r-[6px] border-l border-white/25 bg-[#2EA043] hover:bg-[#3FB950] text-white disabled:opacity-45 transition-colors"
                            aria-label="Merge method"
                          >
                            <ChevronDown className="w-3 h-3" />
                          </button>
                          {menuOpen && (
                            <div className="absolute right-0 top-full mt-1 w-28 rounded-[8px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] py-1 z-[90]">
                              {(['MERGE', 'SQUASH', 'REBASE'] as PullRequestMergeMethod[]).map(
                                (m) => (
                                  <button
                                    key={m}
                                    type="button"
                                    onClick={() => {
                                      setMergeMethodByPrId((prev) => ({ ...prev, [pr.id]: m }))
                                      setMethodMenuPrId(null)
                                    }}
                                    className={`w-full px-2.5 py-1.5 text-left text-[length:var(--fs-xs)] hover:bg-[var(--bg-hover)] ${
                                      method === m
                                        ? 'font-semibold text-[var(--text-primary)]'
                                        : 'text-[var(--text-secondary)]'
                                    }`}
                                  >
                                    {m === 'SQUASH' ? 'Squash' : m === 'REBASE' ? 'Rebase' : 'Merge'}
                                  </button>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>,
          document.body
        )}
    </>
  )
}
