import React from 'react'
import { GitPullRequest, Inbox, PanelRight } from 'lucide-react'
import { findWorkstream } from '../../../shared/workspace-model'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { ProjectTabs } from './ProjectTabs'
import { WorkstreamLineIcon, WorkspaceBadgeIcon } from './ProjectIcon'

export function ProjectHeader({
  width,
  compact
}: {
  width: number
  compact: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const {
    activeNav,
    workspaces,
    selectedWorkspaceRoot,
    selectedWorkstreamId,
    selectWorkspace,
    selectWorkstream,
    showRightPanel,
    setShowRightPanel,
    activeTab,
    filters,
    setFilters,
    snapshot
  } = useRailStore()

  const workspace = selectedWorkspaceRoot
    ? workspaces.find((item) => item.root === selectedWorkspaceRoot) ?? null
    : null
  const stream = findWorkstream(workspace, selectedWorkstreamId)
  const hasWorkspace = activeNav === 'workspace' && Boolean(workspace)

  return (
    <header className="shrink-0 bg-[var(--bg-canvas)] select-none z-20">
      <div className={`h-[40px] pt-1 flex items-center justify-between ${compact ? 'px-3 gap-2' : 'px-5 gap-3'}`}>
        <div className="flex items-center gap-1.5 min-w-0">
          {hasWorkspace && workspace ? (
            <>
              <button
                type="button"
                onClick={() => selectWorkspace(workspace.root)}
                className="text-[length:var(--fs-ui)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0 rounded px-1 py-0.5 transition-colors"
              >
                {t('sidebar.workspaces')}
              </button>
              <span className="text-[length:var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">/</span>
              <button
                type="button"
                onClick={() => selectWorkspace(workspace.root)}
                title={workspace.root}
                className="inline-flex items-center gap-1.5 min-w-0 rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] transition-colors"
              >
                <WorkspaceBadgeIcon id={workspace.icon} color={workspace.color} size={18} />
                <span className="text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] truncate">
                  {workspace.name}
                </span>
              </button>
              {stream && (
                <>
                  <span className="text-[length:var(--fs-ui)] text-[var(--text-muted)]/60 shrink-0">/</span>
                  <button
                    type="button"
                    onClick={() => selectWorkstream(workspace.root, stream.id)}
                    className="inline-flex items-center gap-1.5 min-w-0 rounded px-1 py-0.5 hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <WorkstreamLineIcon
                      id={stream.icon}
                      color={stream.color}
                      size={16}
                      theme={snapshot?.settings.resolvedTheme ?? 'light'}
                    />
                    <span className="text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)] truncate">
                      {stream.name}
                    </span>
                  </button>
                </>
              )}
            </>
          ) : activeNav === 'pull_requests' ? (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)]">
              <GitPullRequest className="w-3.5 h-3.5" />
              <span>{t('prs.globalTitle')}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-semibold text-[var(--text-primary)]">
              <Inbox className="w-3.5 h-3.5" />
              <span>{t('sidebar.inbox')}</span>
            </span>
          )}
        </div>

        {hasWorkspace && (
          <button
            type="button"
            onClick={() => setShowRightPanel(!showRightPanel)}
            aria-pressed={showRightPanel}
            className={`inline-flex items-center justify-center w-[28px] h-[28px] rounded-full transition-colors shrink-0 ${
              showRightPanel
                ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                : 'bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
            title={t('header.toggleRightPanel')}
          >
            <PanelRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {hasWorkspace && (
        <div className="flex flex-wrap items-center justify-between gap-1 px-3 pb-2">
          <ProjectTabs width={width} />
          {activeTab === 'tasks' && filters.length > 0 && (
            <div className="flex items-center gap-1.5 pr-2">
              {filters.filter((filter) => filter.field === 'status').map((filter) => (
                <span
                  key={filter.id}
                  className="inline-flex items-center gap-1 h-[22px] px-2 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-xs)] text-[var(--text-secondary)]"
                >
                  {filter.label ?? filter.value}
                </span>
              ))}
              <button
                type="button"
                onClick={() => setFilters([])}
                className="text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1"
              >
                {t('common.clear')}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="rail-hairline-divider" />
    </header>
  )
}
