import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bot,
  Files,
  FolderPlus,
  GitPullRequest,
  Inbox,
  LayoutDashboard,
  ListTodo,
  Plus,
  RefreshCw,
  Search,
  Settings
} from 'lucide-react'
import { PROJECT_VIEWS, type ProjectView } from '../../../shared/project-navigation'
import { findWorkspace } from '../../../shared/workspace-model'
import { ESCAPE_PRIORITY } from '../../../shared/escape-stack'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { WorkstreamLineIcon, WorkspaceBadgeIcon } from './ProjectIcon'

type ItemKind = 'action' | 'workspace' | 'workstream' | 'view'

interface PaletteItem {
  id: string
  kind: ItemKind
  group: string
  label: string
  subtitle?: string
  keywords: string
  icon: React.ReactNode
  run: () => void
}

const VIEW_ICONS: Record<ProjectView, React.ReactNode> = {
  overview: <LayoutDashboard className="w-3.5 h-3.5" />,
  activity: <Activity className="w-3.5 h-3.5" />,
  tasks: <ListTodo className="w-3.5 h-3.5" />,
  agents: <Bot className="w-3.5 h-3.5" />,
  inbox: <Inbox className="w-3.5 h-3.5" />,
  prs: <GitPullRequest className="w-3.5 h-3.5" />,
  files: <Files className="w-3.5 h-3.5" />
}

