import { useEffect, useRef, useState } from 'react'
import {
  Activity,
  Bot,
  ChevronDown,
  Files,
  GitPullRequest,
  Inbox,
  LayoutDashboard,
  ListTodo
} from 'lucide-react'
import { projectTabs, type ProjectView } from '../../../shared/project-navigation'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

const TAB_ICONS: Record<ProjectView, React.ReactNode> = {
  overview: <LayoutDashboard className="w-3.5 h-3.5" />,
  activity: <Activity className="w-3.5 h-3.5" />,
  tasks: <ListTodo className="w-3.5 h-3.5" />,
  agents: <Bot className="w-3.5 h-3.5" />,
  inbox: <Inbox className="w-3.5 h-3.5" />,
  prs: <GitPullRequest className="w-3.5 h-3.5" />,
  files: <Files className="w-3.5 h-3.5" />
}

export function ProjectTabs({ width }: { width: number }): React.ReactElement {
  const { t } = useI18n()
  const active = useRailStore((s) => s.activeTab)
  const select = useRailStore((s) => s.setActiveTab)
  const { visible, overflow } = projectTabs(width)
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => setOpen(false), [width, active])
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent): void => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setOpen(false)
      menu.current?.querySelector('button')?.focus()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const style = (selected: boolean): string =>
    `h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-medium whitespace-nowrap transition-colors hover:bg-[var(--bg-hover)] ${
      selected
        ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
        : 'text-[var(--text-secondary)]'
    }`

  const button = (view: ProjectView): React.ReactElement => (
    <button
      key={view}
      className={style(active === view)}
      aria-pressed={active === view}
      onClick={() => {
        setOpen(false)
        select(view)
      }}
    >
      {TAB_ICONS[view]}
      <span>{t(`header.${view}`)}</span>
    </button>
  )

  const inMenu = overflow.includes(active)
  return (
    <nav className="flex items-center gap-0.5" aria-label={t('header.projectViews')}>
      {visible.map(button)}
      {overflow.length > 0 && (
        <div ref={menu} className="relative">
          <button
            className={style(inMenu)}
            aria-expanded={open}
            title={t('header.more')}
            onClick={() => setOpen(!open)}
          >
            {inMenu ? t(`header.${active}`) : t('header.more')}
            <ChevronDown className="w-3 h-3" />
          </button>
          {open && (
            <div className="absolute top-full right-0 mt-1 p-1 min-w-32 flex flex-col items-stretch bg-[var(--bg-elevated)] rounded-lg shadow-[var(--shadow-popover)] z-30">
              {overflow.map(button)}
            </div>
          )}
        </div>
      )}
    </nav>
  )
}
