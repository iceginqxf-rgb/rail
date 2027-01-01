import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  ExternalLink,
  GitPullRequest,
  Inbox,
  ListFilter,
  PanelRight,
  Plus,
  SlidersHorizontal,
  Star
} from 'lucide-react'
import { ProjectTabs } from './ProjectTabs'
import type { ProjectFieldOption, RailIssue, RailProject } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore, type NavMode } from '../store/useRailStore'
import { DisplayPopover } from './DisplayPopover'
import { FilterBar } from './FilterBar'
import { FilterMenu } from './FilterMenu'
import { ProjectIcon } from './ProjectIcon'

interface Props {
  project: RailProject | null
  activeNav: NavMode
  workspaceName?: string
  workspaceRoot?: string
  shared: boolean
  width: number
  compact: boolean
  canShowInspector?: boolean
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
}

export function ProjectHeader({
  project,
  activeNav,
  workspaceName, workspaceRoot, shared, width,
  compact,
  canShowInspector = true,
  issues,
  statusOptions,
  priorityOptions
}: Props) {
  const { t } = useI18n()
  const {
    activeTab, favorites,
    filters,
    filterMenuOpen,
    setFilterMenuOpen,
    showRightPanel,
    setShowRightPanel,
    openCreateIssueModal,
    toggleFavorite,
    projectIcons
  } = useRailStore(
    useShallow((s) => ({
      favorites: s.snapshot?.settings.favoriteProjectIds,
      activeTab: s.activeTab,
      filters: s.filters,
      filterMenuOpen: s.filterMenuOpen,
      setFilterMenuOpen: s.setFilterMenuOpen,
      showRightPanel: s.showRightPanel,
      setShowRightPanel: s.setShowRightPanel,
      openCreateIssueModal: s.openCreateIssueModal,
      toggleFavorite: s.toggleFavorite,
      projectIcons: s.projectIcons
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

  const isFavorited = project && favorites?.includes(project.id)
  const boardTasks = project && !shared && activeTab === 'tasks'
  const hasActiveFilter = filters.length > 0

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
                <ProjectIcon id={projectIcons[project.id]} size={14} className="text-[#E5A00D] shrink-0" />
                <span
                  className="inline-flex items-center px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)] truncate"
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
          ) : workspaceName ? (
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <ProjectIcon
                id={workspaceRoot ? projectIcons[workspaceRoot] : undefined}
                size={14}
                className="text-[#E5A00D] shrink-0"
              />
              <span className="font-semibold truncate text-[length:var(--fs-ui)]">{workspaceName}</span>
            </span>
          ) : activeNav === 'pull_requests' ? (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.pullRequests')}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Inbox className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.inbox')}</span>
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

          {boardTasks && <button
            onClick={() => openCreateIssueModal()}
            className={`inline-flex items-center justify-center rounded-full text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors ${
              compact ? 'w-[28px] h-[28px] px-0' : 'gap-1 h-[28px] px-3'
            }`}
            title={t('header.newIssueTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
            {width >= 860 && <span>{t('header.newIssueBtn')}</span>}
          </button>}
        </div>
      </div>

      {(project || workspaceName) && <div className="flex flex-wrap items-center justify-between px-3 pb-2 gap-1">
        <ProjectTabs width={width} />
        <div className="flex items-center gap-1 shrink-0">
          {boardTasks && (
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
                    width < 860 ? 'w-[28px] h-[28px] px-0' : 'gap-1.5 h-[28px] px-3'
                  } ${
                    displayOpen
                      ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                      : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                  title={compact ? t('header.displayCompactTooltip') : t('header.displayTooltip')}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  {width >= 860 && <span>{t('header.display')}</span>}
                </button>

                {displayOpen && <DisplayPopover onClose={() => setDisplayOpen(false)} />}
              </div>
            </>
          )}

          {((activeNav === 'project' && project) || (activeNav === 'local' && workspaceName)) && canShowInspector && (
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
      </div>}

      {boardTasks && (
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
