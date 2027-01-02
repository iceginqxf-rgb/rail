import React, { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  FolderOpen,
  GitPullRequest,
  Inbox,
  Palette,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  Trash2,
  X
} from 'lucide-react'
import type { IconKitKind } from '../../../shared/icon-kit'
import type { RailWorkspace } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { ContextMenu, type ContextMenuItem } from './ContextMenu'
import { RailLogo } from './RailLogo'
import { IconPicker, WorkstreamLineIcon, WorkspaceBadgeIcon } from './ProjectIcon'
import { RenameDialog } from './RenameDialog'

interface PickerState {
  kind: IconKitKind
  root: string
  streamId?: string
  iconId: string
  color: string
  style: React.CSSProperties
}

type SidebarMenuState =
  | {
      kind: 'workspace'
      workspace: RailWorkspace
      x: number
      y: number
    }
  | {
      kind: 'workstream'
      workspace: RailWorkspace
      streamId: string
      streamName: string
      streamIcon: string
      streamColor: string
      x: number
      y: number
    }

interface RenameState {
  root: string
  streamId: string
  name: string
}

function pickerStyleAtPoint(x: number, y: number): React.CSSProperties {
  const width = 304
  const left = Math.max(8, Math.min(x, window.innerWidth - width - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - 396))
  return { position: 'fixed', left, top, zIndex: 60 }
}

