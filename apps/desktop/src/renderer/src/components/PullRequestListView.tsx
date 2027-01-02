import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Loader2,
  RefreshCw,
  Search,
  X,
  XCircle
} from 'lucide-react'
import {
  isBotPullRequest,
  isPullRequestHeadOid,
  prSortRank
} from '../../../shared/helpers'
import type { PullRequestMergeMethod, RailPullRequest, RailWorkspace } from '../../../shared/types'
import {
  aggregateWorkspaceGithubRepos,
  filterPullRequestsForWorkspace
} from '../../../shared/workspace-model'
import { ESCAPE_PRIORITY } from '../../../shared/escape-stack'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { describeActionError, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { MarkdownContent } from './MarkdownContent'

type PrFilterMode = 'open' | 'draft' | 'merged' | 'all'

function relativeTime(iso: string | undefined, t: ReturnType<typeof useI18n>['t']): string {
  if (!iso) return ''
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) return t('time.justNow')
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return t('time.minutesAgo', { n: mins })
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return t('time.hoursAgo', { n: hrs })
  return t('time.daysAgo', { n: Math.floor(hrs / 24) })
}

function repoShort(repo: string): string {
  return repo.split('/').pop() ?? repo
}

function pullRequestRowKey(pr: RailPullRequest): string {
  return `${pr.accountLogin.trim().toLowerCase()}:${pr.repoNameWithOwner.trim().toLowerCase()}:${pr.number}:${pr.id}`
}

function stateIcon(pr: RailPullRequest): React.ReactNode {
  if (pr.state === 'MERGED') return <GitMerge className="w-4 h-4 text-[var(--status-done)] shrink-0" />
  if (pr.state === 'CLOSED') return <GitPullRequestClosed className="w-4 h-4 text-[var(--status-canceled)] shrink-0" />
  if (pr.isDraft) return <GitPullRequest className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
  return <GitPullRequest className="w-4 h-4 text-[#22A06B] shrink-0" />
}

