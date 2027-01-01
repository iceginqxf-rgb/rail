import React, { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Check, PanelLeft, RefreshCw } from 'lucide-react'
import { AccountAvatar } from './components/AccountAvatar'
import { workspaceForBoard } from '../../shared/project-navigation'
import { localWorkspaceProject } from '../../shared/project-views'
import { ConnectRepository, GlobalInboxView, WorkstreamViews } from './components/WorkstreamViews'
import { applyIssueFilters } from '../../shared/issue-filters'
import type { FontSizePreference, ProjectField, RepoSummary } from '../../shared/types'
import { CommandPalette } from './components/CommandPalette'
import { CreateIssueModal } from './components/CreateIssueModal'
import { CreateProjectModal } from './components/CreateProjectModal'
import { DispatchAgentModal } from './components/DispatchAgentModal'
import { FilterBar } from './components/FilterBar'
import { DockPopover } from './components/DockPopover'
import { IssueBoardView } from './components/IssueBoardView'
import { IssueDetailDrawer } from './components/IssueDetailDrawer'
import { IssueListView } from './components/IssueListView'
import { ProjectHeader } from './components/ProjectHeader'
import { ProjectActivity } from './components/ProjectActivity'
import { ProjectOverview } from './components/ProjectOverview'
import { ProjectPropertiesPanel } from './components/ProjectPropertiesPanel'
import { LastUpdated } from './components/LastUpdated'
import { RateLimitNotice } from './components/RateLimitNotice'
import { StuckWritesNotice } from './components/StuckWritesNotice'
import { PullRequestListView } from './components/PullRequestListView'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'
import { useI18n } from './i18n'
import { useRailStore } from './store/useRailStore'

const FONT_STEPS: FontSizePreference[] = ['sm', 'md', 'lg']
const EMPTY_FIELDS: ProjectField[] = []
const EMPTY_REPOS: RepoSummary[] = []