function pickerStyle(rect: DOMRect): React.CSSProperties {
  return pickerStyleAtPoint(rect.left, rect.bottom + 6)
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
    workspaces,
    globalInbox,
    activeNav,
    selectedWorkspaceRoot,
    selectedWorkstreamId,
    collapsedWorkspaces,
    setActiveNav,
    selectWorkspace,
    selectWorkstream,
    toggleWorkspaceCollapsed,
    setCreateProjectOpen,
    setSettingsOpen,
    setCommandPaletteOpen,
    toggleAlwaysOnTop,
    toggleCompactWidth,
    setWorkspaceSettingsRoot,
    setWorkspaceIdentity,
    setWorkstreamIdentity,
    renameWorkstream,
    removeWorkstream,
    removeWorkspace,
    showToast
  } = useRailStore()
  const { t } = useI18n()
  const [picker, setPicker] = useState<PickerState | null>(null)
  const [menu, setMenu] = useState<SidebarMenuState | null>(null)
  const [rename, setRename] = useState<RenameState | null>(null)

  if (collapsed || !snapshot) return null

  const closeIfOverlay = (): void => {
    if (overlay) onClose?.()
  }

  const openPrCount = new Set(
    (snapshot.pullRequests ?? [])
      .filter((pr) => pr.state === 'OPEN')
      .map((pr) => `${pr.repoNameWithOwner.trim().toLowerCase()}#${pr.number}`)
  ).size

  const openWorkspacePicker = (workspace: RailWorkspace, event: React.MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation()
    setPicker({
      kind: 'workspace',
      root: workspace.root,
      iconId: workspace.icon,
      color: workspace.color,
      style: pickerStyle(event.currentTarget.getBoundingClientRect())
    })
  }

  const openWorkstreamPicker = (
    workspace: RailWorkspace,
    streamId: string,
    iconId: string,
    color: string,
    event: React.MouseEvent<HTMLButtonElement>
  ): void => {
    event.stopPropagation()
    setPicker({
      kind: 'workstream',
      root: workspace.root,
      streamId,
      iconId,
      color,
      style: pickerStyle(event.currentTarget.getBoundingClientRect())
    })
  }

  const renderPicker = (): React.ReactElement | null => {
    if (!picker) return null
    return (
      <IconPicker
        kind={picker.kind}
        iconId={picker.iconId}
        colorId={picker.color}
        style={picker.style}
        onPickIcon={(iconId) => {
          setPicker((state) => state ? { ...state, iconId } : state)
          if (picker.kind === 'workspace') {
            void setWorkspaceIdentity(picker.root, { icon: iconId }).catch(() => {})
          } else if (picker.streamId) {
            void setWorkstreamIdentity(picker.root, picker.streamId, { icon: iconId }).catch(() => {})
          }
        }}
        onPickColor={(color) => {
          setPicker((state) => state ? { ...state, color } : state)
          if (picker.kind === 'workspace') {
            void setWorkspaceIdentity(picker.root, { color }).catch(() => {})
          } else if (picker.streamId) {
            void setWorkstreamIdentity(picker.root, picker.streamId, { color }).catch(() => {})
          }
        }}
        onClose={() => setPicker(null)}
      />
    )
  }

  const renderMenu = (): React.ReactElement | null => {
    if (!menu) return null
    const currentWorkspace = workspaces.find((workspace) => workspace.root === menu.workspace.root) ?? menu.workspace
    let items: ContextMenuItem[]
    if (menu.kind === 'workspace') {
      items = [
        {
          id: 'settings',
          label: t('workspaceSettings.title'),
          icon: <Settings className="w-3.5 h-3.5" />,
          onSelect: () => setWorkspaceSettingsRoot(currentWorkspace.root)
        },
        {
          id: 'new-workstream',
          label: t('sidebar.newWorkstream'),
          icon: <Plus className="w-3.5 h-3.5" />,
          onSelect: () => {
            closeIfOverlay()
            setCreateProjectOpen(true, currentWorkspace.root)
          }
        },
        {
          id: 'open-local-dir',
          label: t('sidebar.context.openLocalDir'),
          icon: <FolderOpen className="w-3.5 h-3.5" />,
          onSelect: () => {
            void window.rail.openLocalDirectory(currentWorkspace.root)
              .then((ok) => { if (!ok) showToast(t('workspace.error'), 'waiting') })
              .catch(() => showToast(t('workspace.error'), 'waiting'))
          }
        },
        {
          id: 'remove-workspace',
          label: t('sidebar.context.removeWorkspace'),
          icon: <Trash2 className="w-3.5 h-3.5" />,
          danger: true,
          separatorBefore: true,
          onSelect: () => {
            void removeWorkspace(currentWorkspace.root).catch((error) => {
              showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
            })
          }
        }
      ]
    } else {
      items = [
        {
          id: 'rename-workstream',
          label: t('sidebar.renameWorkstream'),
          icon: <Pencil className="w-3.5 h-3.5" />,
          onSelect: () => setRename({
            root: currentWorkspace.root,
            streamId: menu.streamId,
            name: menu.streamName
          })
        },
        {
          id: 'change-workstream-icon',
          label: t('overview.changeIcon'),
          icon: <Palette className="w-3.5 h-3.5" />,
          onSelect: () => setPicker({
            kind: 'workstream',
            root: currentWorkspace.root,
            streamId: menu.streamId,
            iconId: menu.streamIcon,
            color: menu.streamColor,
            style: pickerStyleAtPoint(menu.x, menu.y)
          })
        },
        {
          id: 'remove-workstream',
          label: t('sidebar.removeWorkstream'),
          icon: <Trash2 className="w-3.5 h-3.5" />,
          danger: true,
          separatorBefore: true,
          onSelect: () => {
            void removeWorkstream(currentWorkspace.root, menu.streamId).catch((error) => {
              showToast(error instanceof Error ? error.message : t('workspace.error'), 'waiting')
            })
          }
        }
      ]
    }
    return (
      <ContextMenu
        x={menu.x}
        y={menu.y}
        items={items}
        onClose={() => setMenu(null)}
        ariaLabel={menu.kind === 'workspace' ? currentWorkspace.name : menu.streamName}
      />
    )
  }

  return (
    <>
      <aside
        className={
          overlay
            ? 'absolute inset-y-0 left-0 z-40 w-[262px] max-w-[82vw] bg-[var(--bg-shell)] shadow-[var(--shadow-popover)] flex flex-col select-none px-2.5 pb-2.5 pt-1.5'
            : 'w-[250px] shrink-0 bg-[var(--bg-shell)] flex flex-col select-none px-2.5 pb-2.5 pt-1'
        }
      >
      <div className="flex items-center justify-between px-1.5 py-1.5 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <RailLogo size={22} className="shrink-0 shadow-xs" />
          <span className="font-semibold text-[length:var(--fs-ui)] text-[var(--text-primary)] truncate">
            Rail
          </span>
        </div>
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
      </div>

      <div className="flex-1 overflow-y-auto space-y-5 pr-0.5">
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
              <Inbox className={`w-3.5 h-3.5 shrink-0 ${activeNav === 'inbox' ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`} />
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
              <GitPullRequest className={`w-3.5 h-3.5 shrink-0 ${activeNav === 'pull_requests' ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`} />
              <span className="truncate">{t('sidebar.pullRequests')}</span>
            </span>
            <span className="text-[length:var(--fs-meta)] font-medium tabular-nums text-[var(--text-muted)] pl-2 shrink-0">
              {openPrCount}
            </span>
          </button>
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between px-2 mb-1">
            <span className="text-[length:var(--fs-sm)] font-medium text-[var(--text-muted)]">
              {t('sidebar.workspaces')}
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

          {workspaces.length === 0 && (
            <div className="px-2 py-1.5 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
              {t('workspace.noPrivate')}
            </div>
          )}

          {workspaces.map((workspace) => {
            const collapsedRow = Boolean(collapsedWorkspaces[workspace.root])
            const workspaceActive = activeNav === 'workspace' && selectedWorkspaceRoot === workspace.root
            return (
              <div key={workspace.root} className="space-y-0.5">
                <div
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setMenu({
                      kind: 'workspace',
                      workspace,
                      x: event.clientX,
                      y: event.clientY
                    })
                  }}
                  className={`group flex items-center gap-0.5 rounded-[6px] pr-1 transition-colors ${
                    workspaceActive && !selectedWorkstreamId
                      ? 'bg-[var(--bg-active-nav)]'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => toggleWorkspaceCollapsed(workspace.root)}
                    aria-expanded={!collapsedRow}
                    aria-label={collapsedRow ? t('sidebar.expandWorkspace') : t('sidebar.collapseWorkspace')}
                    className="w-[20px] h-[32px] flex items-center justify-center shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    {collapsedRow ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={(event) => openWorkspacePicker(workspace, event)}
                    aria-label={t('iconPicker.chooseWorkspaceIcon')}
                    title={t('overview.changeIcon')}
                    className="w-[26px] h-[26px] shrink-0 flex items-center justify-center rounded-[7px] hover:bg-[var(--bg-hover)] transition-colors"
                  >
                    <WorkspaceBadgeIcon id={workspace.icon} color={workspace.color} size={20} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      selectWorkspace(workspace.root)
                      closeIfOverlay()
                    }}
                    title={workspace.root}
                    className={`flex-1 min-w-0 h-[32px] flex items-center gap-1.5 text-left text-[length:var(--fs-base)] font-semibold ${
                      workspace.missing ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="truncate">{workspace.name}</span>
                    {workspace.missing && (
                      <span className="shrink-0 text-[10.5px] font-medium px-1 py-[1px] rounded bg-[var(--bg-surface)] text-[var(--text-muted)]">
                        {t('sidebar.missingDirectory')}
                      </span>
                    )}
                  </button>
                  {!workspace.missing && (
                    <button
                      type="button"
                      onClick={() => {
                        closeIfOverlay()
                        setCreateProjectOpen(true, workspace.root)
                      }}
                      title={t('sidebar.newWorkstreamTooltip')}
                      aria-label={t('sidebar.newWorkstreamTooltip')}
                      className="w-[24px] h-[24px] shrink-0 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {!collapsedRow && workspace.workstreams.length > 0 && (
                  <div className="pl-[40px] space-y-0.5">
                    {workspace.workstreams.map((stream) => {
                      const active = workspaceActive && selectedWorkstreamId === stream.id
                      return (
                        <div
                          key={stream.id}
                          onContextMenu={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            setMenu({
                              kind: 'workstream',
                              workspace,
                              streamId: stream.id,
                              streamName: stream.name,
                              streamIcon: stream.icon,
                              streamColor: stream.color,
                              x: event.clientX,
                              y: event.clientY
                            })
                          }}
                          className={`group flex items-center rounded-[6px] pr-1 ${
                            active
                              ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(event) => openWorkstreamPicker(workspace, stream.id, stream.icon, stream.color, event)}
                            aria-label={t('iconPicker.chooseWorkstreamIcon')}
                            title={t('overview.changeIcon')}
                            className="w-[24px] h-[30px] shrink-0 flex items-center justify-center rounded-[6px] hover:bg-[var(--bg-hover)]"
                          >
                            <WorkstreamLineIcon
                              id={stream.icon}
                              color={stream.color}
                              size={16}
                              theme={snapshot.settings.resolvedTheme}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              selectWorkstream(workspace.root, stream.id)
                              closeIfOverlay()
                            }}
                            className={`flex-1 min-w-0 h-[30px] flex items-center text-left text-[length:var(--fs-base)] font-medium truncate ${
                              active ? 'text-[var(--text-primary)]' : ''
                            }`}
                          >
                            <span className="truncate">{stream.name}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void removeWorkstream(workspace.root, stream.id).catch(() => {})
                            }}
                            title={t('sidebar.removeWorkstream')}
                            aria-label={t('sidebar.removeWorkstream')}
                            className="w-[24px] h-[24px] shrink-0 flex items-center justify-center rounded-[6px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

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
                snapshot.settings.alwaysOnTop
                  ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              title={snapshot.settings.alwaysOnTop ? t('sidebar.unpinOnTop') : t('sidebar.pinOnTop')}
            >
              <Pin className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => {
                closeIfOverlay()
                void toggleCompactWidth()
              }}
              className={`p-1.5 rounded-md transition-colors ${
                snapshot.settings.compactMode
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
      {renderPicker()}
      </aside>
      {renderMenu()}
      <RenameDialog
        open={Boolean(rename)}
        title={t('renameDialog.workstreamTitle')}
        initialValue={rename?.name ?? ''}
        placeholder={t('renameDialog.placeholder')}
        confirmLabel={t('common.save')}
        invalidMessage={t('createProject.nameInvalid')}
        onClose={() => setRename(null)}
        onConfirm={async (nextName) => {
          if (!rename) return
          await renameWorkstream(rename.root, rename.streamId, nextName)
        }}
      />
    </>
  )
}