export function PullRequestListView({
  mode,
  workspace,
  workstreamId,
  compact = false
}: {
  mode: 'workspace' | 'global'
  workspace?: RailWorkspace | null
  workstreamId?: string
  compact?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const {
    snapshot,
    workspaces,
    selectedWorkspaceRoot,
    prRepoFilter,
    setPrRepoFilter,
    syncPullRequests,
    mergePrFromList,
    markPrReadyFromList
  } = useRailStore()

  const allPullRequests = snapshot?.pullRequests ?? []
  const scopeRepos = useMemo(() => {
    if (mode === 'workspace') return workspace ? aggregateWorkspaceGithubRepos([workspace]) : []
    return aggregateWorkspaceGithubRepos(workspaces)
  }, [mode, workspace, workspaces])
  const accountWorkspace = useMemo(() => {
    if (mode === 'workspace') return workspace ?? null
    return workspaces.find((item) => item.root === selectedWorkspaceRoot) ?? null
  }, [mode, workspace, workspaces, selectedWorkspaceRoot])
  const scopedPullRequests = useMemo(
    () => filterPullRequestsForWorkspace(allPullRequests, scopeRepos, accountWorkspace, snapshot?.accounts),
    [allPullRequests, scopeRepos, accountWorkspace, snapshot?.accounts]
  )

  const [filterMode, setFilterMode] = useState<PrFilterMode>('open')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [busyPrId, setBusyPrId] = useState<string | null>(null)
  const [errorByPrId, setErrorByPrId] = useState<Record<string, string>>({})
  const [openMethodMenuPrId, setOpenMethodMenuPrId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  useEscapeLayer(
    Boolean(openMethodMenuPrId),
    () => setOpenMethodMenuPrId(null),
    { priority: ESCAPE_PRIORITY.menu, dismissOnModalOpen: true }
  )
  const searchRef = useRef<HTMLInputElement | null>(null)
  const syncing = Boolean(snapshot?.syncStatus.syncing) || refreshing

  const repoFilter = prRepoFilter && scopeRepos.includes(prRepoFilter) ? prRepoFilter : 'ALL'
  useEffect(() => {
    if (prRepoFilter && !scopeRepos.includes(prRepoFilter)) setPrRepoFilter(null)
  }, [prRepoFilter, scopeRepos, setPrRepoFilter])

  useEffect(() => {
    if (scopeRepos.length === 0) return
    const scope = {
      ...(mode === 'workspace' && workspace ? { workspaceRoot: workspace.root, workstreamId } : {}),
      repos: scopeRepos
    }
    void syncPullRequests(scope).catch(() => {})
    // Only resync when switching the repository scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, workspace?.root, workstreamId, scopeRepos.join('|')])

  const filtered = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return scopedPullRequests
      .filter((pr) => {
        if (repoFilter !== 'ALL' && pr.repoNameWithOwner !== repoFilter) return false
        if (filterMode === 'open' && pr.state !== 'OPEN') return false
        if (filterMode === 'draft' && (pr.state !== 'OPEN' || !pr.isDraft)) return false
        if (filterMode === 'merged' && pr.state !== 'MERGED') return false
        if (query) {
          const linked = (pr.closingIssues ?? []).map((issue) => `#${issue.number} ${issue.title}`).join(' ')
          const hay = `${pr.number} #${pr.number} ${pr.title} ${pr.headRefName} ${pr.repoNameWithOwner} ${linked}`.toLowerCase()
          if (!hay.includes(query)) return false
        }
        return true
      })
      .sort((a, b) => prSortRank(a) - prSortRank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }, [scopedPullRequests, repoFilter, filterMode, searchQuery])

  const counts = useMemo(() => {
    let open = 0
    let draft = 0
    let merged = 0
    let all = 0
    for (const pr of scopedPullRequests) {
      if (repoFilter !== 'ALL' && pr.repoNameWithOwner !== repoFilter) continue
      all += 1
      if (pr.state === 'OPEN') {
        open += 1
        if (pr.isDraft) draft += 1
      } else if (pr.state === 'MERGED') {
        merged += 1
      }
    }
    return { open, draft, merged, all }
  }, [scopedPullRequests, repoFilter])

  const sections = useMemo(() => {
    const ready = filtered.filter((pr) => pr.state === 'OPEN' && !pr.isDraft)
    const draft = filtered.filter((pr) => pr.state === 'OPEN' && pr.isDraft)
    const merged = filtered.filter((pr) => pr.state === 'MERGED')
    const closed = filtered.filter((pr) => pr.state === 'CLOSED')
    const out: Array<{ key: string; title: string; items: RailPullRequest[] }> = []
    if (ready.length) out.push({ key: 'ready', title: t('prs.groupReady'), items: ready })
    if (draft.length) out.push({ key: 'draft', title: t('prs.groupDraft'), items: draft })
    if (merged.length) out.push({ key: 'merged', title: t('prs.groupMerged'), items: merged })
    if (closed.length) out.push({ key: 'closed', title: t('prs.groupClosed'), items: closed })
    return out
  }, [filtered, t])

  if (mode === 'workspace' && scopeRepos.length === 0) {
    return (
      <div className="flex-1 min-h-0 flex items-center justify-center bg-[var(--bg-canvas)] p-6">
        <div className="max-w-[340px] text-center space-y-1.5">
          <GitPullRequest className="w-7 h-7 mx-auto text-[var(--text-muted)]" />
          <div className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)]">
            {t('prs.noReposTitle')}
          </div>
          <p className="text-[length:var(--fs-meta)] text-[var(--text-muted)] leading-relaxed">
            {t('prs.noReposDesc')}
          </p>
        </div>
      </div>
    )
  }

  const refresh = async (): Promise<void> => {
    if (scopeRepos.length === 0) return
    setRefreshing(true)
    try {
      await syncPullRequests({
        ...(mode === 'workspace' && workspace ? { workspaceRoot: workspace.root, workstreamId } : {}),
        repos: scopeRepos
      })
    } finally {
      setRefreshing(false)
    }
  }

  const markReady = async (pr: RailPullRequest): Promise<void> => {
    const rowKey = pullRequestRowKey(pr)
    setBusyPrId(rowKey)
    setErrorByPrId((prev) => {
      const next = { ...prev }
      delete next[rowKey]
      return next
    })
    try {
      await markPrReadyFromList(pr)
    } catch (error) {
      setErrorByPrId((prev) => ({ ...prev, [rowKey]: describeActionError(error, t) }))
    } finally {
      setBusyPrId((current) => current === rowKey ? null : current)
    }
  }

  const merge = async (pr: RailPullRequest, method: PullRequestMergeMethod): Promise<void> => {
    const headRefOid = pr.headRefOid
    if (!isPullRequestHeadOid(headRefOid) || !window.confirm(t('drawer.confirmReviewedHead', {
      number: pr.number,
      oid: headRefOid
    }))) return
    const rowKey = pullRequestRowKey(pr)
    setOpenMethodMenuPrId(null)
    setBusyPrId(rowKey)
    setErrorByPrId((prev) => {
      const next = { ...prev }
      delete next[rowKey]
      return next
    })
    try {
      await mergePrFromList(pr, method)
    } catch (error) {
      setErrorByPrId((prev) => ({ ...prev, [rowKey]: describeActionError(error, t) }))
    } finally {
      setBusyPrId((current) => current === rowKey ? null : current)
    }
  }

  const paddingX = compact ? 'px-3' : 'px-5'
  const showSearchInput = searchOpen || searchQuery.length > 0

  return (
    <div
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)]"
      onMouseDown={() => setOpenMethodMenuPrId(null)}
    >
      <div className={`${paddingX} py-2 flex flex-wrap items-center gap-2 bg-[var(--bg-canvas)] shrink-0`}>
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { id: 'open', label: t('prs.filterOpen'), count: counts.open },
              { id: 'draft', label: t('prs.filterDraft'), count: counts.draft },
              { id: 'merged', label: t('prs.filterMerged'), count: counts.merged },
              { id: 'all', label: t('prs.filterAll'), count: counts.all }
            ] as Array<{ id: PrFilterMode; label: string; count: number }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`inline-flex items-center gap-1 h-[28px] px-2.5 rounded-full text-[length:var(--fs-meta)] font-semibold transition-colors ${
                filterMode === tab.id
                  ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span>{tab.label}</span>
              <span className="text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)] tabular-nums">
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 ml-auto" onMouseDown={(event) => event.stopPropagation()}>
          {showSearchInput ? (
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-[var(--text-muted)]" />
              <input
                ref={searchRef}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t('prs.searchPlaceholder')}
                className="w-[190px] h-[28px] pl-8 pr-7 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none text-[length:var(--fs-meta)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('')
                  setSearchOpen(false)
                }}
                aria-label={t('common.clear')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true)
                window.setTimeout(() => searchRef.current?.focus(), 0)
              }}
              className="w-[28px] h-[28px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              title={t('prs.searchPlaceholder')}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={syncing || scopeRepos.length === 0}
            title={t('prs.refresh')}
            className="w-[28px] h-[28px] rounded-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {scopeRepos.length > 1 && (
          <div className="w-full flex flex-wrap items-center gap-1 pt-0.5">
            <button
              type="button"
              onClick={() => setPrRepoFilter(null)}
              className={`h-[24px] px-2 rounded-full text-[length:var(--fs-xs)] font-medium transition-colors ${
                repoFilter === 'ALL'
                  ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t('prs.allRepos')}
            </button>
            {scopeRepos.map((repo) => (
              <button
                key={repo}
                type="button"
                title={repo}
                onClick={() => setPrRepoFilter(repo)}
                className={`inline-flex items-center gap-1 h-[24px] px-2 rounded-full text-[length:var(--fs-xs)] font-medium transition-colors ${
                  repoFilter === repo
                    ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span>{repoShort(repo)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className={`${paddingX} pb-8 space-y-5`}>
          {sections.length === 0 ? (
            <div className="pt-20 text-center space-y-1.5">
              <GitPullRequest className="w-7 h-7 mx-auto text-[var(--text-muted)]" />
              <div className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)]">
                {t('prs.emptyTitle')}
              </div>
              <p className="text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                {mode === 'global' ? t('prs.emptyGlobalDesc') : t('prs.emptyProjectDesc')}
              </p>
            </div>
          ) : (
            sections.map((section) => (
              <section key={section.key} className="space-y-2">
                <h2 className="text-[length:var(--fs-meta)] font-semibold text-[var(--text-muted)] px-1">
                  {section.title}
                </h2>
                <div className="space-y-2">
                  {section.items.map((pr) => {
                    const rowKey = pullRequestRowKey(pr)
                    const expanded = Boolean(expandedIds[rowKey])
                    const busy = busyPrId === rowKey
                    const error = errorByPrId[rowKey]
                    const [owner] = pr.repoNameWithOwner.split('/')
                    return (
                      <article
                        key={rowKey}
                        className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] px-3.5 py-3 space-y-2"
                      >
                        <div className="flex items-start gap-2.5">
                          <span className="mt-0.5">{stateIcon(pr)}</span>
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-start gap-2">
                              <button
                                type="button"
                                onClick={() => void window.rail.openExternal(pr.url)}
                                className="text-left text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)] break-words"
                              >
                                {pr.title}
                              </button>
                              <span className="ml-auto shrink-0 text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
                                #{pr.number}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                              <span className="inline-flex items-center gap-1 text-[var(--accent-text)]">
                                <GitBranch className="w-3 h-3" />
                                {pr.repoNameWithOwner}
                              </span>
                              <span className="inline-flex items-center gap-1 min-w-0">
                                {pr.authorAvatarUrl && (
                                  <img src={pr.authorAvatarUrl} alt="" className="w-3.5 h-3.5 rounded-full" />
                                )}
                                <span className="truncate">{pr.authorLogin}</span>
                              </span>
                              <span className="tabular-nums">
                                {pr.headRefName} → {pr.baseRefName}
                              </span>
                              <span className="tabular-nums text-[#22A06B]">+{pr.additions}</span>
                              <span className="tabular-nums text-[#E5484D]">-{pr.deletions}</span>
                              <span>{t('prs.filesChanged', { count: pr.changedFiles })}</span>
                              <span>{relativeTime(pr.updatedAt, t)}</span>
                              {isBotPullRequest(pr) && (
                                <span className="px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                                  Bot
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pl-[26px]">
                          {pr.state === 'OPEN' && pr.checksState === 'SUCCESS' && (
                            <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[#22A06B]">
                              <CheckCircle2 className="w-3.5 h-3.5" /> {t('prs.checksPass')}
                            </span>
                          )}
                          {pr.state === 'OPEN' && (pr.checksState === 'FAILURE' || pr.checksState === 'ERROR') && (
                            <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-red-500">
                              <XCircle className="w-3.5 h-3.5" /> {t('prs.checksFail')}
                            </span>
                          )}
                          {pr.state === 'OPEN' && !pr.checksState && (
                            <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">—</span>
                          )}
                          {pr.state === 'OPEN' && pr.checksState === 'PENDING' && (
                            <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--status-progress)]">
                              <Loader2 className="w-3.5 h-3.5 animate-spin" /> {t('prs.checksPending')}
                            </span>
                          )}
                          {pr.mergeable === 'CONFLICTING' && (
                            <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-amber-600">
                              <AlertTriangle className="w-3.5 h-3.5" /> {t('prs.hasConflict')}
                            </span>
                          )}
                          {pr.reviewDecision === 'APPROVED' && (
                            <span className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[#22A06B]">
                              <Check className="w-3.5 h-3.5" /> {t('prs.approved')}
                            </span>
                          )}
                          {pr.reviewDecision === 'CHANGES_REQUESTED' && (
                            <span className="text-[length:var(--fs-xs)] text-amber-600">{t('prs.changesRequested')}</span>
                          )}

                          <div className="ml-auto flex items-center gap-1.5" onMouseDown={(event) => event.stopPropagation()}>
                            {pr.body && (
                              <button
                                type="button"
                                onClick={() => setExpandedIds((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))}
                                className="inline-flex items-center gap-1 h-[24px] px-2 rounded-md text-[length:var(--fs-xs)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                                title={t('prs.toggleDetails')}
                              >
                                {t('prs.detailsBtn')}
                                <ChevronDown className={`w-3 h-3 transition-transform ${expanded ? 'rotate-180' : ''}`} />
                              </button>
                            )}
                            {pr.state === 'OPEN' && pr.isDraft && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void markReady(pr)}
                                className="h-[24px] px-2 rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)] disabled:opacity-45"
                              >
                                {t('drawer.readyForReview')}
                              </button>
                            )}
                            {pr.state === 'OPEN' && !pr.isDraft && (
                              <div className="relative">
                                <button
                                  type="button"
                                  disabled={busy || !isPullRequestHeadOid(pr.headRefOid)}
                                  onClick={() => setOpenMethodMenuPrId((current) => current === rowKey ? null : rowKey)}
                                  className="inline-flex items-center gap-1 h-[24px] px-2.5 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-semibold disabled:opacity-45"
                                >
                                  {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <GitMerge className="w-3 h-3" />}
                                  {t('prs.readyToMerge')}
                                </button>
                                {openMethodMenuPrId === rowKey && (
                                  <div className="absolute right-0 top-full mt-1 w-[190px] p-1 rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] z-30">
                                    {(
                                      [
                                        { id: 'SQUASH', label: t('drawer.mergeMethodSquash') },
                                        { id: 'MERGE', label: t('drawer.mergeMethodMerge') },
                                        { id: 'REBASE', label: t('drawer.mergeMethodRebase') }
                                      ] as Array<{ id: PullRequestMergeMethod; label: string }>
                                    ).map((method) => (
                                      <button
                                        key={method.id}
                                        type="button"
                                        onClick={() => void merge(pr, method.id)}
                                        className="block w-full text-left px-2.5 py-1.5 rounded-md text-[length:var(--fs-xs)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                      >
                                        {method.label}
                                      </button>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}
                            <button
                              type="button"
                              onClick={() => void window.rail.openExternal(pr.url)}
                              className="w-[24px] h-[24px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                              title={t('common.openInGithub')}
                            >
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        {(pr.closingIssues?.length ?? 0) > 0 && (
                          <div className="pl-[26px] flex flex-wrap items-center gap-1.5 text-[length:var(--fs-xs)]">
                            <span className="text-[var(--text-muted)]">{t('prs.closesLabel')}</span>
                            {pr.closingIssues.map((issue) => (
                              <button
                                key={issue.id}
                                type="button"
                                onClick={() => void window.rail.openExternal(issue.url)}
                                className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] max-w-full"
                                title={`${issue.repoNameWithOwner}#${issue.number}`}
                              >
                                <span className="tabular-nums shrink-0">#{issue.number}</span>
                                <span className="truncate">{issue.title}</span>
                              </button>
                            ))}
                          </div>
                        )}

                        {expanded && pr.body && (
                          <div className="pl-[26px] pt-1 border-t border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)]">
                            <MarkdownContent content={pr.body} />
                          </div>
                        )}

                        {error && (
                          <div className="pl-[26px] text-[length:var(--fs-xs)] text-red-500">{error}</div>
                        )}
                      </article>
                    )
                  })}
                </div>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