export function CommandPalette(): React.ReactElement | null {
  const { t } = useI18n()
  const {
    commandPaletteOpen,
    setCommandPaletteOpen,
    workspaces,
    selectedWorkspaceRoot,
    selectedWorkstreamId,
    setActiveNav,
    selectWorkspace,
    selectWorkstream,
    setActiveTab,
    setCreateProjectOpen,
    setSettingsOpen,
    setCommandPaletteOpen: closePalette,
    refreshCurrentView,
    snapshot
  } = useRailStore()
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const theme = snapshot?.settings.resolvedTheme ?? 'light'
  useEscapeLayer(commandPaletteOpen, () => closePalette(false), {
    priority: ESCAPE_PRIORITY.popover,
    dismissOnModalOpen: true
  })

  useEffect(() => {
    if (!commandPaletteOpen) return
    setQuery('')
    setActiveIndex(0)
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [commandPaletteOpen])

  const workspace = findWorkspace(workspaces, selectedWorkspaceRoot)

  const items = useMemo<PaletteItem[]>(() => {
    const close = (): void => closePalette(false)
    const out: PaletteItem[] = []
    if (workspace) {
      for (const view of PROJECT_VIEWS) {
        out.push({
          id: `view:${view}`,
          kind: 'view',
          group: t('cmd.viewsGroup'),
          label: t(`header.${view}`),
          subtitle: workspace.name,
          keywords: `view ${view} ${t(`header.${view}`)}`,
          icon: VIEW_ICONS[view],
          run: () => {
            selectWorkspace(workspace.root)
            setActiveTab(view)
            close()
          }
        })
      }
    }
    out.push(
      {
        id: 'action:new-workspace',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('cmd.newWorkspace'),
        keywords: 'new workspace create folder 新建 工作区',
        icon: <FolderPlus className="w-3.5 h-3.5" />,
        run: () => {
          setCreateProjectOpen(true)
          close()
        }
      },
      {
        id: 'action:new-workstream',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('cmd.newWorkstream'),
        subtitle: workspace?.name,
        keywords: 'new workstream create 新建 工作流',
        icon: <Plus className="w-3.5 h-3.5" />,
        run: () => {
          setCreateProjectOpen(true, workspace?.root ?? null)
          close()
        }
      },
      {
        id: 'action:inbox',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('sidebar.inbox'),
        keywords: 'inbox global 收件箱',
        icon: <Inbox className="w-3.5 h-3.5" />,
        run: () => {
          setActiveNav('inbox')
          close()
        }
      },
      {
        id: 'action:prs',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('prs.globalTitle'),
        keywords: 'pull requests pr github 全局',
        icon: <GitPullRequest className="w-3.5 h-3.5" />,
        run: () => {
          setActiveNav('pull_requests')
          close()
        }
      },
      {
        id: 'action:refresh',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('cmd.refresh'),
        keywords: 'refresh sync reload 刷新',
        icon: <RefreshCw className="w-3.5 h-3.5" />,
        run: () => {
          void refreshCurrentView()
          close()
        }
      },
      {
        id: 'action:settings',
        kind: 'action',
        group: t('cmd.quickActions'),
        label: t('sidebar.settings'),
        keywords: 'settings preferences 设置',
        icon: <Settings className="w-3.5 h-3.5" />,
        run: () => {
          setSettingsOpen(true)
          close()
        }
      }
    )

    for (const item of workspaces) {
      out.push({
        id: `workspace:${item.root}`,
        kind: 'workspace',
        group: t('cmd.workspacesGroup'),
        label: item.name,
        subtitle: item.root,
        keywords: `workspace ${item.name} ${item.root}`,
        icon: <WorkspaceBadgeIcon id={item.icon} color={item.color} size={18} />,
        run: () => {
          selectWorkspace(item.root)
          close()
        }
      })
      for (const stream of item.workstreams) {
        out.push({
          id: `workstream:${item.root}:${stream.id}`,
          kind: 'workstream',
          group: t('cmd.workstreamsGroup'),
          label: stream.name,
          subtitle: item.name,
          keywords: `workstream ${stream.name} ${item.name} 工作流`,
          icon: (
            <WorkstreamLineIcon id={stream.icon} color={stream.color} size={16} theme={theme} />
          ),
          run: () => {
            selectWorkstream(item.root, stream.id)
            close()
          }
        })
      }
    }
    return out
  }, [
    t,
    workspaces,
    workspace,
    theme,
    setActiveNav,
    selectWorkspace,
    selectWorkstream,
    setActiveTab,
    setCreateProjectOpen,
    setSettingsOpen,
    closePalette,
    refreshCurrentView
  ])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    return items.filter((item) =>
      `${item.label} ${item.subtitle ?? ''} ${item.keywords}`.toLowerCase().includes(needle)
    )
  }, [items, query])

  const grouped = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, PaletteItem[]>()
    for (const item of filtered) {
      if (!map.has(item.group)) {
        map.set(item.group, [])
        order.push(item.group)
      }
      map.get(item.group)!.push(item)
    }
    return order.map((group) => ({ group, items: map.get(group)! }))
  }, [filtered])

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(Math.max(0, filtered.length - 1))
  }, [filtered.length, activeIndex])

  useEffect(() => {
    if (!commandPaletteOpen) return
    const onDocDown = (event: MouseEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-command-palette]')) return
      closePalette(false)
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [commandPaletteOpen, closePalette])

  if (!commandPaletteOpen) return null

  const runAt = (index: number): void => {
    const item = filtered[index]
    if (item) item.run()
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length) setActiveIndex((index) => (index + 1) % filtered.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length) setActiveIndex((index) => (index - 1 + filtered.length) % filtered.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      runAt(activeIndex)
    }
  }

  let flatIndex = -1

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex items-start justify-center pt-[12vh] px-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closePalette(false)
      }}
    >
      <div
        data-command-palette
        role="dialog"
        aria-modal="true"
        aria-label={t('cmd.searchPlaceholder')}
        className="w-full max-w-[560px] rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden flex flex-col"
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center gap-2 px-3.5 h-[44px] border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            placeholder={t('cmd.searchPlaceholder')}
            className="flex-1 min-w-0 bg-transparent outline-none text-[length:var(--fs-base)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
          />
          <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums">
            {filtered.length}
          </span>
        </div>

        <div ref={listRef} className="max-h-[min(58vh,440px)] overflow-y-auto p-1.5">
          {grouped.length === 0 ? (
            <div className="py-10 text-center text-[length:var(--fs-sm)] text-[var(--text-muted)]">
              {t('cmd.noResults')}
            </div>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="mb-1.5 last:mb-0">
                <div className="px-2 py-1 text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
                  {section.group}
                </div>
                {section.items.map((item) => {
                  flatIndex += 1
                  const index = flatIndex
                  const active = index === activeIndex
                  return (
                    <button
                      key={item.id}
                      type="button"
                      ref={(node) => {
                        if (active && node) node.scrollIntoView({ block: 'nearest' })
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => runAt(index)}
                      className={`w-full flex items-center gap-2.5 px-2 py-1.5 rounded-[7px] text-left transition-colors ${
                        active ? 'bg-[var(--bg-active-nav)]' : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span className="w-5 h-5 shrink-0 flex items-center justify-center text-[var(--text-secondary)]">
                        {item.icon}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block truncate text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
                          {item.label}
                        </span>
                        {item.subtitle && (
                          <span className="block truncate text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                            {item.subtitle}
                          </span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        <div className="px-3 py-1.5 border-t border-[var(--border-subtle)] text-[length:var(--fs-xs)] text-[var(--text-muted)] flex items-center justify-between">
          <span>{t('cmd.footerHint')}</span>
          <span className="tabular-nums">
            {selectedWorkstreamId ? `${workspace?.name ?? ''} / ${workspace?.workstreams.find((stream) => stream.id === selectedWorkstreamId)?.name ?? ''}` : ''}
          </span>
        </div>
      </div>
    </div>
  )
}

export type { MessageKey }
