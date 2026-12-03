import React, { useMemo, useState } from 'react'
import {
  FolderKanban,
  Kanban,
  List,
  Monitor,
  Moon,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Type
} from 'lucide-react'
import { useRailStore } from '../store/useRailStore'
import { StatusIcon } from './StatusIcons'

export function CommandPalette(): React.ReactElement | null {
  const {
    snapshot,
    commandPaletteOpen,
    setCommandPaletteOpen,
    selectProject,
    selectIssue,
    openCreateIssueModal,
    setCreateProjectOpen,
    setActiveTab,
    viewLayout,
    setViewLayout,
    syncAll,
    setTheme,
    setFontSize,
    toggleAlwaysOnTop,
    toggleCompactWidth
  } = useRailStore()

  const [query, setQuery] = useState('')

  const close = (): void => {
    setQuery('')
    setCommandPaletteOpen(false)
  }

  const q = query.trim().toLowerCase()

  const matchingProjects = useMemo(() => {
    if (!snapshot) return []
    return snapshot.projects
      .filter((p) => !p.closed && (!q || p.title.toLowerCase().includes(q)))
      .slice(0, 6)
  }, [snapshot, q])

  const matchingIssues = useMemo(() => {
    if (!snapshot) return []
    return snapshot.issues
      .filter(
        (i) =>
          !q ||
          i.title.toLowerCase().includes(q) ||
          `#${i.number}`.includes(q) ||
          i.repoNameWithOwner.toLowerCase().includes(q)
      )
      .slice(0, 12)
  }, [snapshot, q])

  if (!commandPaletteOpen || !snapshot) return null

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-start justify-center pt-20 p-4"
      onClick={close}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-strong)] shadow-[var(--shadow-popover)] overflow-hidden"
      >
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close()
            }}
            placeholder="搜索 Issue、切换 Project、调整主题/字号..."
            className="flex-1 bg-transparent text-[var(--fs-base)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-96 overflow-y-auto p-2 space-y-3">
          {!q && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)] uppercase">
                快捷操作
              </div>
              <button
                onClick={() => {
                  close()
                  openCreateIssueModal()
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <Plus className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>新建 Issue</span>
                </span>
                <kbd className="text-[10px] text-[var(--text-muted)] font-mono">C</kbd>
              </button>
              <button
                onClick={() => {
                  close()
                  setCreateProjectOpen(true)
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <FolderKanban className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>新建 Project（反向同步 GitHub）</span>
              </button>
              <button
                onClick={() => {
                  setViewLayout(viewLayout === 'board' ? 'list' : 'board')
                  setActiveTab('issues')
                  close()
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  {viewLayout === 'board' ? (
                    <List className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  ) : (
                    <Kanban className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  )}
                  <span>切换到 {viewLayout === 'board' ? 'List 列表' : 'Board 看板'}视图</span>
                </span>
                <kbd className="text-[10px] text-[var(--text-muted)] font-mono">V</kbd>
              </button>
              <button
                onClick={() => {
                  void setTheme('system')
                  close()
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Monitor className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>主题：跟随 macOS 系统</span>
              </button>
              <button
                onClick={() => {
                  void setTheme('light')
                  close()
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Sun className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>主题：浅色模式 (Light)</span>
              </button>
              <button
                onClick={() => {
                  void setTheme('dark')
                  close()
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Moon className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>主题：深色模式 (Dark)</span>
              </button>
              <button
                onClick={() => {
                  const order = ['sm', 'md', 'lg'] as const
                  const idx = order.indexOf(snapshot.settings.fontSize)
                  void setFontSize(order[(idx + 1) % order.length])
                  close()
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <Type className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>循环切换字体大小（当前：{snapshot.settings.fontSize}）</span>
                </span>
                <kbd className="text-[10px] text-[var(--text-muted)] font-mono">⌘+ / ⌘-</kbd>
              </button>
              <button
                onClick={() => {
                  void toggleAlwaysOnTop()
                  close()
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <Pin className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>切换窗口置顶悬浮</span>
              </button>
              <button
                onClick={() => {
                  void toggleCompactWidth()
                  close()
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="w-3.5 h-3.5 inline-block text-center text-[var(--text-muted)]">
                  ⇆
                </span>
                <span>切换窄栏伴随模式 (430px / 1240px)</span>
              </button>
              <button
                onClick={() => {
                  void syncAll()
                  close()
                }}
                className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              >
                <span className="flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                  <span>立即与 GitHub 双向同步</span>
                </span>
                <kbd className="text-[10px] text-[var(--text-muted)] font-mono">⌘R</kbd>
              </button>
            </div>
          )}

          {matchingProjects.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)] uppercase">
                Projects
              </div>
              {matchingProjects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => {
                    selectProject(p.id)
                    close()
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex items-center gap-2">
                    <FolderKanban className="w-3.5 h-3.5 text-[#E5A00D]" />
                    <span>{p.title}</span>
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)]">{p.accountLogin}</span>
                </button>
              ))}
            </div>
          )}

          {matchingIssues.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-2 py-1 text-[10.5px] font-medium text-[var(--text-muted)] uppercase">
                Issues
              </div>
              {matchingIssues.map((i) => (
                <button
                  key={i.projectItemId}
                  onClick={() => {
                    selectProject(i.projectId)
                    selectIssue(i.projectItemId)
                    close()
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-[var(--fs-sm)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <StatusIcon statusName={i.statusName} size={13} />
                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                      #{i.number}
                    </span>
                    <span className="truncate">{i.title}</span>
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">
                    {i.accountLogin}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
