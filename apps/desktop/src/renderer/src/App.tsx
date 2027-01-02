import React, { useEffect, useMemo, useState } from 'react'
import { Check, PanelLeft, Plus, RefreshCw } from 'lucide-react'
import { dismissNonModalLayers, ESCAPE_PRIORITY, hasActiveModalLayer } from '../../shared/escape-stack'
import { refreshSharedProjectData } from '../../shared/project-workspace'
import type { FontSizePreference } from '../../shared/types'
import { findWorkstream } from '../../shared/workspace-model'
import { CommandPalette } from './components/CommandPalette'
import { CreateProjectModal } from './components/CreateProjectModal'
import { DockPopover } from './components/DockPopover'
import { ProjectActivity } from './components/ProjectActivity'
import { ProjectHeader } from './components/ProjectHeader'
import { ProjectOverview } from './components/ProjectOverview'
import { ProjectPropertiesPanel } from './components/ProjectPropertiesPanel'
import { PullRequestListView } from './components/PullRequestListView'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'
import { WorkspaceSettingsModal } from './components/WorkspaceSettingsModal'
import { useEscapeLayer } from './hooks/useEscapeLayer'
import { GlobalInboxView, WorkstreamViews } from './components/WorkstreamViews'
import { useI18n } from './i18n'
import { useRailStore } from './store/useRailStore'

const FONT_STEPS: FontSizePreference[] = ['sm', 'md', 'lg']

