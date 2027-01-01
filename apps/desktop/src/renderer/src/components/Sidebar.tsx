import React, { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  GitPullRequest,
  Inbox,
  FolderSearch,
  X,
  Pin,
  Plus,
  Search,
  Settings,
  SquarePen,
  Star
} from 'lucide-react'
import type { PathRecovery, WorkstreamProject } from '../../../shared/types'
import { hostEntry, sidebarProjects } from '../../../shared/project-navigation'
import { formatRecoveryTime, resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AccountAvatar, PlatformIcon } from './AccountAvatar'
import { RailLogo } from './RailLogo'
import { ProjectIcon } from './ProjectIcon'

const PROJECT_COLORS = ['#E5A00D', '#3E63DD', '#22A06B', '#E5484D', '#4B6E9B', '#F76B15']

function projectBadgeColor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0
  }
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length]
}

export function Sidebar({
  collapsed,
  overlay = false,
  onClose
}: {
  collapsed: boolean
  overlay?: boolean
  onClose?: () => void
}): React.ReactElement | null {
  const {
    snapshot,
    activeNav,
    selectedProjectId,
    setActiveNav,
    selectProject,
    setCreateProjectOpen,
    openCreateIssueModal,
    workspaces,
    globalInbox,
    localRoot,
    localBoardId,
    selectLocal,
    refreshLocal,
    recoveries,
    setSnapshot,
    showToast,
    setSettingsOpen,
    setCommandPaletteOpen,
    toggleAlwaysOnTop,
    toggleCompactWidth,
    projectIcons
  } = useRailStore()

  const [collapsedAccounts, setCollapsedAccounts] = useState<Record<string, boolean>>({})
  const { t, resolvedLanguage } = useI18n()

  if (collapsed || !snapshot) return null

  const closeIfOverlay = (): void => {
    if (overlay) onClose?.()
  }

  const { accounts, projects, syncStatus, settings } = snapshot
  const enabledAccounts = accounts.filter((a) => a.enabled)
  const { local, hosts, boards } = sidebarProjects(workspaces, projects, snapshot.repoLocalPaths,
    enabledAccounts.map(a => a.login), accounts.filter(a => !a.enabled).map(a => a.login))
  const groups = [
    ...enabledAccounts,
    ...[...hosts.keys()].filter(login => !enabledAccounts.some(a => a.login === login))
      .map(login => ({ login, avatarUrl: '', syncError: null }))
  ]
  const repair = async (entry: PathRecovery, path?: string) => {
    try {
      const replacement = path ?? (await window.rail.pickLocalRepoDir()).path
      if (!replacement) return
      setSnapshot(await window.rail.workstream.repair(entry.path, replacement, entry.repo))
      await refreshLocal()
    } catch (error) {
      showToast(t(String(error).includes('Rebind required') ? 'workspace.rebindRequired' : 'workspace.repairError'), 'waiting')
    }
  }
  const workspaceRow = (w: WorkstreamProject, boardId?: string) => {
    const active = activeNav === 'local' && localRoot === w.workspaceRoot && boardId === localBoardId
    return (
      <div key={w.workspaceRoot} className={`group flex items-center rounded-[6px] ${active
        ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'}`}>
        <button className="flex items-center gap-2 min-w-0 flex-1 px-2 h-8 text-[length:var(--fs-base)] font-medium"
          title={w.workspaceRoot} onClick={() => { selectLocal(w.workspaceRoot, 'tasks', boardId); closeIfOverlay() }}>
          <ProjectIcon
            id={projectIcons[w.workspaceRoot]}
            size={14}
            className="shrink-0"
            style={{ color: projectBadgeColor(w.workspaceRoot) }}
          />
          <span className={active
            ? 'truncate px-1.5 py-[0.5px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)]'
            : 'truncate'}>{w.name}</span>
        </button>
        {!boardId && w.source === 'local' && <button title={t('workspace.remove')}
          className="p-1 opacity-0 group-hover:opacity-100 focus:opacity-100"
          onClick={() => void window.rail.workstream.removeLocalProject(w.workspaceRoot)
            .then(refreshLocal).catch(() => showToast(t('workspace.error'), 'waiting'))}>
          <X className="w-3.5 h-3.5" />
        </button>}
      </div>
    )
  }
  const openPrCount = (snapshot.pullRequests ?? []).filter((pr) => pr.state === 'OPEN').length

  return (
    <aside
      className={
        overlay
          ? 'absolute inset-y-0 left-0 z-40 w-[262px] max-w-[82vw] bg-[var(--bg-shell)] shadow-[var(--shadow-popover)] flex flex-col select-none px-2.5 pb-2.5 pt-1.5'
          : 'w-[250px] shrink-0 bg-[var(--bg-shell)] flex flex-col select-none px-2.5 pb-2.5 pt-1'
      }
    >
      {/* Top workspace-style header row */}
      <div className="flex items-center justify-between px-1.5 py-1.5 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <RailLogo size={22} className="shrink-0 shadow-xs" />
          <span className="font-semibold text-[length:var(--fs-ui)] text-[var(--text-primary)] truncate">
            Rail
          </span>
          {syncStatus.pendingOutbox > 0 && (
            <span
              className="text-[length:var(--fs-meta)] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 font-medium tabular-nums"
              title={t('sidebar.pendingSyncTooltip')}
            >
              {syncStatus.pendingOutbox}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              closeIfOverlay()
              setCommandPaletteOpen(true)
            }}
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            title={t('sidebar.searchTooltip')}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          {activeNav === 'project' && <button
            onClick={() => {
              closeIfOverlay()
              openCreateIssueModal()
            }}
            className="w-[28px] h-[28px] flex items-center justify-center rounded-full bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            title={t('sidebar.newIssueTooltip')}
          >
            <SquarePen className="w-3.5 h-3.5" />
          </button>}
        </div>
      </div>

      {/* Scrollable navigation */}
      <div className="flex-1 overflow-y-auto space-y-5 pr-0.5">
        {/* Global cross-project views */}
        <div className="space-y-0.5">
          <button
            onClick={() => {
              setActiveNav('inbox')
              closeIfOverlay()
            }}
            className={`w-full h-[30px] flex items-center justify-between px-2 rounded-[6px] text-[length:var(--fs-ui)] font-medium transition-colors ${
              activeNav === 'inbox'
                ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Inbox
                className={`w-3.5 h-3.5 shrink-0 ${
                  activeNav === 'inbox'
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              />
              <span className="truncate">{t('sidebar.inbox')}</span>
            </span>
            <span className="text-[length:var(--fs-meta)] font-medium tabular-nums text-[var(--text-muted)] pl-2 shrink-0">
              {globalInbox.totalPending}
            </span>
          </button>

          <button
            onClick={() => {
              setActiveNav('pull_requests')
              closeIfOverlay()
            }}
            className={`w-full h-[30px] flex items-center justify-between px-2 rounded-[6px] text-[length:var(--fs-ui)] font-medium transition-colors ${
              activeNav === 'pull_requests'
                ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <GitPullRequest
                className={`w-3.5 h-3.5 shrink-0 ${
                  activeNav === 'pull_requests'
                    ? 'text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)]'
                }`}
              />
              <span className="truncate">{t('sidebar.pullRequests')}</span>
            </span>
            <span className="text-[length:var(--fs-meta)] font-medium tabular-nums text-[var(--text-muted)] pl-2 shrink-0">
              {openPrCount}
            </span>
          </button>
        </div>

        {/* GitHub Accounts & Projects */}
        <div className="space-y-4">
          <div className="flex items-center justify-between px-2">
            <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)]">
              {t('sidebar.projects')}
            </span>
            <button
              onClick={() => {
                closeIfOverlay()
                setCreateProjectOpen(true)
              }}
              className="inline-flex items-center gap-0.5 text-[length:var(--fs-sm)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
              title={t('sidebar.newProjectTooltip')}
            >
              <Plus className="w-3 h-3" />
              <span>{t('sidebar.newProject')}</span>
            </button>
          </div>

          {recoveries.map(entry => (
            <div key={JSON.stringify([entry.path, entry.repo])} className="px-2 space-y-1 text-[length:var(--fs-meta)]">
              <div className="truncate text-[var(--text-muted)]" title={entry.path}>
                {t('workspace.missing', { name: entry.name })}
              </div>
              {entry.bindingConflict && <p className="text-[var(--text-muted)]">{t('workspace.rebindRequired')}</p>}
              {entry.candidates.map(path => (
                <button key={path} title={path} onClick={() => void repair(entry, path)}
                  className="block text-left w-full break-all rounded-md px-2 py-1 text-[var(--accent-text)] hover:bg-[var(--bg-hover)]">
                  {t('workspace.confirm', { path })}
                </button>
              ))}
              <button className="flex items-center gap-1 text-[var(--accent-text)]" onClick={() => void repair(entry)}>
                <FolderSearch size={14} />{t('createProject.choose')}
              </button>
            </div>
          ))}
          <div>
            <button aria-expanded={!collapsedAccounts[':local']}
              onClick={() => setCollapsedAccounts(prev => ({ ...prev, ':local': !prev[':local'] }))}
              className="w-full h-8 flex items-center gap-2 pl-2 rounded-[6px] hover:bg-[var(--bg-hover)] text-[var(--text-primary)]">
              {collapsedAccounts[':local'] ? <ChevronRight size={14} className="text-[var(--text-muted)]" />
                : <ChevronDown size={14} className="text-[var(--text-muted)]" />}
              <PlatformIcon />
              <span className="text-[calc(var(--fs-base)+1px)] font-semibold">{t('workspace.local')}</span>
            </button>
            {!collapsedAccounts[':local'] && <div className="mt-1.5 space-y-1 pl-4">
              {local.map(w => workspaceRow(w))}
              {!local.length && <div className="px-2 py-1 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                {t('workspace.noPrivate')}
              </div>}
            </div>}
          </div>

          <div className="space-y-4">
            {groups.map((acc) => {
              const hosted = hosts.get(acc.login) ?? []
              const accProjects = boards.filter((p) => p.accountLogin === acc.login)
                .sort((a, b) => Number(settings.favoriteProjectIds.includes(b.id)) - Number(settings.favoriteProjectIds.includes(a.id)))
              const isCollapsed = Boolean(collapsedAccounts[acc.login])
              const rateLimit = syncStatus.rateLimits.find((r) => r.login === acc.login)
              return (
                <div key={acc.login}>
                  <div className="h-[32px] flex items-center gap-1 rounded-[6px] hover:bg-[var(--bg-hover)] transition-colors">
                    <button
                      onClick={() =>
                        setCollapsedAccounts((prev) => ({ ...prev, [acc.login]: !prev[acc.login] }))
                      }
                      aria-expanded={!isCollapsed}
                      className="flex-1 min-w-0 h-full flex items-center gap-2 pl-2 rounded-[6px] text-left"
                    >
                      {isCollapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      )}
                      <AccountAvatar login={acc.login} avatarUrl={acc.avatarUrl} />
                      <span className="text-[calc(var(--fs-base)+1px)] font-semibold text-[var(--text-primary)] truncate">
                        {acc.login}
                      </span>
                    </button>
                    {rateLimit ? (
                      <span
                        className="w-1.5 h-1.5 rounded-full bg-[var(--status-progress)] shrink-0"
                        title={t('sidebar.rateLimitedTooltip', {
                          time: formatRecoveryTime(rateLimit.retryAt, resolvedLanguage)
                        })}
                      />
                    ) : (
                      acc.syncError && (
                        <span
                          className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0"
                          title={t(resolveUserErrorMessageKey(acc.syncError, 'account_sync'))}
                        />
                      )
                    )}
                  </div>

                  {!isCollapsed && (
                    <div className="mt-1.5 space-y-1 pl-4">
                      {hosted.map(w => workspaceRow(w, hostEntry(w.hostBoard!)))}
                      {!hosted.length && accProjects.length === 0 ? (
                        <div className="px-2 py-1 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
                          {t('sidebar.noActiveProjects')}
                        </div>
                      ) : (
                        accProjects.map((proj) => {
                          const active = activeNav === 'project' && proj.id === selectedProjectId
                          const badgeColor = projectBadgeColor(proj.id)
                          const neverLoaded = proj.syncedAt === null && proj.itemCount === 0
                          return (
                            <button
                              key={proj.id}
                              onClick={() => {
                                selectProject(proj.id)
                                closeIfOverlay()
                              }}
                              className={`w-full h-[32px] flex items-center justify-between px-2 rounded-[6px] text-left text-[length:var(--fs-base)] font-medium transition-colors ${
                                active
                                  ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <ProjectIcon
                                  id={projectIcons[proj.id]}
                                  size={14}
                                  className="shrink-0"
                                  style={{ color: badgeColor }}
                                />
                                {settings.favoriteProjectIds.includes(proj.id) && <Star className="w-3 h-3 text-amber-400 fill-amber-400" />}
                                {active ? (
                                  <span className="inline-flex items-center px-1.5 py-[0.5px] rounded-[5px] bg-[var(--bg-project-pill)] border border-[var(--border-project-pill)] text-[var(--text-primary)] truncate">
                                    {proj.title}
                                  </span>
                                ) : (
                                  <span className="truncate">{proj.title}</span>
                                )}
                              </span>
                              <span
                                className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums pl-2 shrink-0"
                                title={neverLoaded ? t('sidebar.boardNotLoaded') : undefined}
                              >
                                {neverLoaded ? '–' : proj.itemCount}
                              </span>
                            </button>
                          )
                        })
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* Single-row clean Linear-style footer with soft fade mask */}
      <div className="relative shrink-0 pt-2 mt-1">
        <div
          className="pointer-events-none absolute -top-4 left-0 right-0 h-4"
          style={{ background: 'var(--sidebar-footer-fade)' }}
        />
        <div className="h-[32px] flex items-center justify-between gap-1">
          <button
            onClick={() => {
              closeIfOverlay()
              setSettingsOpen(true)
            }}
            className="flex items-center gap-2 px-2 py-1 rounded-md text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>{t('sidebar.settings')}</span>
          </button>

          <div className="flex items-center gap-1">
            <button
              onClick={() => void toggleAlwaysOnTop()}
              className={`p-1.5 rounded-md transition-colors ${
                settings.alwaysOnTop
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={settings.alwaysOnTop ? t('sidebar.unpinOnTop') : t('sidebar.pinOnTop')}
            >
              <Pin className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={() => {
                closeIfOverlay()
                void toggleCompactWidth()
              }}
              className={`p-1.5 rounded-md transition-colors ${
                settings.compactMode
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={t('sidebar.toggleCompact')}
            >
              <Columns2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </aside>
  )
}
