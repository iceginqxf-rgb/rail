import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Check,
  ChevronDown,
  Columns2,
  FolderKanban,
  Kanban,
  Languages,
  List,
  Magnet,
  Monitor,
  Moon,
  Pin,
  Plus,
  RefreshCw,
  Sun,
  Type,
  X
} from 'lucide-react'
import type { RailIssue, RailProject } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { formatTimeInStatus, StatusIcon } from './StatusIcons'

type PaletteScope = 'all' | 'issues' | 'projects' | 'commands'

const PROJECT_COLORS = ['#E5A00D', '#3E63DD', '#22A06B', '#E5484D', '#4B6E9B', '#F76B15']

function projectBadgeColor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0
  }
  return PROJECT_COLORS[Math.abs(hash) % PROJECT_COLORS.length]
}

interface CommandItem {
  id: string
  label: string
  keywords: string
  icon: React.ReactNode
  shortcuts?: string[]
  run: () => void
}

type PaletteEntry =
  | { kind: 'command'; key: string; command: CommandItem }
  | { kind: 'project'; key: string; project: RailProject }
  | { kind: 'issue'; key: string; issue: RailIssue; projectTitle: string | null }

interface PaletteSection {
  id: string
  title: string
  items: PaletteEntry[]
}

export function CommandPalette(): React.ReactElement | null {
  const {
    snapshot,
    commandPaletteOpen,
    setCommandPaletteOpen,
    selectProject,
    selectIssue,
    openCreateIssueModal,
    setCreateProjectOpen,
    activeNav,
    selectedProjectId,
    setActiveTab,
    viewLayout,
    setViewLayout,
    refreshCurrentView,
    setTheme,
    setFontSize,
    toggleAlwaysOnTop,
    toggleCompactWidth,
    dockState,
    detachFromApp
  } = useRailStore()

  const { setLanguage, t, resolvedLanguage: lang } = useI18n()

  const scopes = useMemo<{ id: PaletteScope; label: string; placeholder: string }[]>(
    () => [
      { id: 'all', label: t('cmd.scopeAll'), placeholder: t('cmd.scopeAllPlaceholder') },
      ...(activeNav === 'project' ? [
        { id: 'issues' as const, label: t('header.issues'), placeholder: t('cmd.scopeIssuesPlaceholder') }
      ] : []),
      { id: 'projects', label: t('sidebar.projects'), placeholder: t('cmd.scopeProjectsPlaceholder') },
      {
        id: 'commands',
        label: t('cmd.scopeCommands'),
        placeholder: t('cmd.scopeCommandsPlaceholder')
      }
    ],
    [activeNav, t]
  )

  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<PaletteScope>('all')
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)

  const inputRef = useRef<HTMLInputElement>(null)
  const scopeRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([])

  const close = useCallback((): void => {
    setQuery('')
    setScope('all')
    setScopeMenuOpen(false)
    setActiveIdx(0)
    setCommandPaletteOpen(false)
  }, [setCommandPaletteOpen])

  useEffect(() => {
    if (!commandPaletteOpen) return
    setQuery('')
    setScope('all')
    setScopeMenuOpen(false)
    setActiveIdx(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [commandPaletteOpen])

  useEffect(() => {
    if (!scopeMenuOpen) return
    const onMouseDown = (e: MouseEvent): void => {
      if (scopeRef.current && !scopeRef.current.contains(e.target as Node)) {
        setScopeMenuOpen(false)
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [scopeMenuOpen])

  const q = query.trim().toLowerCase()

  const commands = useMemo<CommandItem[]>(() => {
    if (!snapshot) return []
    const items: CommandItem[] = [
      {
        id: 'create-issue',
        label: t('cmd.newIssue'),
        keywords: 'create new issue xinjian renwu 创建任务',
        icon: <Plus className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        shortcuts: ['C'],
        run: () => {
          close()
          openCreateIssueModal()
        }
      },
      {
        id: 'create-project',
        label: t('cmd.newProject'),
        keywords: 'create new project github xinjian xiangmu 创建项目',
        icon: <FolderKanban className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          close()
          setCreateProjectOpen(true)
        }
      },
      {
        id: 'toggle-view',
        label: viewLayout === 'board' ? t('cmd.switchToList') : t('cmd.switchToBoard'),
        keywords: 'toggle list board view layout qiehuan liebiao kanban 视图',
        icon:
          viewLayout === 'board' ? (
            <List className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
          ) : (
            <Kanban className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
          ),
        shortcuts: ['V'],
        run: () => {
          setViewLayout(viewLayout === 'board' ? 'list' : 'board')
          setActiveTab('tasks')
          close()
        }
      },
      {
        id: 'refresh',
        label: t('cmd.refresh'),
        keywords: 'sync refresh github tongbu shuaxin 同步',
        icon: <RefreshCw className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        shortcuts: ['⌘R'],
        run: () => {
          void refreshCurrentView()
          close()
        }
      },
      {
        id: 'theme-system',
        label: t('cmd.themeSystem'),
        keywords: 'theme system auto macos zhuti gensui xitong 主题',
        icon: <Monitor className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          void setTheme('system')
          close()
        }
      },
      {
        id: 'theme-light',
        label: t('cmd.themeLight'),
        keywords: 'theme light qianse zhuti baitian 浅色 主题',
        icon: <Sun className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          void setTheme('light')
          close()
        }
      },
      {
        id: 'theme-dark',
        label: t('cmd.themeDark'),
        keywords: 'theme dark shense zhuti heiye 深色 主题',
        icon: <Moon className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          void setTheme('dark')
          close()
        }
      },
      {
        id: 'lang-zh',
        label: t('cmd.langZh'),
        keywords: 'language chinese zh zhongwen yuyan 中文 简体 语言',
        icon: <Languages className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          setLanguage('zh-CN')
          close()
        }
      },
      {
        id: 'lang-en',
        label: t('cmd.langEn'),
        keywords: 'language english en yingwen yuyan 英文 语言',
        icon: <Languages className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          setLanguage('en-US')
          close()
        }
      },
      {
        id: 'lang-system',
        label: t('cmd.langSystem'),
        keywords: 'language system auto locale yuyan gensui 系统 语言',
        icon: <Languages className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          setLanguage('system')
          close()
        }
      },
      {
        id: 'cycle-font-size',
        label: t('cmd.cycleFont', { size: snapshot.settings.fontSize }),
        keywords: 'font size zoom zihao ziti 字号 字体',
        icon: <Type className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        shortcuts: ['⌘+', '⌘-'],
        run: () => {
          const order = ['sm', 'md', 'lg'] as const
          const idx = order.indexOf(snapshot.settings.fontSize)
          void setFontSize(order[(idx + 1) % order.length])
          close()
        }
      },
      {
        id: 'toggle-pin',
        label: t('cmd.togglePin'),
        keywords: 'pin always on top zhiding xuanfu 置顶',
        icon: <Pin className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          void toggleAlwaysOnTop()
          close()
        }
      }
    ]

    if (dockState?.enabled) {
      items.push({
        id: 'detach-dock',
        label: t('cmd.detach', { app: dockState.targetAppName ?? dockState.targetBundleId ?? '' }),
        keywords: 'detach undock tiepu xifu 取消贴附 吸附',
        icon: <Magnet className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
        run: () => {
          void detachFromApp()
          close()
        }
      })
    }

    items.push({
      id: 'toggle-compact',
      label: t('cmd.toggleCompact'),
      keywords: 'compact width narrow bansui zhaikuan 窄栏 伴随',
      icon: <Columns2 className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />,
      run: () => {
        void toggleCompactWidth()
        close()
      }
    })

    return activeNav === 'project' ? items : items.filter(item =>
      item.id !== 'create-issue' && item.id !== 'toggle-view')
  }, [
    snapshot,
    viewLayout,
    activeNav,
    dockState,
    close,
    openCreateIssueModal,
    setCreateProjectOpen,
    setViewLayout,
    setActiveTab,
    refreshCurrentView,
    setTheme,
    setLanguage,
    setFontSize,
    toggleAlwaysOnTop,
    detachFromApp,
    toggleCompactWidth,
    t
  ])

  const matchingCommands = useMemo(() => {
    if (!q) return commands
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || c.keywords.toLowerCase().includes(q)
    )
  }, [commands, q])

  const projectsById = useMemo(() => {
    const map = new Map<string, RailProject>()
    for (const p of snapshot?.projects ?? []) {
      map.set(p.id, p)
    }
    return map
  }, [snapshot?.projects])

  const matchingProjects = useMemo(() => {
    if (!snapshot) return []
    const openProjects = snapshot.projects.filter((p) => !p.closed)
    const filtered = q
      ? openProjects.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.accountLogin.toLowerCase().includes(q)
        )
      : openProjects
    return filtered.slice(0, scope === 'projects' ? 20 : q ? 6 : 5)
  }, [snapshot, q, scope])

  const matchingIssues = useMemo(() => {
    if (!snapshot || !selectedProjectId) return []
    const issues = snapshot.issues.filter(issue => issue.projectId === selectedProjectId)
    const numericTarget = q.startsWith('#') ? q.slice(1) : q
    const isNumericQuery = /^\d+$/.test(numericTarget)

    if (!q) {
      return issues
        .filter((i) => i.state === 'OPEN')
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, scope === 'issues' ? 20 : 6)
    }

    return issues
      .filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          `#${i.number}`.includes(q) ||
          i.repoNameWithOwner.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        if (isNumericQuery) {
          const aExact = String(a.number) === numericTarget ? 1 : 0
          const bExact = String(b.number) === numericTarget ? 1 : 0
          if (aExact !== bExact) return bExact - aExact
        }
        return b.updatedAt.localeCompare(a.updatedAt)
      })
      .slice(0, scope === 'issues' ? 20 : 10)
  }, [snapshot, selectedProjectId, q, scope])

  const sections = useMemo<PaletteSection[]>(() => {
    const cmdEntries: PaletteEntry[] = matchingCommands.map((command) => ({
      kind: 'command',
      key: `cmd:${command.id}`,
      command
    }))
    const projectEntries: PaletteEntry[] = matchingProjects.map((project) => ({
      kind: 'project',
      key: `proj:${project.id}`,
      project
    }))
    const issueEntries: PaletteEntry[] = matchingIssues.map((issue) => ({
      kind: 'issue',
      key: `issue:${issue.projectItemId}`,
      issue,
      projectTitle: projectsById.get(issue.projectId)?.title ?? null
    }))

    const list: PaletteSection[] = []
    if (scope === 'commands') {
      if (cmdEntries.length > 0) {
        list.push({ id: 'commands', title: t('cmd.quickActions'), items: cmdEntries })
      }
      return list
    }
    if (scope === 'projects') {
      if (projectEntries.length > 0) {
        list.push({ id: 'projects', title: t('sidebar.projects'), items: projectEntries })
      }
      return list
    }
    if (scope === 'issues') {
      if (issueEntries.length > 0) {
        list.push({
          id: 'issues',
          title: q ? t('header.issues') : t('cmd.recentUpdates'),
          items: issueEntries
        })
      }
      return list
    }

    // scope === 'all'
    if (q) {
      if (issueEntries.length > 0) {
        list.push({ id: 'issues', title: t('header.issues'), items: issueEntries })
      }
      if (projectEntries.length > 0) {
        list.push({ id: 'projects', title: t('sidebar.projects'), items: projectEntries })
      }
      if (cmdEntries.length > 0) {
        list.push({ id: 'commands', title: t('cmd.quickActions'), items: cmdEntries })
      }
    } else {
      if (cmdEntries.length > 0) {
        list.push({ id: 'commands', title: t('cmd.quickActions'), items: cmdEntries })
      }
      if (projectEntries.length > 0) {
        list.push({ id: 'projects', title: t('sidebar.projects'), items: projectEntries })
      }
      if (issueEntries.length > 0) {
        list.push({ id: 'issues', title: t('cmd.recentUpdates'), items: issueEntries })
      }
    }
    return list
  }, [scope, q, matchingCommands, matchingProjects, matchingIssues, projectsById, t])

  const flatItems = useMemo(() => sections.flatMap((s) => s.items), [sections])

  const entryIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    flatItems.forEach((item, idx) => map.set(item.key, idx))
    return map
  }, [flatItems])

  useEffect(() => {
    setActiveIdx(0)
  }, [query, scope])

  useEffect(() => {
    if (flatItems.length === 0) {
      setActiveIdx(0)
      return
    }
    if (activeIdx >= flatItems.length) {
      setActiveIdx(flatItems.length - 1)
    }
  }, [flatItems.length, activeIdx])

  useEffect(() => {
    if (!commandPaletteOpen) return
    rowRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' })
  }, [commandPaletteOpen, activeIdx])

  const executeEntry = useCallback(
    (entry: PaletteEntry): void => {
      if (entry.kind === 'command') {
        entry.command.run()
        return
      }
      if (entry.kind === 'project') {
        selectProject(entry.project.id)
        close()
        return
      }
      selectProject(entry.issue.projectId)
      selectIssue(entry.issue.projectItemId)
      close()
    },
    [selectProject, selectIssue, close]
  )

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Tab') {
      e.preventDefault()
      const idx = scopes.findIndex((s) => s.id === scope)
      setScope(scopes[(idx + 1) % scopes.length].id)
      setScopeMenuOpen(false)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (flatItems.length > 0) {
        setActiveIdx((idx) => (idx + 1) % flatItems.length)
      }
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (flatItems.length > 0) {
        setActiveIdx((idx) => (idx - 1 + flatItems.length) % flatItems.length)
      }
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const target = flatItems[activeIdx]
      if (target) {
        executeEntry(target)
      }
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (scopeMenuOpen) {
        setScopeMenuOpen(false)
      } else {
        close()
      }
    }
  }

  if (!commandPaletteOpen || !snapshot) return null

  const activeScopeMeta = scopes.find((s) => s.id === scope) ?? scopes[0]

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 dark:bg-black/60 backdrop-blur-[2px] flex items-start justify-center pt-[8vh] sm:pt-[12vh] px-2.5 sm:px-4"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] rounded-[14px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden select-none"
      >
        {/* Top bar: Scope Pill + Search Input + Esc */}
        <div className="flex items-center gap-2.5 px-3 py-2.5 border-b border-[var(--border-subtle)]">
          <div ref={scopeRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setScopeMenuOpen((v) => !v)}
              className="h-[26px] px-2.5 rounded-full bg-[var(--bg-active-nav)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] inline-flex items-center gap-1 text-[12px] font-medium text-[var(--text-primary)] transition-colors"
              title={t('cmd.scopeBtnTooltip')}
            >
              <span>{activeScopeMeta.label}</span>
              <ChevronDown className="w-3 h-3 text-[var(--text-muted)]" />
            </button>

            {scopeMenuOpen && (
              <div className="absolute left-0 top-[32px] z-20 w-[132px] rounded-[8px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-1 space-y-0.5">
                {scopes.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => {
                      setScope(opt.id)
                      setScopeMenuOpen(false)
                      inputRef.current?.focus()
                    }}
                    className={`w-full h-[28px] px-2 rounded-[6px] flex items-center justify-between text-[12px] font-medium transition-colors ${
                      scope === opt.id
                        ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {scope === opt.id && (
                      <Check className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={activeScopeMeta.placeholder}
            className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-ui)] outline-none"
          />

          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              title={t('cmd.clearSearch')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}

          <kbd className="inline-flex items-center justify-center h-[20px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-muted)] shrink-0">
            Esc
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-[420px] overflow-y-auto p-1.5 space-y-1.5">
          {flatItems.length === 0 ? (
            <div className="py-10 text-center text-[12px] font-medium text-[var(--text-muted)]">
              {t('cmd.noResults')}
            </div>
          ) : (
            sections.map((section, sectionIdx) => (
              <div key={section.id} className="space-y-0.5">
                <div
                  className={`px-2.5 pb-1 flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)] ${
                    sectionIdx === 0 ? 'pt-0.5' : 'pt-2'
                  }`}
                >
                  <span>{section.title}</span>
                  {sectionIdx === 0 && (
                    <span className="hidden sm:inline text-[10.5px] font-medium text-[var(--text-muted)]">
                      {t('cmd.footerHint')}
                    </span>
                  )}
                </div>

                {section.items.map((entry) => {
                  const idx = entryIndexMap.get(entry.key) ?? 0
                  const isActive = idx === activeIdx
                  const baseRowClass = `w-full h-[36px] px-2.5 rounded-[8px] flex items-center justify-between gap-3 text-left transition-colors ${
                    isActive
                      ? 'bg-[var(--bg-active-nav)] ring-1 ring-inset ring-[var(--border-subtle)]'
                      : 'hover:bg-[var(--bg-hover)]'
                  }`

                  if (entry.kind === 'command') {
                    const { command } = entry
                    return (
                      <button
                        key={entry.key}
                        ref={(el) => {
                          rowRefs.current[idx] = el
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => executeEntry(entry)}
                        className={baseRowClass}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {command.icon}
                          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                            {command.label}
                          </span>
                        </span>

                        {command.shortcuts && command.shortcuts.length > 0 && (
                          <span className="flex items-center gap-1 shrink-0">
                            {command.shortcuts.map((sc) => (
                              <kbd
                                key={sc}
                                className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10.5px] font-semibold text-[var(--text-secondary)] font-mono"
                              >
                                {sc}
                              </kbd>
                            ))}
                          </span>
                        )}
                      </button>
                    )
                  }

                  if (entry.kind === 'project') {
                    const { project } = entry
                    return (
                      <button
                        key={entry.key}
                        ref={(el) => {
                          rowRefs.current[idx] = el
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIdx(idx)}
                        onClick={() => executeEntry(entry)}
                        className={baseRowClass}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Box
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: projectBadgeColor(project.id) }}
                          />
                          <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                            {project.title}
                          </span>
                          <span className="text-[11px] font-medium text-[var(--text-muted)] shrink-0 truncate">
                            {project.accountLogin}
                          </span>
                        </span>

                        <span className="tabular-nums text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                          {project.itemCount}
                        </span>
                      </button>
                    )
                  }

                  const { issue, projectTitle } = entry
                  return (
                    <button
                      key={entry.key}
                      ref={(el) => {
                        rowRefs.current[idx] = el
                      }}
                      type="button"
                      onMouseEnter={() => setActiveIdx(idx)}
                      onClick={() => executeEntry(entry)}
                      className={baseRowClass}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <StatusIcon statusName={issue.statusName} size={14} />
                        <span className="font-mono text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                          #{issue.number}
                        </span>
                        <span className="text-[13px] font-medium text-[var(--text-primary)] truncate">
                          {issue.title}
                        </span>
                        {projectTitle && (
                          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] shrink-0 max-w-[140px]">
                            <Box className="w-3 h-3 shrink-0" />
                            <span className="truncate">{projectTitle}</span>
                          </span>
                        )}
                      </span>

                      <span className="tabular-nums text-[11px] font-medium text-[var(--text-muted)] shrink-0">
                        {formatTimeInStatus(issue.updatedAt, lang)}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