export function App(): React.ReactElement {
  const {
    snapshot,
    workspaces,
    activeNav,
    selectedWorkspaceRoot,
    selectedWorkstreamId,
    activeTab,
    showRightPanel,
    createProjectOpen,
    workspaceSettingsRoot,
    settingsOpen,
    commandPaletteOpen,
    init,
    setSnapshot,
    setDockState,
    refreshCurrentView,
    refreshWorkspaces,
    loadGlobalInbox,
    bumpLocalRevision,
    setActiveTab,
    setCommandPaletteOpen,
    setCreateProjectOpen,
    setFontSize,
    showToast,
    toastMessage,
    toastTone,
    loadOsIdentity
  } = useRailStore()

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)
  const compact = windowWidth < 680
  const modalOpen = settingsOpen || createProjectOpen || Boolean(workspaceSettingsRoot)
  const { resolvedLanguage, t } = useI18n()

  useEscapeLayer(
    compact && !sidebarCollapsed,
    () => setSidebarCollapsed(true),
    { priority: ESCAPE_PRIORITY.sidebar, dismissOnModalOpen: false }
  )

  useEffect(() => {
    if ((modalOpen || hasActiveModalLayer()) && commandPaletteOpen) setCommandPaletteOpen(false)
  }, [modalOpen, commandPaletteOpen, setCommandPaletteOpen])

  useEffect(() => {
    const unsubscribeLocal = window.rail.workstream.onUpdated((event) => {
      if (event.scope === 'global_inbox') {
        void loadGlobalInbox()
        void refreshWorkspaces()
        return
      }
      // Shared project subscriptions already refresh from this event; bumping
      // localRevision here would trigger a second read.
      void refreshWorkspaces()
    })
    const onFocus = (): void => {
      void refreshWorkspaces()
      void loadGlobalInbox()
      bumpLocalRevision()
      refreshSharedProjectData()
    }
    window.addEventListener('focus', onFocus)
    void init()
    void loadOsIdentity()
    const unsubscribeSync = window.rail.onSyncUpdated((nextSnap) => {
      setSnapshot(nextSnap)
    })
    const unsubscribeDock = window.rail.onDockUpdated((nextDock) => {
      setDockState(nextDock)
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      unsubscribeLocal()
      unsubscribeSync()
      unsubscribeDock()
    }
  }, [init, setSnapshot, setDockState, refreshWorkspaces, loadGlobalInbox, bumpLocalRevision, loadOsIdentity])

  useEffect(() => {
    const report = (): void => window.rail.setWindowVisible(document.visibilityState === 'visible')
    report()
    document.addEventListener('visibilitychange', report)
    return () => document.removeEventListener('visibilitychange', report)
  }, [])

  useEffect(() => {
    return window.rail.onWorktreesAutoCleaned((nums) => {
      if (nums.length === 0) return
      const issues = nums.map((n) => `#${n}`).join(', ')
      showToast(t('toast.worktreesAutoCleaned', { count: nums.length, issues }))
    })
  }, [showToast, t])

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

  useEffect(() => {
    const timers = new Map<HTMLElement, number>()
    const onScroll = (event: Event): void => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      target.classList.add('is-scrolling')
      const prevTimer = timers.get(target)
      if (prevTimer !== undefined) window.clearTimeout(prevTimer)
      const nextTimer = window.setTimeout(() => {
        timers.delete(target)
        target.classList.remove('is-scrolling')
      }, 800)
      timers.set(target, nextTimer)
    }
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('scroll', onScroll, true)
      for (const timerId of timers.values()) window.clearTimeout(timerId)
      timers.clear()
    }
  }, [])

  useEffect(() => {
    const onResize = (): void => {
      const width = window.innerWidth
      setWindowWidth(width)
      if (width < 680) setSidebarCollapsed(true)
    }
    window.addEventListener('resize', onResize)
    onResize()
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (modalOpen || hasActiveModalLayer() || commandPaletteOpen) return
        dismissNonModalLayers()
        setCommandPaletteOpen(true)
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
        event.preventDefault()
        if (!event.repeat) void refreshCurrentView()
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '\\') {
        event.preventDefault()
        if (modalOpen || hasActiveModalLayer()) return
        setSidebarCollapsed((value) => !value)
        return
      }
      if ((event.metaKey || event.ctrlKey) && (event.key === '=' || event.key === '+')) {
        event.preventDefault()
        const idx = FONT_STEPS.indexOf(fontSize)
        if (idx < FONT_STEPS.length - 1) void setFontSize(FONT_STEPS[idx + 1])
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '-') {
        event.preventDefault()
        const idx = FONT_STEPS.indexOf(fontSize)
        if (idx > 0) void setFontSize(FONT_STEPS[idx - 1])
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '0') {
        event.preventDefault()
        void setFontSize('md')
        return
      }
      if (event.key === 'Escape') return
      if (isInput) return
      if (event.key.toLowerCase() === 'f' && !event.metaKey && !event.ctrlKey &&
          !event.altKey && activeNav === 'workspace' && activeTab === 'tasks') {
        // Leave in-view search/filter shortcuts to the embedded Workstream app.
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activeNav,
    activeTab,
    commandPaletteOpen,
    fontSize,
    modalOpen,
    refreshCurrentView,
    setCommandPaletteOpen,
    setFontSize
  ])

  const workspace = useMemo(
    () => selectedWorkspaceRoot
      ? workspaces.find((item) => item.root === selectedWorkspaceRoot) ?? null
      : null,
    [workspaces, selectedWorkspaceRoot]
  )
  const workstream = useMemo(
    () => findWorkstream(workspace, selectedWorkstreamId),
    [workspace, selectedWorkstreamId]
  )

  const showPropertiesInspector =
    activeNav === 'workspace' &&
    Boolean(workspace) &&
    showRightPanel &&
    windowWidth >= 980

  const syncing = snapshot?.syncStatus.syncing ?? false

  return (
    <div className="h-screen w-screen flex flex-col bg-[var(--bg-shell)] text-[var(--text-primary)] overflow-hidden">
      <div className="h-[40px] shrink-0 flex items-center drag-region select-none">
        <div
          className={`flex items-center shrink-0 no-drag ${
            compact || sidebarCollapsed ? 'pl-[76px] pr-1.5' : 'w-[250px] pl-[78px] pr-2'
          }`}
        >
          <button
            onClick={() => setSidebarCollapsed((value) => !value)}
            className="p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('app.toggleSidebarTooltip')}
          >
            <PanelLeft className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className={`flex-1 min-w-0 flex items-center justify-end gap-1.5 no-drag ${compact ? 'pr-2.5' : 'pr-3'}`}>
          <DockPopover compact={compact} />
          <button
            type="button"
            disabled={syncing}
            aria-busy={syncing}
            onClick={() => void refreshCurrentView()}
            className="inline-flex items-center gap-1.5 h-[26px] px-2 rounded-md text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-60 transition-colors shrink-0"
            title={t('app.syncTooltip')}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin text-[var(--accent)]' : ''}`} />
            {!compact && <span>{t('common.sync')}</span>}
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {compact ? (
          !sidebarCollapsed && (
            <>
              <div
                className="absolute inset-0 z-30 bg-black/25 dark:bg-black/45 backdrop-blur-[1px]"
                onClick={() => setSidebarCollapsed(true)}
              />
              <Sidebar collapsed={false} overlay onClose={() => setSidebarCollapsed(true)} />
            </>
          )
        ) : (
          <Sidebar collapsed={sidebarCollapsed} />
        )}

        <main
          className={`flex-1 min-w-0 flex flex-col bg-[var(--bg-canvas)] relative overflow-hidden ${
            compact
              ? 'border-t border-[var(--border-subtle)]'
              : 'mr-2.5 mb-2.5 rounded-[10px] shadow-[var(--shadow-canvas)]'
          }`}
        >
          <ProjectHeader
            width={windowWidth - (sidebarCollapsed || compact ? 0 : 250)}
            compact={compact}
          />

          <div className="flex-1 min-h-0 flex overflow-hidden relative">
            <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
              {activeNav === 'inbox' ? (
                <GlobalInboxView />
              ) : activeNav === 'pull_requests' ? (
                <PullRequestListView mode="global" compact={compact} />
              ) : !workspace ? (
                <div className="flex-1 flex flex-col items-center justify-center text-[var(--text-muted)] gap-2 p-6 text-center">
                  <p className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)]">
                    {t('app.loadingProjects')}
                  </p>
                  <p className="text-[length:var(--fs-sm)]">{t('app.emptyProjectsHint')}</p>
                  <button
                    type="button"
                    onClick={() => setCreateProjectOpen(true)}
                    className="mt-1 inline-flex items-center gap-1.5 h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t('sidebar.newProject')}
                  </button>
                </div>
              ) : workspace.missing ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-[var(--text-muted)]">
                  <p className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">
                    {t('sidebar.missingDirectory')}
                  </p>
                  <p className="text-[length:var(--fs-sm)] max-w-[360px] break-all">
                    {workspace.root}
                  </p>
                  <p className="text-[length:var(--fs-sm)]">{t('workspace.missingHint')}</p>
                </div>
              ) : !workstream ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-[var(--text-muted)]">
                  <p className="text-[length:var(--fs-sm)]">{t('workspace.noWorkstream')}</p>
                  <button
                    type="button"
                    onClick={() => setCreateProjectOpen(true, workspace.root)}
                    className="inline-flex items-center gap-1.5 h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t('sidebar.newWorkstream')}
                  </button>
                </div>
              ) : activeTab === 'overview' ? (
                <ProjectOverview workspace={workspace} workstream={workstream} compact={compact} />
              ) : activeTab === 'activity' ? (
                <ProjectActivity workspace={workspace} workstream={workstream} compact={compact} />
              ) : activeTab === 'prs' ? (
                <PullRequestListView
                  mode="workspace"
                  workspace={workspace}
                  workstreamId={workstream.id}
                  compact={compact}
                />
              ) : (
                <div className="flex-1 min-h-0 overflow-hidden">
                  <WorkstreamViews
                    key={`${workspace.root}:${workstream.id}`}
                    root={workspace.root}
                    workstreamId={workstream.id}
                    view={activeTab}
                  />
                </div>
              )}
            </div>

            {showPropertiesInspector && workspace && workstream && (
              <ProjectPropertiesPanel workspace={workspace} workstream={workstream} />
            )}
            {showPropertiesInspector && workspace && !workstream && (
              <ProjectPropertiesPanel
                workspace={workspace}
                workstream={{
                  id: '',
                  name: '',
                  icon: workspace.icon,
                  color: workspace.color,
                  host: null,
                  active: false,
                  totalTasks: 0,
                  completedTasks: 0,
                  incompleteTasks: 0,
                  runningWorkers: 0,
                  createdAt: workspace.updatedAt,
                  updatedAt: workspace.updatedAt
                }}
              />
            )}
          </div>
        </main>
      </div>

      <CreateProjectModal />
      {!modalOpen && <CommandPalette />}
      <WorkspaceSettingsModal />
      <SettingsModal compact={compact} />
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