export function App(): React.ReactElement {
  const {
    snapshot,
    activeNav,
    selectedProjectId,
    localRoot,
    localBoardId,
    workspaces,
    refreshLocal,
    selectedIssueItemId,
    activeTab,
    viewLayout,
    showRightPanel,
    filters,
    completedWindow,
    filterMenuOpen,
    createIssueOpen,
    createProjectOpen,
    settingsOpen,
    commandPaletteOpen,
    init,
    setSnapshot,
    initDock,
    setDockState,
    refreshCurrentView,
    setActiveTab,
    setViewLayout,
    setFilterMenuOpen,
    selectIssue,
    openCreateIssueModal,
    setCommandPaletteOpen,
    setFontSize,
    refreshWorktreeStatuses,
    showToast,
    toastMessage,
    toastTone,
    loadProjectIcons,
    loadOsIdentity
  } = useRailStore(
    useShallow((s) => ({
      snapshot: s.snapshot,
      activeNav: s.activeNav,
      selectedProjectId: s.selectedProjectId,
      localRoot: s.localRoot,
      localBoardId: s.localBoardId,
      workspaces: s.workspaces,
      refreshLocal: s.refreshLocal,
      selectedIssueItemId: s.selectedIssueItemId,
      activeTab: s.activeTab,
      viewLayout: s.viewLayout,
      showRightPanel: s.showRightPanel,
      filters: s.filters,
      completedWindow: s.completedWindow,
      filterMenuOpen: s.filterMenuOpen,
      createIssueOpen: s.createIssueOpen,
      createProjectOpen: s.createProjectOpen,
      settingsOpen: s.settingsOpen,
      commandPaletteOpen: s.commandPaletteOpen,
      init: s.init,
      setSnapshot: s.setSnapshot,
      initDock: s.initDock,
      setDockState: s.setDockState,
      refreshCurrentView: s.refreshCurrentView,
      setActiveTab: s.setActiveTab,
      setViewLayout: s.setViewLayout,
      setFilterMenuOpen: s.setFilterMenuOpen,
      selectIssue: s.selectIssue,
      openCreateIssueModal: s.openCreateIssueModal,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setFontSize: s.setFontSize,
      refreshWorktreeStatuses: s.refreshWorktreeStatuses,
      showToast: s.showToast,
      toastMessage: s.toastMessage,
      toastTone: s.toastTone,
      loadProjectIcons: s.loadProjectIcons,
      loadOsIdentity: s.loadOsIdentity
    }))
  )

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)
  const compact = windowWidth < 680

  useEffect(() => {
    const unsubscribeLocal = window.rail.workstream.onUpdated(event => {
      if (event.scope === 'global_inbox') void refreshLocal()
    })
    window.addEventListener('focus', refreshLocal)
    void init()
    void initDock()
    void loadProjectIcons()
    void loadOsIdentity()
    const unsubscribeSync = window.rail.onSyncUpdated((nextSnap) => {
      setSnapshot(nextSnap)
    })
    const unsubscribeDock = window.rail.onDockUpdated((nextDock) => {
      setDockState(nextDock)
    })
    return () => {
      window.removeEventListener('focus', refreshLocal)
      unsubscribeLocal()
      unsubscribeSync()
      unsubscribeDock()
    }
  }, [init, initDock, setSnapshot, setDockState, refreshLocal, loadProjectIcons, loadOsIdentity])

  // Rail only looks for changes while its window can be seen
  useEffect(() => {
    const report = (): void => window.rail.setWindowVisible(document.visibilityState === 'visible')
    report()
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [])

  // Apply resolved Light/Dark theme, font size, and language to <html>
  const { resolvedLanguage, t } = useI18n()

  useEffect(() => {
    return window.rail.onWorktreesAutoCleaned((nums) => {
      if (nums.length === 0) return
      const issues = nums.map((n) => `#${n}`).join(', ')
      showToast(t('toast.worktreesAutoCleaned', { count: nums.length, issues }))
      void refreshWorktreeStatuses()
    })
  }, [refreshWorktreeStatuses, showToast, t])
  const resolvedTheme = snapshot?.settings.resolvedTheme ?? 'dark'
  const fontSize = snapshot?.settings.fontSize ?? 'md'

  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark')
  }, [resolvedTheme])

  useEffect(() => {
    document.documentElement.dataset.fontSize = fontSize
  }, [fontSize])

  useEffect(() => {
    document.documentElement.lang = resolvedLanguage
  }, [resolvedLanguage])

  // Scheme 1: reveal delicate scrollbars only while actively scrolling
  useEffect(() => {
    const timers = new Map<HTMLElement, number>()
    const onScroll = (event: Event): void => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      target.classList.add('is-scrolling')
      const prevTimer = timers.get(target)
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer)
      }
      const nextTimer = window.setTimeout(() => {
        timers.delete(target)
        target.classList.remove('is-scrolling')
      }, 800)
      timers.set(target, nextTimer)
    }

    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId)
      }
      timers.clear()
    }
  }, [])

  useEffect(() => {
    const onResize = (): void => {
      const w = window.innerWidth
      setWindowWidth(w)
      if (w < 680) {
        setSidebarCollapsed(true)
      }
    }
    window.addEventListener('resize', onResize)
    onResize()
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const project = useMemo(
    () =>
      activeNav === 'project'
        ? snapshot?.projects.find((p) => p.id === selectedProjectId) ?? null
        : null,
    [snapshot, selectedProjectId, activeNav]
  )

  const workspace = activeNav === 'local'
    ? workspaces.find(w => w.workspaceRoot === localRoot)
    : project && snapshot ? workspaceForBoard(project, snapshot.repoLocalPaths, workspaces) : undefined
  const activeProject = useMemo(
    () => project ?? (workspace
      ? localWorkspaceProject(workspace, snapshot?.projects ?? [], snapshot?.accounts ?? [])
      : null),
    [project, workspace, snapshot?.projects, snapshot?.accounts]
  )
  const boardKeys = activeNav === 'project' && !workspace

  // Linear-style global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement | null
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandPaletteOpen(true)
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        // Holding the keys down is one press.
        if (!e.repeat) void refreshCurrentView()
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setSidebarCollapsed((c) => !c)
        return
      }

      if ((e.metaKey || e.ctrlKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault()
        const idx = FONT_STEPS.indexOf(fontSize)
        if (idx < FONT_STEPS.length - 1) void setFontSize(FONT_STEPS[idx + 1])
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === '-') {
        e.preventDefault()
        const idx = FONT_STEPS.indexOf(fontSize)
        if (idx > 0) void setFontSize(FONT_STEPS[idx - 1])
        return
      }

      if ((e.metaKey || e.ctrlKey) && e.key === '0') {
        e.preventDefault()
        void setFontSize('md')
        return
      }

      if (e.key === 'Escape') {
        if (compact && !sidebarCollapsed) {
          setSidebarCollapsed(true)
          return
        }
        if (selectedIssueItemId) selectIssue(null)
        return
      }

      if (isInput || !boardKeys) return

      if (e.key.toLowerCase() === 'c' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        openCreateIssueModal()
      } else if (
        e.key.toLowerCase() === 'v' &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault()
        setViewLayout(viewLayout === 'board' ? 'list' : 'board')
        setActiveTab('tasks')
      } else if (
        e.key.toLowerCase() === 'f' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !selectedIssueItemId &&
        !createIssueOpen &&
        !createProjectOpen &&
        !settingsOpen &&
        !commandPaletteOpen &&
        activeTab === 'tasks'
      ) {
        e.preventDefault()
        setFilterMenuOpen(!filterMenuOpen)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    boardKeys,
    activeTab,
    commandPaletteOpen,
    compact,
    createIssueOpen,
    createProjectOpen,
    filterMenuOpen,
    fontSize,
    openCreateIssueModal,
    selectIssue,
    selectedIssueItemId,
    setActiveTab,
    setCommandPaletteOpen,
    setFilterMenuOpen,
    setFontSize,
    setViewLayout,
    settingsOpen,
    sidebarCollapsed,
    refreshCurrentView,
    viewLayout
  ])

  const projectFields = useMemo(
    () => snapshot?.fields.filter((f) => f.projectId === project?.id) ?? [],
    [snapshot, project?.id]
  )

  const statusOptions = useMemo(() => {
    const field = projectFields.find((f) => f.id === project?.statusFieldId)
    if (field && field.options.length > 0) return field.options
    return [
      { id: 'in_progress', name: 'In Progress' },
      { id: 'in_review', name: 'In Review' },
      { id: 'todo', name: 'Todo' },
      { id: 'backlog', name: 'Backlog' },
      { id: 'done', name: 'Done' },
      { id: 'canceled', name: 'Canceled' }
    ]
  }, [projectFields, project?.statusFieldId])

  const priorityOptions = useMemo(() => {
    const field = projectFields.find((f) => f.id === project?.priorityFieldId)
    return field?.options ?? []
  }, [projectFields, project?.priorityFieldId])

  const baseIssues = useMemo(() => {
    const all = snapshot?.issues ?? []
    return project ? all.filter((i) => i.projectId === project.id) : []
  }, [snapshot?.issues, activeNav, project])

  const { matched: filteredIssues, hiddenByFiltersCount } = useMemo(
    () => applyIssueFilters(baseIssues, filters, completedWindow, activeNav === 'project'),
    [baseIssues, filters, completedWindow, activeNav]
  )

  const selectedIssue = useMemo(
    () => (snapshot?.issues ?? []).find((i) => i.projectItemId === selectedIssueItemId) ?? null,
    [snapshot?.issues, selectedIssueItemId]
  )

  const selectedIssueProject = useMemo(
    () =>
      selectedIssue
        ? snapshot?.projects.find((p) => p.id === selectedIssue.projectId) ?? project
        : project,
    [selectedIssue, snapshot?.projects, project]
  )

  const showPropertiesInspector =
    (activeNav === 'project' || activeNav === 'local') &&
    Boolean(activeProject) &&
    showRightPanel &&
    !selectedIssue &&
    windowWidth >= 1020

  const activeAccount = useMemo(() => {
    const accounts = snapshot?.accounts ?? []
    if (project) {
      return accounts.find((a) => a.login === project.accountLogin) ?? null
    }
    return null
  }, [snapshot?.accounts, project])

  const syncing = snapshot?.syncStatus.syncing ?? false

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg-shell)] text-[var(--text-primary)] overflow-hidden">
      {/* 1:1 Linear top window chrome + aligned account bar */}
      <div className="h-[40px] shrink-0 flex items-center drag-region select-none">
        <div
          className={`flex items-center shrink-0 no-drag ${
            compact || sidebarCollapsed ? 'pl-[76px] pr-1.5' : 'w-[250px] pl-[78px] pr-2'
          }`}
        >
          <button
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('app.toggleSidebarTooltip')}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
        </div>

        <div
          className={`flex-1 min-w-0 flex items-center justify-between gap-1.5 ${
            compact ? 'pr-2.5' : 'pr-3'
          }`}
        >
          <div className="flex items-center min-w-0 flex-1 overflow-hidden no-drag">
            {activeAccount && (
              <div
                className={`inline-flex items-center gap-2 h-[26px] px-1 rounded-md text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] min-w-0 ${
                  compact ? 'max-w-full' : 'max-w-[240px]'
                }`}
              >
                <AccountAvatar login={activeAccount.login} avatarUrl={activeAccount.avatarUrl} />
                <span className="truncate">{activeAccount.login}</span>
              </div>
            )}
          </div>

          {/* Notices grow to the left, so Attach and Sync stay where they are */}
          <div className="flex items-center gap-1 min-w-0 no-drag">
            <StuckWritesNotice compact={windowWidth < 760} />
            <RateLimitNotice compact={windowWidth < 760} activeLogin={activeAccount?.login ?? null} />
            <DockPopover compact={compact} />
            {activeNav !== 'pull_requests' && <button
              type="button"
              disabled={syncing}
              aria-busy={syncing}
              onClick={() => void refreshCurrentView()}
              className="inline-flex items-center gap-1.5 h-[26px] px-2 rounded-md text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-60 transition-colors shrink-0"
              title={t('app.syncTooltip')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-[var(--accent)]' : ''}`} />
              {!compact && <span>{t('common.sync')}</span>}
            </button>}
            {!compact && project && <LastUpdated />}
          </div>
        </div>
      </div>

      {/* Main workspace body */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {compact ? (
          !sidebarCollapsed && (
            <>
              <div
                className="absolute inset-0 z-30 bg-black/25 dark:bg-black/45 backdrop-blur-[1px]"
                onClick={() => setSidebarCollapsed(true)}
              />
              <Sidebar
                collapsed={false}
                overlay
                onClose={() => setSidebarCollapsed(true)}
              />
            </>
          )
        ) : (
          <Sidebar collapsed={sidebarCollapsed} />
        )}

        {/* Inset rounded Linear canvas */}
        <main
          className={`flex-1 min-w-0 flex flex-col bg-[var(--bg-canvas)] relative overflow-hidden ${
            compact
              ? 'border-t border-[var(--border-subtle)]'
              : 'mr-2.5 mb-2.5 rounded-[10px] shadow-[var(--shadow-canvas)]'
          }`}
        >
          {selectedIssue && selectedIssueProject ? (
            <IssueDetailDrawer
              issue={selectedIssue}
              project={selectedIssueProject}
              allProjectIssues={baseIssues}
              allViewIssues={filteredIssues}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              compact={compact}
            />
          ) : (
            <>
              <ProjectHeader
                project={project}
                activeNav={activeNav}
                workspaceName={workspace?.name}
                workspaceRoot={workspace?.workspaceRoot}
                shared={Boolean(workspace)}
                width={windowWidth - (sidebarCollapsed || compact ? 0 : 250)}
                compact={compact}
                canShowInspector={windowWidth >= 1020}
                issues={baseIssues}
                statusOptions={statusOptions}
                priorityOptions={priorityOptions}
              />

              <div className="flex-1 min-h-0 flex overflow-hidden relative">
                <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                  {activeNav === 'inbox' ? (
                    <GlobalInboxView />
                  ) : activeNav === 'pull_requests' ? (
                    <PullRequestListView mode="global" compact={compact} />
                  ) : activeProject && activeTab === 'overview' ? (
                    <ProjectOverview
                      project={activeProject}
                      workspace={workspace ?? null}
                      issues={baseIssues}
                      compact={compact}
                      boardId={project?.id ?? localBoardId}
                      githubProjectId={project?.id ?? null}
                    />
                  ) : activeProject && activeTab === 'activity' ? (
                    <ProjectActivity
                      project={activeProject}
                      workspace={workspace ?? null}
                      issues={baseIssues}
                      statusOptions={statusOptions}
                      compact={compact}
                      boardId={project?.id ?? localBoardId}
                    />
                  ) : workspace ? (
                    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
                      {activeTab === 'tasks' && filters.length > 0 && project && baseIssues.length > 0 ? (
                        <>
                          <div className="shrink-0 px-3 pt-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                            <FilterBar
                              issues={baseIssues}
                              statusOptions={statusOptions}
                              priorityOptions={priorityOptions}
                            />
                          </div>
                          <IssueListView
                            project={project}
                            issues={filteredIssues}
                            fields={snapshot?.fields ?? EMPTY_FIELDS}
                            statusOptions={statusOptions}
                            priorityOptions={priorityOptions}
                            hiddenByFiltersCount={hiddenByFiltersCount}
                          />
                        </>
                      ) : (
                        <>
                          {activeTab === 'tasks' && filters.length > 0 && (
                            <div className="shrink-0 px-3 pt-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                              <FilterBar
                                issues={baseIssues}
                                statusOptions={statusOptions}
                                priorityOptions={priorityOptions}
                              />
                            </div>
                          )}
                          <div className="flex-1 min-h-0 overflow-hidden">
                            <WorkstreamViews
                              key={JSON.stringify([workspace.workspaceRoot, project?.id ?? localBoardId])}
                              boardId={project?.id ?? localBoardId}
                              root={workspace.workspaceRoot}
                              view={activeTab}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  ) : !project ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] gap-2 p-6 text-center">
                      <p className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                        {t('app.loadingProjects')}
                      </p>
                      <p className="text-[length:var(--fs-sm)]">
                        {t('app.emptyProjectsHint')}
                      </p>
                    </div>
                  ) : activeTab === 'prs' ? (
                    <PullRequestListView mode="project" project={project} compact={compact} />
                  ) : activeTab !== 'tasks' ? (
                    <ConnectRepository project={project} />
                  ) : viewLayout === 'board' ? (
                    <IssueBoardView
                      project={project}
                      issues={filteredIssues}
                      allProjectIssues={baseIssues}
                      statusOptions={statusOptions}
                      priorityOptions={priorityOptions}
                      compact={compact}
                      hiddenByFiltersCount={hiddenByFiltersCount}
                    />
                  ) : (
                    <IssueListView
                      project={project}
                      issues={filteredIssues}
                      fields={snapshot?.fields ?? EMPTY_FIELDS}
                      statusOptions={statusOptions}
                      priorityOptions={priorityOptions}
                      hiddenByFiltersCount={hiddenByFiltersCount}
                    />
                  )}
                </div>

                {showPropertiesInspector && activeProject && (
                  <ProjectPropertiesPanel
                    project={activeProject}
                    workspace={workspace ?? null}
                    boardId={project?.id ?? localBoardId}
                    githubProjectId={project?.id ?? null}
                    issues={baseIssues}
                    statusOptions={statusOptions}
                    repos={snapshot?.repos ?? EMPTY_REPOS}
                  />
                )}
              </div>
            </>
          )}
        </main>
      </div>

      <CreateIssueModal />
      <CreateProjectModal />
      <CommandPalette />
      <SettingsModal compact={compact} />
      <DispatchAgentModal compact={compact} />
      {toastMessage && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 z-50 inline-flex items-center gap-1.5 h-[32px] px-3.5 rounded-full bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)]">
          {toastTone === 'waiting' ? (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-progress)] shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
          )}
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  )
}

export default App
