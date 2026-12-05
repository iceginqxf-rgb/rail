import { useEffect, useRef, useState } from 'react'
import {
  Box,
  ExternalLink,
  Kanban,
  Layers,
  LayoutList,
  ListFilter,
  PanelRight,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  X,
  Zap
} from 'lucide-react'
import type { FontSizePreference, RailProject, ThemePreference } from '../../../shared/types'
import { useI18n, type MessageKey } from '../i18n'
import {
  useRailStore,
  type DisplayProperties,
  type GroupingMode,
  type NavMode,
  type NestedSubIssuesMode,
  type OrderingMode
} from '../store/useRailStore'

interface Props {
  project: RailProject | null
  activeNav: NavMode
  compact: boolean
  canShowInspector?: boolean
}

const DISPLAY_PROPERTY_CHIPS: Array<{ key: keyof DisplayProperties; labelKey: MessageKey }> = [
  { key: 'id', labelKey: 'header.propId' },
  { key: 'status', labelKey: 'header.propStatus' },
  { key: 'priority', labelKey: 'header.propPriority' },
  { key: 'repo', labelKey: 'header.propRepo' },
  { key: 'comments', labelKey: 'header.propComments' },
  { key: 'updated', labelKey: 'header.propUpdated' },
  { key: 'amp', labelKey: 'header.propAgent' }
]

