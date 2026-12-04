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

const DISPLAY_PROPERTY_CHIPS: Array<{ key: keyof DisplayProperties; label: string }> = [
  { key: 'id', label: 'ID' },
  { key: 'status', label: 'Status' },
  { key: 'priority', label: 'Priority' },
  { key: 'repo', label: 'Repo' },
  { key: 'comments', label: 'Comments' },
  { key: 'updated', label: 'Updated' },
  { key: 'amp', label: 'Agent' }
]

export function ProjectHeader({ project, activeNav, compact, canShowInspector = true }: Props) {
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
                title={isFavorited ? '取消收藏' : '收藏到 Favorites'}
              >
                <Star className={`w-3.5 h-3.5 ${isFavorited ? 'fill-[#E5A00D]' : ''}`} />
              </button>
            </>
          ) : activeNav === 'all_active' ? (
            <span className="inline-flex items-center gap-1.5 text-[var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Layers className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>所有活跃任务</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[var(--fs-ui)] font-medium text-[var(--text-primary)]">
              <Zap className="w-3.5 h-3.5 text-[var(--text-primary)]" />
              <span>进行中 / 待验收</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {project && (
            <button
              onClick={() => window.rail.openExternal(project.url)}
              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              title="在 GitHub 中打开 Project"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={() => openCreateIssueModal()}
            className={`inline-flex items-center justify-center rounded-full text-[var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] transition-colors ${
              compact ? 'w-[28px] h-[28px] px-0' : 'gap-1 h-[28px] px-3'
            }`}
            title="新建任务 (C)"
          >
            <Plus className="w-3.5 h-3.5" />
            {!compact && <span>New issue</span>}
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
                title="过滤任务"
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
                  title={compact ? 'Display 视图与显示设置' : 'Display 设置 (V 切换 List / Board)'}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  {!compact && <span>Display</span>}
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
                    <span>List</span>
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
                    <span>Board</span>
                  </button>
                </div>

                {/* Grouping & Ordering */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--text-secondary)]">Grouping</span>
                    <select
                      value={grouping}
                      onChange={(e) => setGrouping(e.target.value as GroupingMode)}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="status">Status</option>
                      <option value="priority">Priority</option>
                      <option value="repo">Repository</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[var(--text-secondary)]">Ordering</span>
                    <select
                      value={ordering}
                      onChange={(e) => setOrdering(e.target.value as OrderingMode)}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="priority">Priority</option>
                      <option value="updated">Updated</option>
                      <option value="number">Number</option>
                    </select>
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Toggles */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">Completed issues</span>
                    <select
                      value={showCompleted ? 'all' : 'hide'}
                      onChange={(e) => setShowCompleted(e.target.value === 'all')}
                      className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                    >
                      <option value="all">All</option>
                      <option value="hide">Hidden</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between h-[24px]">
                    <span className="text-[var(--text-secondary)]">Show sub-issues</span>
                    {renderToggle(showSubIssues, setShowSubIssues)}
                  </div>

                  {showSubIssues && (
                    <div className="flex items-center justify-between">
                      <span className="text-[var(--text-secondary)]">Nested sub-issues</span>
                      <select
                        value={nestedSubIssues}
                        onChange={(e) => setNestedSubIssues(e.target.value as NestedSubIssuesMode)}
                        className="w-[138px] h-[28px] px-2 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)]"
                      >
                        <option value="all">Show all</option>
                        <option value="matching">Show matching</option>
                      </select>
                    </div>
                  )}

                  <div className="flex items-center justify-between h-[24px]">
                    <span className="text-[var(--text-secondary)]">Show empty groups</span>
                    {renderToggle(showEmptyGroups, setShowEmptyGroups)}
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Display properties chips */}
                <div>
                  <div className="text-[11px] font-medium text-[var(--text-muted)] mb-2">
                    Display properties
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
                          {chip.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="my-2.5 border-t border-[var(--border-subtle)]" />

                {/* Compact Appearance section */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-secondary)]">Theme</span>
                    <div className="grid grid-cols-3 gap-1 bg-[var(--bg-surface)] p-0.5 rounded-md border border-[var(--border-subtle)] w-[166px]">
                      {(
                        [
                          { id: 'system', label: '自动' },
                          { id: 'light', label: '浅色' },
                          { id: 'dark', label: '深色' }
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
                    <span className="text-[var(--text-secondary)]">Size (⌘-/+)</span>
                    <div className="grid grid-cols-3 gap-1 bg-[var(--bg-surface)] p-0.5 rounded-md border border-[var(--border-subtle)] w-[166px]">
                      {(
                        [
                          { id: 'sm', label: '小' },
                          { id: 'md', label: '中' },
                          { id: 'lg', label: '大' }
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
              title="切换右侧 Properties 栏"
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
            placeholder="过滤任务标题、#编号或仓库名..."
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
              清除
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
