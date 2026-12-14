import { useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  Box,
  ExternalLink,
  GitPullRequest,
  Layers,
  ListFilter,
  PanelRight,
  Plus,
  SlidersHorizontal,
  Star,
  Zap
} from 'lucide-react'
import { buildIssueRepoNumberLookup, resolvePrLinkedIssues } from '../../../shared/helpers'
import type { ProjectFieldOption, RailIssue, RailProject } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore, type NavMode } from '../store/useRailStore'
import { DisplayPopover } from './DisplayPopover'
import { FilterBar } from './FilterBar'
import { FilterMenu } from './FilterMenu'

interface Props {
  project: RailProject | null
  activeNav: NavMode
  compact: boolean
  canShowInspector?: boolean
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
}

export function ProjectHeader({
  project,
  activeNav,
  compact,
  canShowInspector = true,
  issues,
  statusOptions,
  priorityOptions
}: Props) {
  const { t } = useI18n()
  const {
    snapshot,
    activeTab,
    setActiveTab,
    filters,
    filterMenuOpen,
    setFilterMenuOpen,
    showRightPanel,
    setShowRightPanel,
    openCreateIssueModal,
    toggleFavorite
  } = useRailStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      activeTab: s.activeTab,
      setActiveTab: s.setActiveTab,
      filters: s.filters,
      filterMenuOpen: s.filterMenuOpen,
      setFilterMenuOpen: s.setFilterMenuOpen,
      showRightPanel: s.showRightPanel,
      setShowRightPanel: s.setShowRightPanel,
      openCreateIssueModal: s.openCreateIssueModal,
      toggleFavorite: s.toggleFavorite
    }))
  )

  const [displayOpen, setDisplayOpen] = useState(false)
  const displayRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!displayOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (displayRef.current && !displayRef.current.contains(e.target as Node)) {
        setDisplayOpen(false)
      }
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDisplayOpen(false)
    }
    window.addEventListener('mousedown', handleClickOutside)
    window.addEventListener('keydown', handleEsc)
    return () => {
      window.removeEventListener('mousedown', handleClickOutside)
      window.removeEventListener('keydown', handleEsc)
    }
  }, [displayOpen])

  const favorites = snapshot?.settings.favoriteProjectIds ?? []
  const isFavorited = project ? favorites.includes(project.id) : false
  const hasActiveFilter = filters.length > 0

  const pullRequests = snapshot?.pullRequests
  const { projectOpenPrCount, globalOpenPrCount } = useMemo(() => {
    const prs = pullRequests ?? []
    const projectRepos = new Set<string>()
    if (project?.defaultRepoNameWithOwner) projectRepos.add(project.defaultRepoNameWithOwner)
    const projectIssueIds = new Set<string>()
    for (const iss of issues) {
      projectIssueIds.add(iss.issueId)
      if (iss.repoNameWithOwner) projectRepos.add(iss.repoNameWithOwner)
    }
    const issueLookup = buildIssueRepoNumberLookup(issues)
    let projectOpen = 0
    let globalOpen = 0
    for (const pr of prs) {
      if (pr.state !== 'OPEN') continue
      globalOpen += 1
      if (
        projectRepos.has(pr.repoNameWithOwner) ||
        resolvePrLinkedIssues(pr, issues, issueLookup).some((ci) => projectIssueIds.has(ci.id))
      ) {
        projectOpen += 1
      }
    }
    return { projectOpenPrCount: projectOpen, globalOpenPrCount: globalOpen }
  }, [pullRequests, project?.defaultRepoNameWithOwner, issues])

  return (
    <header className="shrink-0 bg-[var(--bg-canvas)] select-none z-20">
      {/* Tier 1: Breadcrumb + primary actions */}
      <div
        className={`h-[40px] pt-1 flex items-center justify-between ${
          compact ? 'px-3 gap-2' : 'px-5 gap-3'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {activeNav === 'project' && project ? (
            <>
              {!compact && (
                <>
                  <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-muted)] shrink-0">
                    {t('sidebar.projects')}
                  </span>
                  <span className="text-[length:var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">›</span>
                </>
              )}
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
                <span
                  className="inline-flex items-center px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] truncate"
                  title={`${project.accountLogin} · ${project.title}`}
                >
                  {project.title}
                </span>
              </span>
              <button
                onClick={() => void toggleFavorite(project.id)}
                className={`p-1 rounded-md transition-colors shrink-0 ${
                  isFavorited
                    ? 'text-[#E5A00D]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title={isFavorited ? t('header.unfavorite') : t('header.favorite')}
              >
                <Star className={`w-3.5 h-3.5 ${isFavorited ? 'fill-[#E5A00D]' : ''}`} />
              </button>
            </>
          ) : activeNav === 'all_active' ? (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Layers className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.allActive')}</span>
            </span>
          ) : activeNav === 'pull_requests' ? (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.pullRequests')}</span>
              <span className="px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums">
                {globalOpenPrCount}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Zap className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.inProgressReview')}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {project && (
            <button
              onClick={() => window.rail.openExternal(project.url)}
              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              title={t('header.openProjectInGithub')}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={() => openCreateIssueModal()}
            className={`inline-flex items-center justify-center rounded-full text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors ${
              compact ? 'w-[28px] h-[28px] px-0' : 'gap-1 h-[28px] px-3'
            }`}
            title={t('header.newIssueTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
            {!compact && <span>{t('header.newIssueBtn')}</span>}
          </button>
        </div>
      </div>

      {/* Tier 2: Overview | Activity | Issues pill tabs + Filter / Display / Inspector */}
      <div
        className={`h-[40px] pb-1 flex items-center justify-between relative ${
          compact ? 'px-3 gap-1.5' : 'px-5 gap-2'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {activeNav === 'project' && project ? (
            <>
              <button
                onClick={() => setActiveTab('overview')}
                className={`h-[28px] rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'overview'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {t('header.overview')}
              </button>
              <button
                onClick={() => setActiveTab('activity')}
                className={`h-[28px] rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'activity'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {t('header.activity')}
              </button>
              <button
                onClick={() => setActiveTab('issues')}
                className={`h-[28px] rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'issues'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {t('header.issues')}
              </button>
              <button
                onClick={() => setActiveTab('prs')}
                className={`inline-flex items-center gap-1.5 h-[28px] rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'prs'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                <span>{t('header.prs')}</span>
                {projectOpenPrCount > 0 && (
                  <span className="px-1.5 py-[1px] rounded-full bg-[var(--bg-surface)] text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums">
                    {projectOpenPrCount}
                  </span>
                )}
              </button>
            </>
          ) : activeNav === 'pull_requests' ? (
            <span className="inline-flex items-center gap-1.5 h-[28px] px-3 rounded-full text-[length:var(--fs-ui)] bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium">
              <span>{t('header.reviewQueue')}</span>
            </span>
          ) : (
            <span className="inline-flex items-center h-[28px] px-3 rounded-full text-[length:var(--fs-ui)] bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium">
              {t('header.issues')}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Structured Filter menu & Display popover (only on Issues view) */}
          {activeNav !== 'pull_requests' && (activeTab === 'issues' || activeNav !== 'project') && (
            <>
              <div className="relative">
                <button
                  onClick={() => {
                    setDisplayOpen(false)
                    setFilterMenuOpen(!filterMenuOpen)
                  }}
                  className={`relative inline-flex items-center justify-center w-[28px] h-[28px] rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                    filterMenuOpen || hasActiveFilter
                      ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                      : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                  title={`${t('header.filterIssues')} (F)`}
                >
                  <ListFilter className="w-3.5 h-3.5" />
                  {hasActiveFilter && (
                    <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                  )}
                </button>

                {filterMenuOpen && (
                  <FilterMenu
                    issues={issues}
                    statusOptions={statusOptions}
                    priorityOptions={priorityOptions}
                    anchorClassName="right-0 top-full mt-1.5"
                    onClose={() => setFilterMenuOpen(false)}
                  />
                )}
              </div>

              {/* Display popover trigger */}
              <div className="relative" ref={displayRef}>
                <button
                  onClick={() => {
                    setFilterMenuOpen(false)
                    setDisplayOpen((o) => !o)
                  }}
                  className={`inline-flex items-center justify-center rounded-full text-[length:var(--fs-ui)] font-medium transition-colors ${
                    compact ? 'w-[28px] h-[28px] px-0' : 'gap-1.5 h-[28px] px-3'
                  } ${
                    displayOpen
                      ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                      : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                  title={compact ? t('header.displayCompactTooltip') : t('header.displayTooltip')}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  {!compact && <span>{t('header.display')}</span>}
                </button>

                {displayOpen && <DisplayPopover onClose={() => setDisplayOpen(false)} />}
              </div>
            </>
          )}

          {activeNav === 'project' && project && canShowInspector && (
            <button
              onClick={() => setShowRightPanel(!showRightPanel)}
              className={`inline-flex items-center justify-center w-[28px] h-[28px] rounded-full transition-colors ${
                showRightPanel
                  ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                  : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={t('header.toggleRightPanel')}
            >
              <PanelRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Linear-style structured active Filter Pills Bar */}
      {activeNav !== 'pull_requests' && (activeTab === 'issues' || activeNav !== 'project') && (
        <FilterBar
          issues={issues}
          statusOptions={statusOptions}
          priorityOptions={priorityOptions}
        />
      )}

      <div className="rail-hairline-divider" />
    </header>
  )
}