export function ProjectHeader({ project, activeNav, compact, canShowInspector = true }: Props) {
  const { t } = useI18n()
  const {
    snapshot,
    activeTab,
    setActiveTab,
    viewLayout,
    setViewLayout,
    grouping,
    setGrouping,
    ordering,
    setOrdering,
    showCompleted,
    setShowCompleted,
    showSubIssues,
    setShowSubIssues,
    nestedSubIssues,
    setNestedSubIssues,
    showEmptyGroups,
    setShowEmptyGroups,
    displayProperties,
    toggleDisplayProperty,
    searchQuery,
    setSearchQuery,
    statusFilter,
    setStatusFilter,
    priorityFilter,
    setPriorityFilter,
    showRightPanel,
    setShowRightPanel,
    openCreateIssueModal,
    toggleFavorite,
    setTheme,
    setFontSize
  } = useRailStore()

  const [displayOpen, setDisplayOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const displayRef = useRef<HTMLDivElement>(null)
  const filterInputRef = useRef<HTMLInputElement>(null)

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

  useEffect(() => {
    if (filterOpen) {
      setTimeout(() => filterInputRef.current?.focus(), 0)
    }
  }, [filterOpen])

  const favorites = snapshot?.settings.favoriteProjectIds ?? []
  const isFavorited = project ? favorites.includes(project.id) : false
  const theme = snapshot?.settings.theme ?? 'system'
  const fontSize = snapshot?.settings.fontSize ?? 'md'
  const hasActiveFilter = Boolean(searchQuery.trim() || statusFilter || priorityFilter)

  const renderToggle = (checked: boolean, onChange: (next: boolean) => void) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
      }`}
    >
      <span
        className={`inline-block h-[14px] w-[14px] rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-[16px]' : 'translate-x-[2px]'
        }`}
      />
    </button>
  )

  return (
    <header className="shrink-0 bg-[var(--bg-canvas)] select-none z-20">
      {/* Tier 1: Breadcrumb + primary actions */}
      <div
        className={`h-[46px] flex items-center justify-between border-b border-[var(--border-subtle)] ${
          compact ? 'px-3 gap-2' : 'px-5 gap-3'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {activeNav === 'project' && project ? (
            <>
              {!compact && (
                <>
                  <span className="text-[var(--fs-ui)] text-[var(--text-muted)] shrink-0">
                    Projects
                  </span>
                  <span className="text-[var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">›</span>
                </>
              )}
              <span className="inline-flex items-center gap-1.5 min-w-0">
                <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
                <span
                  className="inline-flex items-center px-1.5 py-[1px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[var(--fs-ui)] font-medium text-[var(--text-primary)] truncate"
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
            <span className="inline-flex items-center gap-1.5 text-[var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Layers className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>{t('sidebar.allActive')}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[var(--fs-ui)] font-medium text-[var(--text-primary)]">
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
            className={`inline-flex items-center justify-center rounded-full text-[var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors ${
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
        className={`h-[44px] flex items-center justify-between border-b border-[var(--border-subtle)] relative ${
          compact ? 'px-3 gap-1.5' : 'px-5 gap-2'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {activeNav === 'project' && project ? (
            <>
              <button
                onClick={() => setActiveTab('overview')}
                className={`h-[28px] rounded-full text-[var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'overview'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                Overview
              </button>
              <button
                onClick={() => setActiveTab('activity')}
                className={`h-[28px] rounded-full text-[var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'activity'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                Activity
              </button>
              <button
                onClick={() => setActiveTab('issues')}
                className={`h-[28px] rounded-full text-[var(--fs-ui)] font-medium transition-colors ${
                  compact ? 'px-2.5' : 'px-3'
                } ${
                  activeTab === 'issues'
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                Issues
              </button>
            </>
          ) : (
            <span className="inline-flex items-center h-[28px] px-3 rounded-full text-[var(--fs-ui)] bg-[var(--bg-active-nav)] text-[var(--text-primary)] font-medium">
              Issues
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {/* Quick filter toggle & Display popover (only on Issues view) */}
          {(activeTab === 'issues' || activeNav !== 'project') && (
            <>
              <button
                onClick={() => setFilterOpen((o) => !o)}
                className={`relative inline-flex items-center justify-center w-[28px] h-[28px] rounded-full text-[var(--fs-ui)] font-medium transition-colors ${
                  filterOpen || hasActiveFilter
                    ? 'bg-[var(--bg-active-nav)] border border-transparent text-[var(--text-primary)]'
                    : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                }`}
                title={t('header.filterIssues')}
              >
                <ListFilter className="w-3.5 h-3.5" />
                {hasActiveFilter && (
                  <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-[var(--accent)]" />
                )}
              </button>

              {/* Display popover trigger */}
              <div className="relative" ref={displayRef}>
                <button
                  onClick={() => setDisplayOpen((o) => !o)}
                  className={`inline-flex items-center justify-center rounded-full text-[var(--fs-ui)] font-medium transition-colors ${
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

            {displayOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-[312px] max-w-[calc(100vw-24px)] rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-3 z-50 text-[12px]">
                {/* List | Board 2-column switcher */}
                <div className="grid grid-cols-2 gap-1.5 mb-3">
                  <button
                    onClick={() => {
                      setViewLayout('list')
                      if (activeTab === 'overview' || activeTab === 'activity') {
                        setActiveTab('issues')
                      }
                    }}
                    className={`flex items-center justify-center gap-1.5 h-[32px] rounded-[7px] text-[12.5px] font-medium border transition-colors ${
                      viewLayout === 'list'
                        ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <LayoutList className="w-3.5 h-3.5" />
                    <span>{t('header.list')}</span>
                  </button>
                  <button
                    onClick={() => {
                      setViewLayout('board')
                      if (activeTab === 'overview') setActiveTab('issues')
                    }}
                    className={`flex items-center justify-center gap-1.5 h-[32px] rounded-[7px] text-[12.5px] font-medium border transition-colors ${
                      viewLayout === 'board'
                        ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <Kanban className="w-3.5 h-3.5" />
                    <span>{t('header.board')}</span>
                  </button>
                </div>

                {/* Grouping & Ordering */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--text-secondary)]">{t('header.grouping')}</span>
                    <select
                      value={grouping}
                      onChange={(e) => setGrouping(e.target.value as GroupingMode)}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="status">{t('header.groupStatus')}</option>
                      <option value="priority">{t('header.groupPriority')}</option>
                      <option value="repo">{t('header.groupRepo')}</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--text-secondary)]">{t('header.ordering')}</span>
                    <select
                      value={ordering}
                      onChange={(e) => setOrdering(e.target.value as OrderingMode)}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="priority">{t('header.orderPriority')}</option>
                      <option value="updated">{t('header.orderUpdated')}</option>
                      <option value="number">{t('header.orderNumber')}</option>
                    </select>
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Toggles */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">{t('header.showCompleted')}</span>
                    <select
                      value={showCompleted ? 'all' : 'hide'}
                      onChange={(e) => setShowCompleted(e.target.value === 'all')}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="all">{t('header.completedAll')}</option>
                      <option value="hide">{t('header.completedHidden')}</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between h-[24px]">
                    <span className="text-[var(--text-secondary)]">{t('header.showSubIssues')}</span>
                    {renderToggle(showSubIssues, setShowSubIssues)}
                  </div>

                  {showSubIssues && (
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">{t('header.nestedSubIssues')}</span>
                      <select
                        value={nestedSubIssues}
                        onChange={(e) => setNestedSubIssues(e.target.value as NestedSubIssuesMode)}
                        className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                      >
                        <option value="all">{t('header.nestedAll')}</option>
                        <option value="matching">{t('header.nestedMatching')}</option>
                      </select>
                    </div>
                  )}

                  <div className="flex items-center justify-between h-[24px]">
                    <span className="text-[var(--text-secondary)]">{t('header.showEmptyGroups')}</span>
                    {renderToggle(showEmptyGroups, setShowEmptyGroups)}
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Display properties chips */}
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-2">
                    {t('header.displayProperties')}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DISPLAY_PROPERTY_CHIPS.map((chip) => {
                      const active = displayProperties[chip.key]
                      return (
                        <button
                          key={chip.key}
                          onClick={() => toggleDisplayProperty(chip.key)}
                          className={`px-2 py-1 rounded-[6px] text-[11.5px] font-medium border transition-colors ${
                            active
                              ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                              : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {t(chip.labelKey)}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Compact Appearance section */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">{t('header.themeLabel')}</span>
                    <div className="grid grid-cols-3 gap-1 bg-[var(--bg-surface)] p-0.5 rounded-md border border-[var(--border-subtle)] w-[166px]">
                      {(
                        [
                          { id: 'system', label: t('header.themeAuto') },
                          { id: 'light', label: t('header.themeLight') },
                          { id: 'dark', label: t('header.themeDark') }
                        ] as { id: ThemePreference; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setTheme(opt.id)}
                          className={`py-0.5 rounded text-[11px] font-medium transition-colors ${
                            theme === opt.id
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">{t('header.fontLabel')} (⌘-/+)</span>
                    <div className="grid grid-cols-3 gap-1 bg-[var(--bg-surface)] p-0.5 rounded-md border border-[var(--border-subtle)] w-[166px]">
                      {(
                        [
                          { id: 'sm', label: t('header.fontSm') },
                          { id: 'md', label: t('header.fontMd') },
                          { id: 'lg', label: t('header.fontLg') }
                        ] as { id: FontSizePreference; label: string }[]
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          onClick={() => void setFontSize(opt.id)}
                          className={`py-0.5 rounded text-[11px] font-medium transition-colors ${
                            fontSize === opt.id
                              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )}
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

      {/* Expandable clean filter bar */}
      {(filterOpen || hasActiveFilter) && (activeTab === 'issues' || activeNav !== 'project') && (
        <div className="h-[36px] px-4 flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/55">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <input
            ref={filterInputRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('header.filterPlaceholder')}
            className="flex-1 min-w-0 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          {statusFilter && (
            <button
              onClick={() => setStatusFilter(null)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>Status: {statusFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {priorityFilter && (
            <button
              onClick={() => setPriorityFilter(null)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <span>Priority: {priorityFilter}</span>
              <X className="w-3 h-3" />
            </button>
          )}
          {hasActiveFilter && (
            <button
              onClick={() => {
                setSearchQuery('')
                setStatusFilter(null)
                setPriorityFilter(null)
              }}
              className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
            >
              {t('common.clear')}
            </button>
          )}
          {filterOpen && !hasActiveFilter && (
            <button
              onClick={() => setFilterOpen(false)}
              className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </header>
  )
}
