import React, { useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  AlertTriangle,
  Bot,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  X,
  XCircle
} from 'lucide-react'
import {
  buildIssueByIdMap,
  buildIssueRepoNumberLookup,
  buildPrProjectIndex,
  isBotPullRequest,
  isPullRequestHeadOid,
  resolvePrLinkedIssues,
  resolvePrProjects
} from '../../../shared/helpers'
import type {
  PullRequestClosingIssueRef,
  PullRequestMergeMethod,
  RailPullRequest,
  RailProject
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentSessionBadges } from './AgentBadge'
import { MarkdownContent } from './MarkdownContent'
import { StatusIcon } from './StatusIcons'

type PrFilterMode = 'open' | 'draft' | 'merged' | 'all'

function formatRelativeTime(iso: string | undefined, t: ReturnType<typeof useI18n>['t']): string {
  if (!iso) return ''
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 60_000) return t('time.justNow')
  const mins = Math.floor(ms / 60_000)
  if (mins < 60) return t('time.minutesAgo', { n: mins })
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return t('time.hoursAgo', { n: hrs })
  return t('time.daysAgo', { n: Math.floor(hrs / 24) })
}

export function PullRequestListView({
  mode,
  project,
  compact = false
}: {
  mode: 'project' | 'global'
  project?: RailProject | null
  compact?: boolean
}) {
  const { t } = useI18n()
  const {
    snapshot,
    syncPullRequests,
    mergePrFromList,
    markPrReadyFromList,
    selectProject,
    selectIssue,
    setActiveNav,
    setActiveTab
  } = useRailStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      syncPullRequests: s.syncPullRequests,
      mergePrFromList: s.mergePrFromList,
      markPrReadyFromList: s.markPrReadyFromList,
      selectProject: s.selectProject,
      selectIssue: s.selectIssue,
      setActiveNav: s.setActiveNav,
      setActiveTab: s.setActiveTab
    }))
  )
  const isSyncing = Boolean(snapshot?.syncStatus.syncing)

  const [filterMode, setFilterMode] = useState<PrFilterMode>('open')
  const [groupBy, setGroupBy] = useState<'status' | 'project'>('status')
  const [hideBots, setHideBots] = useState(false)
  const [repoFilter, setRepoFilter] = useState<string>('ALL')
  const [repoMenuOpen, setRepoMenuOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const [expandedPrIds, setExpandedPrIds] = useState<Record<string, boolean>>({})
  const [busyPrId, setBusyPrId] = useState<string | null>(null)
  const [errorByPrId, setErrorByPrId] = useState<Record<string, string>>({})
  const [mergeMethodByPrId, setMergeMethodByPrId] = useState<Record<string, PullRequestMergeMethod>>(
    {}
  )
  const [openMethodMenuPrId, setOpenMethodMenuPrId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const allIssues = snapshot?.issues ?? []
  const allProjects = snapshot?.projects ?? []
  const allPullRequests = snapshot?.pullRequests ?? []

  const { issuesById, issuesByRepoNum } = useMemo(
    () => ({
      issuesById: buildIssueByIdMap(allIssues),
      issuesByRepoNum: buildIssueRepoNumberLookup(allIssues)
    }),
    [allIssues]
  )

  const resolvedMetaByPrId = useMemo(() => {
    const map = new Map<
      string,
      {
        linkedIssues: PullRequestClosingIssueRef[]
        projects: RailProject[]
        isBot: boolean
      }
    >()
    const prProjectIndex = buildPrProjectIndex(allProjects, allIssues)
    for (const pr of allPullRequests) {
      const linkedIssues = resolvePrLinkedIssues(pr, allIssues, issuesByRepoNum)
      const projects = resolvePrProjects(pr, linkedIssues, allProjects, allIssues, prProjectIndex)
      map.set(pr.id, { linkedIssues, projects, isBot: isBotPullRequest(pr) })
    }
    return map
  }, [allPullRequests, allIssues, allProjects, issuesByRepoNum])

  // Scope PRs either to the active project's repositories / issues or globally across all repos
  const scopedPullRequests = useMemo(() => {
    if (mode === 'global' || !project) {
      return allPullRequests
    }
    const projectRepos = new Set<string>()
    if (project.defaultRepoNameWithOwner) projectRepos.add(project.defaultRepoNameWithOwner.toLowerCase())
    const projectIssueIds = new Set<string>()
    for (const iss of allIssues) {
      if (iss.projectId === project.id) {
        projectIssueIds.add(iss.issueId)
        if (iss.repoNameWithOwner) projectRepos.add(iss.repoNameWithOwner.toLowerCase())
      }
    }
    return allPullRequests.filter((pr) => {
      if (projectRepos.has(pr.repoNameWithOwner.toLowerCase())) return true
      const linked = resolvedMetaByPrId.get(pr.id)?.linkedIssues ?? pr.closingIssues
      return linked.some((ci) => projectIssueIds.has(ci.id))
    })
  }, [allPullRequests, allIssues, mode, project, resolvedMetaByPrId])

  const botCount = useMemo(
    () => scopedPullRequests.filter((pr) => resolvedMetaByPrId.get(pr.id)?.isBot).length,
    [scopedPullRequests, resolvedMetaByPrId]
  )

  const availableRepos = useMemo(() => {
    const set = new Set<string>()
    for (const pr of scopedPullRequests) {
      if (pr.repoNameWithOwner) set.add(pr.repoNameWithOwner)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  }, [scopedPullRequests])

  const filteredPullRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return scopedPullRequests.filter((pr) => {
      const meta = resolvedMetaByPrId.get(pr.id)
      if (mode === 'global' && hideBots && meta?.isBot) {
        return false
      }
      if (mode === 'global' && repoFilter !== 'ALL' && pr.repoNameWithOwner !== repoFilter) {
        return false
      }
      if (filterMode === 'open' && pr.state !== 'OPEN') return false
      if (filterMode === 'draft' && (pr.state !== 'OPEN' || !pr.isDraft)) return false
      if (filterMode === 'merged' && pr.state !== 'MERGED') return false
      if (q) {
        const linkedText = (meta?.linkedIssues ?? pr.closingIssues)
          .map((ci) => `#${ci.number} ${ci.title}`)
          .join(' ')
        const projectsText = (meta?.projects ?? []).map((p) => p.title).join(' ')
        const hay = `${pr.number} #${pr.number} ${pr.title} ${pr.headRefName} ${pr.repoNameWithOwner} ${projectsText} ${linkedText}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [scopedPullRequests, resolvedMetaByPrId, mode, hideBots, repoFilter, filterMode, searchQuery])

  const counts = useMemo(() => {
    let open = 0
    let ready = 0
    let draft = 0
    let merged = 0
    let all = 0
    for (const pr of scopedPullRequests) {
      if (mode === 'global' && hideBots && resolvedMetaByPrId.get(pr.id)?.isBot) {
        continue
      }
      if (mode === 'global' && repoFilter !== 'ALL' && pr.repoNameWithOwner !== repoFilter) {
        continue
      }
      all += 1
      if (pr.state === 'OPEN') {
        open += 1
        if (pr.isDraft) draft += 1
        else ready += 1
      } else if (pr.state === 'MERGED') {
        merged += 1
      }
    }
    return { open, ready, draft, merged, all }
  }, [scopedPullRequests, resolvedMetaByPrId, mode, hideBots, repoFilter])

  const groupedSections = useMemo(() => {
    if (mode === 'global' && groupBy === 'project') {
      const bucketMap = new Map<string, { project: RailProject | null; items: RailPullRequest[] }>()
      for (const pr of filteredPullRequests) {
        const primaryProj = resolvedMetaByPrId.get(pr.id)?.projects[0] ?? null
        const bucketKey = primaryProj ? primaryProj.id : '__unassigned__'
        const bucket = bucketMap.get(bucketKey) ?? { project: primaryProj, items: [] }
        bucket.items.push(pr)
        bucketMap.set(bucketKey, bucket)
      }
      return Array.from(bucketMap.entries())
        .sort((a, b) => {
          if (a[0] === '__unassigned__') return 1
          if (b[0] === '__unassigned__') return -1
          return (a[1].project?.title ?? '').localeCompare(b[1].project?.title ?? '')
        })
        .map(([key, bucket]) => ({
          key,
          title: bucket.project ? bucket.project.title : t('prs.unassignedProject'),
          project: bucket.project,
          items: bucket.items
        }))
    }

    const readyList = filteredPullRequests.filter((pr) => pr.state === 'OPEN' && !pr.isDraft)
    const draftList = filteredPullRequests.filter((pr) => pr.state === 'OPEN' && pr.isDraft)
    const mergedList = filteredPullRequests.filter((pr) => pr.state === 'MERGED')
    const closedList = filteredPullRequests.filter((pr) => pr.state === 'CLOSED')

    const sections: Array<{
      key: string
      title: string
      project: RailProject | null
      items: RailPullRequest[]
    }> = []
    if (readyList.length > 0) {
      sections.push({ key: 'ready', title: t('prs.groupReady'), project: null, items: readyList })
    }
    if (draftList.length > 0) {
      sections.push({ key: 'draft', title: t('prs.groupDraft'), project: null, items: draftList })
    }
    if (mergedList.length > 0) {
      sections.push({ key: 'merged', title: t('prs.groupMerged'), project: null, items: mergedList })
    }
    if (closedList.length > 0) {
      sections.push({ key: 'closed', title: t('prs.groupClosed'), project: null, items: closedList })
    }
    return sections
  }, [filteredPullRequests, resolvedMetaByPrId, mode, groupBy, t])

  const handleRefresh = async () => {
    setRefreshing(true)
    try {
      await syncPullRequests(mode === 'project' ? project?.id ?? null : null)
    } finally {
      setRefreshing(false)
    }
  }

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
    setOpenMethodMenuPrId(null)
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

  const handleOpenClosingIssue = (
    ci: PullRequestClosingIssueRef,
    fallbackRepoNameWithOwner?: string
  ) => {
    const repoLower = (ci.repoNameWithOwner || fallbackRepoNameWithOwner || '').toLowerCase()
    const matched = issuesById.get(ci.id) ?? issuesByRepoNum.get(`${repoLower}#${ci.number}`)
    if (matched) {
      selectProject(matched.projectId)
      setActiveNav('project')
      setActiveTab('issues')
      selectIssue(matched.projectItemId)
      return
    }
    if (ci.url) {
      void window.rail.openExternal(ci.url)
    }
  }

  const handleOpenProject = (proj: RailProject) => {
    selectProject(proj.id)
    setActiveNav('project')
    setActiveTab('prs')
  }

  const paddingX = compact ? 'px-3' : 'px-5'
  const showSearchInput = searchOpen || searchQuery.length > 0
  const selectedRepoShort =
    repoFilter === 'ALL' ? t('prs.allRepos') : repoFilter.split('/').pop() ?? repoFilter

  return (
    <div
      className="flex-1 min-h-0 flex flex-col bg-[var(--bg-canvas)]"
      onMouseDown={() => {
        setOpenMethodMenuPrId(null)
        setRepoMenuOpen(false)
      }}
    >
      {/* Seamless toolbar aligned with ProjectHeader */}
      <div
        className={`${paddingX} py-1.5 flex flex-wrap items-center justify-between gap-2 bg-[var(--bg-canvas)] shrink-0`}
      >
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

        <div className="flex items-center gap-1.5 shrink-0" onMouseDown={(e) => e.stopPropagation()}>
          {mode === 'global' && (
            <button
              type="button"
              onClick={() => setGroupBy((cur) => (cur === 'status' ? 'project' : 'status'))}
              className={`inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full text-[length:var(--fs-xs)] font-semibold transition-colors ${
                groupBy === 'project'
                  ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={groupBy === 'project' ? t('prs.groupByProject') : t('prs.groupByStatus')}
            >
              {groupBy === 'project' ? (
                <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
              ) : (
                <Layers className="w-3.5 h-3.5 shrink-0" />
              )}
              {!compact && (
                <span>
                  {groupBy === 'project' ? t('prs.groupByProject') : t('prs.groupByStatus')}
                </span>
              )}
            </button>
          )}

          {mode === 'global' && botCount > 0 && (
            <button
              type="button"
              onClick={() => setHideBots((cur) => !cur)}
              className={`inline-flex items-center gap-1 h-[28px] px-2.5 rounded-full text-[length:var(--fs-xs)] font-semibold transition-colors ${
                hideBots
                  ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                  : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={t('prs.hideBots')}
            >
              <Bot className="w-3.5 h-3.5 shrink-0" />
              {!compact && <span>{t('prs.hideBots')}</span>}
              <span className="text-[var(--text-muted)] tabular-nums">{botCount}</span>
            </button>
          )}

          {mode === 'global' && availableRepos.length > 1 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setRepoMenuOpen((o) => !o)}
                className={`inline-flex items-center gap-1 h-[28px] px-2.5 rounded-full text-[length:var(--fs-xs)] font-semibold transition-colors max-w-[170px] ${
                  repoFilter !== 'ALL' || repoMenuOpen
                    ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title={repoFilter === 'ALL' ? t('prs.allRepos') : repoFilter}
              >
                <span className="truncate">{selectedRepoShort}</span>
                <ChevronDown className="w-3 h-3 shrink-0 opacity-75" />
              </button>

              {repoMenuOpen && (
                <div className="absolute right-0 top-full mt-1.5 min-w-[200px] max-w-[260px] max-h-[280px] overflow-y-auto rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] py-1 z-40">
                  <button
                    type="button"
                    onClick={() => {
                      setRepoFilter('ALL')
                      setRepoMenuOpen(false)
                    }}
                    className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[length:var(--fs-xs)] font-semibold hover:bg-[var(--bg-hover)] ${
                      repoFilter === 'ALL'
                        ? 'text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="truncate">{t('prs.allRepos')}</span>
                    {repoFilter === 'ALL' && (
                      <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                    )}
                  </button>
                  {availableRepos.map((repo) => (
                    <button
                      key={repo}
                      type="button"
                      onClick={() => {
                        setRepoFilter(repo)
                        setRepoMenuOpen(false)
                      }}
                      className={`w-full px-3 py-1.5 flex items-center justify-between gap-2 text-left text-[length:var(--fs-xs)] font-semibold hover:bg-[var(--bg-hover)] ${
                        repoFilter === repo
                          ? 'text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)]'
                      }`}
                      title={repo}
                    >
                      <span className="truncate">{repo}</span>
                      {repoFilter === repo && (
                        <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {showSearchInput ? (
            <div
              className={`h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus-within:border-[var(--border-strong)] flex items-center gap-1.5 transition-colors ${
                compact ? 'w-[150px]' : 'w-[210px]'
              }`}
            >
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setSearchQuery('')
                    setSearchOpen(false)
                  }
                }}
                onBlur={() => {
                  if (!searchQuery.trim()) setSearchOpen(false)
                }}
                placeholder={t('prs.searchPlaceholder')}
                className="min-w-0 flex-1 bg-transparent text-[length:var(--fs-xs)] font-semibold text-[var(--text-primary)] placeholder:font-normal placeholder:text-[var(--text-muted)] outline-none"
              />
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setSearchQuery('')
                  setSearchOpen(false)
                }}
                className="w-4 h-4 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                title={t('common.clear')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setSearchOpen(true)
                requestAnimationFrame(() => searchInputRef.current?.focus())
              }}
              className="inline-flex items-center justify-center w-[28px] h-[28px] rounded-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
              title={t('prs.searchPlaceholder')}
            >
              <Search className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            disabled={refreshing || isSyncing}
            onClick={() => void handleRefresh()}
            className="inline-flex items-center justify-center w-[28px] h-[28px] rounded-full bg-[var(--bg-canvas)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
            title={t('prs.refresh')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* PR List */}
      <div className={`flex-1 min-h-0 overflow-y-auto ${paddingX} pt-2 pb-5 space-y-5`}>
        {groupedSections.length === 0 ? (
          <div className="h-[220px] flex flex-col items-center justify-center text-center gap-2 text-[var(--text-muted)]">
            <GitPullRequest className="w-7 h-7 opacity-35" />
            <div className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-secondary)]">
              {t('prs.emptyTitle')}
            </div>
            <div className="text-[length:var(--fs-meta)] max-w-[360px]">
              {mode === 'global' ? t('prs.emptyGlobalDesc') : t('prs.emptyProjectDesc')}
            </div>
          </div>
        ) : (
          groupedSections.map((section) => (
            <section key={section.key} className="space-y-2">
              <div className="flex items-center gap-2 px-1">
                {section.project ? (
                  <button
                    type="button"
                    onClick={() => handleOpenProject(section.project!)}
                    className="inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                    title={t('prs.jumpToProjectTooltip', { project: section.title })}
                  >
                    <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
                    <span>{section.title}</span>
                  </button>
                ) : (
                  <span className="text-[length:var(--fs-meta)] font-semibold text-[var(--text-secondary)]">
                    {section.title}
                  </span>
                )}
                <span className="px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)] tabular-nums">
                  {section.items.length}
                </span>
              </div>

              <div className="space-y-2">
                {section.items.map((pr) => {
                  const busy = busyPrId === pr.id
                  const errMsg = errorByPrId[pr.id]
                  const expanded = Boolean(expandedPrIds[pr.id])
                  const method = mergeMethodByPrId[pr.id] ?? 'MERGE'
                  const methodLabel =
                    method === 'SQUASH' ? 'Squash' : method === 'REBASE' ? 'Rebase' : 'Merge'
                  const hasConflict = pr.mergeable === 'CONFLICTING'
                  const menuOpen = openMethodMenuPrId === pr.id
                  const repoShort = pr.repoNameWithOwner.split('/').pop() ?? pr.repoNameWithOwner
                  const meta = resolvedMetaByPrId.get(pr.id)
                  const linkedIssues = meta?.linkedIssues ?? pr.closingIssues
                  const prProjects = meta?.projects ?? []

                  return (
                    <div
                      key={pr.id}
                      className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] hover:ring-1 hover:ring-[var(--border-strong)] px-3.5 py-3 space-y-2 transition-all"
                    >
                      <div
                        className={
                          compact
                            ? 'flex flex-col gap-2'
                            : 'flex items-start justify-between gap-3'
                        }
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          {/* Title & state */}
                          <div className="flex items-start gap-2 min-w-0">
                            <span className="mt-0.5 shrink-0">
                              {pr.state === 'MERGED' ? (
                                <GitMerge className="w-4 h-4 text-[#8957E5]" />
                              ) : pr.state === 'CLOSED' ? (
                                <GitPullRequestClosed className="w-4 h-4 text-[var(--text-muted)]" />
                              ) : (
                                <GitPullRequest
                                  className={`w-4 h-4 ${
                                    pr.isDraft ? 'text-[var(--text-muted)]' : 'text-[#3FB950]'
                                  }`}
                                />
                              )}
                            </span>
                            <button
                              type="button"
                              onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                              className="text-left min-w-0 group flex-1"
                              title={t('drawer.openPrTooltip')}
                            >
                              <span className="text-[length:var(--fs-meta)] font-semibold text-[var(--text-id)] tabular-nums mr-1.5">
                                #{pr.number}
                              </span>
                              <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] group-hover:underline">
                                {pr.title}
                              </span>
                            </button>
                          </div>

                          {/* Metadata row */}
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-6 text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)]">
                            {mode === 'global' &&
                              prProjects.slice(0, 2).map((proj) => (
                                <button
                                  key={proj.id}
                                  type="button"
                                  onClick={() => handleOpenProject(proj)}
                                  className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-semibold text-[var(--text-primary)] max-w-[160px] transition-colors"
                                  title={t('prs.jumpToProjectTooltip', { project: proj.title })}
                                >
                                  <Box className="w-3 h-3 text-[#E5A00D] shrink-0" />
                                  <span className="truncate">{proj.title}</span>
                                </button>
                              ))}

                            <span className="inline-flex items-center h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                              {repoShort}
                            </span>

                            <span className="inline-flex items-center gap-1 font-mono font-medium max-w-[220px] truncate">
                              <GitBranch className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                {pr.headRefName} → {pr.baseRefName}
                              </span>
                            </span>

                            <span className="tabular-nums">
                              <span className="text-[#22C55E]">+{pr.additions}</span>
                              <span className="mx-0.5">/</span>
                              <span className="text-[#EF4444]">-{pr.deletions}</span>
                              <span className="ml-1 opacity-80">
                                ({t('prs.filesChanged', { count: pr.changedFiles })})
                              </span>
                            </span>

                            {pr.checksState === 'SUCCESS' && (
                              <span className="inline-flex items-center gap-1 text-[#22C55E]">
                                <CheckCircle2 className="w-3 h-3" />
                                <span>{t('prs.checksPass')}</span>
                              </span>
                            )}
                            {(pr.checksState === 'FAILURE' || pr.checksState === 'ERROR') && (
                              <span className="inline-flex items-center gap-1 text-[#EF4444]">
                                <XCircle className="w-3 h-3" />
                                <span>{t('prs.checksFail')}</span>
                              </span>
                            )}
                            {(pr.checksState === 'PENDING' || pr.checksState === 'EXPECTED') && (
                              <span className="inline-flex items-center gap-1 text-[#E5A00D]">
                                <Clock3 className="w-3 h-3" />
                                <span>{t('prs.checksPending')}</span>
                              </span>
                            )}

                            {pr.reviewDecision === 'APPROVED' && (
                              <span className="text-[#22C55E]">{t('prs.approved')}</span>
                            )}
                            {pr.reviewDecision === 'CHANGES_REQUESTED' && (
                              <span className="text-[#E5A00D]">{t('prs.changesRequested')}</span>
                            )}

                            {hasConflict && (
                              <span className="inline-flex items-center gap-1 text-red-500">
                                <AlertTriangle className="w-3 h-3" />
                                <span>{t('prs.hasConflict')}</span>
                              </span>
                            )}

                            {pr.agentSessions && pr.agentSessions.length > 0 && (
                              <AgentSessionBadges
                                sessions={pr.agentSessions}
                                variant="board"
                                onOpen={(url) => void window.rail.openExternal(url)}
                              />
                            )}

                            {pr.authorLogin && <span>@{pr.authorLogin}</span>}
                            <span className="tabular-nums">
                              {formatRelativeTime(pr.updatedAt, t)}
                            </span>
                          </div>

                          {/* Linked closing issues */}
                          {linkedIssues.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5 pl-6 pt-0.5">
                              <span className="text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)]">
                                {t('prs.closesLabel')}
                              </span>
                              {linkedIssues.map((ci) => {
                                const repoLower = (
                                  ci.repoNameWithOwner ||
                                  pr.repoNameWithOwner ||
                                  ''
                                ).toLowerCase()
                                const matched =
                                  issuesById.get(ci.id) ??
                                  issuesByRepoNum.get(`${repoLower}#${ci.number}`)
                                return (
                                  <button
                                    key={`${ci.id}-${ci.number}`}
                                    type="button"
                                    onClick={() =>
                                      handleOpenClosingIssue(ci, pr.repoNameWithOwner)
                                    }
                                    className="inline-flex items-center gap-1 h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[length:var(--fs-xs)] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                                    title={ci.title}
                                  >
                                    <StatusIcon
                                      statusName={
                                        matched?.statusName ??
                                        (ci.state === 'CLOSED' ? 'Done' : 'Todo')
                                      }
                                      size={11}
                                    />
                                    <span className="font-semibold text-[var(--text-id)] tabular-nums">
                                      #{ci.number}
                                    </span>
                                    <span className="truncate max-w-[180px]">{ci.title}</span>
                                    {!matched && <ExternalLink className="w-2.5 h-2.5 opacity-70" />}
                                  </button>
                                )
                              })}
                            </div>
                          ) : (
                            <div className="pl-6 pt-0.5">
                              <span className="inline-flex items-center h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)]/70 border border-dashed border-[var(--border-subtle)] text-[length:var(--fs-xs)] font-semibold text-[var(--text-muted)]">
                                {t('prs.noLinkedIssue')}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Action controls */}
                        <div
                          className={`flex items-center gap-1.5 shrink-0 ${
                            compact ? 'justify-end' : ''
                          }`}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          {pr.body.trim() && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedPrIds((prev) => ({
                                  ...prev,
                                  [pr.id]: !prev[pr.id]
                                }))
                              }
                              className="inline-flex items-center gap-1 h-[26px] px-2.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
                              title={t('prs.toggleDetails')}
                            >
                              {expanded ? (
                                <ChevronDown className="w-3 h-3" />
                              ) : (
                                <ChevronRight className="w-3 h-3" />
                              )}
                              <span>{t('prs.detailsBtn')}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => pr.url && void window.rail.openExternal(pr.url)}
                            className="w-[26px] h-[26px] rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            title={t('common.openInGithub')}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>

                          {pr.state === 'MERGED' ? (
                            <span className="inline-flex items-center gap-1 h-[26px] px-2.5 rounded-full bg-[#8957E5]/14 text-[#8957E5] text-[length:var(--fs-xs)] font-semibold">
                              <GitMerge className="w-3 h-3" />
                              <span>{t('drawer.merged')}</span>
                            </span>
                          ) : pr.state === 'CLOSED' ? (
                            <span className="inline-flex items-center h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] text-[var(--text-muted)] text-[length:var(--fs-xs)] font-semibold">
                              {t('drawer.closed')}
                            </span>
                          ) : pr.isDraft ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleMarkReady(pr)}
                              className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-semibold disabled:opacity-50 transition-colors"
                            >
                              {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                              <span>{t('drawer.readyForReview')}</span>
                            </button>
                          ) : (
                            <div className="relative inline-flex items-center">
                              <button
                                type="button"
                                disabled={busy || hasConflict || !isPullRequestHeadOid(pr.headRefOid)}
                                onClick={() => void handleMerge(pr, method)}
                                className="inline-flex items-center gap-1.5 h-[26px] pl-2.5 pr-2 rounded-l-[6px] bg-[#2EA043] hover:bg-[#3FB950] shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] text-white text-[length:var(--fs-meta)] font-semibold disabled:opacity-45 transition-colors"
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
                                  setOpenMethodMenuPrId((cur) => (cur === pr.id ? null : pr.id))
                                }
                                className="inline-flex items-center justify-center w-[22px] h-[26px] rounded-r-[6px] border-l border-white/25 bg-[#2EA043] hover:bg-[#3FB950] text-white disabled:opacity-45 transition-colors"
                                aria-label="Merge method"
                              >
                                <ChevronDown className="w-3 h-3" />
                              </button>
                              {menuOpen && (
                                <div className="absolute right-0 top-full mt-1 w-32 rounded-[8px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] py-1 z-30">
                                  {(['MERGE', 'SQUASH', 'REBASE'] as PullRequestMergeMethod[]).map(
                                    (m) => (
                                      <button
                                        key={m}
                                        type="button"
                                        onClick={() => {
                                          setMergeMethodByPrId((prev) => ({
                                            ...prev,
                                            [pr.id]: m
                                          }))
                                          setOpenMethodMenuPrId(null)
                                        }}
                                        className={`w-full px-3 py-1.5 text-left text-[length:var(--fs-meta)] hover:bg-[var(--bg-hover)] ${
                                          method === m
                                            ? 'font-semibold text-[var(--text-primary)]'
                                            : 'text-[var(--text-secondary)]'
                                        }`}
                                      >
                                        {m === 'SQUASH'
                                          ? 'Squash & merge'
                                          : m === 'REBASE'
                                            ? 'Rebase & merge'
                                            : 'Merge commit'}
                                      </button>
                                    )
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {errMsg && (
                        <div className="pl-6 text-[length:var(--fs-xs)] text-red-500 break-words">
                          {errMsg}
                        </div>
                      )}

                      {expanded && pr.body.trim() && (
                        <div className="ml-6 pt-2 border-t border-[var(--border-subtle)] text-[length:var(--fs-ui)] leading-relaxed text-[var(--text-primary)]">
                          <MarkdownContent content={pr.body} />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  )
}
