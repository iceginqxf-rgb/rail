import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { projectTabs, type ProjectView } from '../../../shared/project-navigation'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

export function ProjectTabs({ width }: { width: number }) {
  const { t } = useI18n()
  const active = useRailStore(s => s.activeTab)
  const select = useRailStore(s => s.setActiveTab)
  const { visible, overflow } = projectTabs(width)
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => setOpen(false), [width, active])
  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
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
  const style = (selected: boolean) =>
    `h-7 px-2 rounded-md text-[length:var(--fs-ui)] font-medium whitespace-nowrap hover:bg-[var(--bg-hover)] ${selected
      ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
      : 'text-[var(--text-secondary)]'}`
  const button = (view: ProjectView) => (
    <button key={view} className={style(active === view)} aria-pressed={view === active}
      onClick={() => { setOpen(false); select(view) }}>{t(`header.${view}`)}</button>
  )
  const inMenu = overflow.includes(active)
  return (
    <nav className="flex items-center gap-0.5">
      {visible.map(button)}
      {overflow.length > 0 && (
        <div ref={menu} className="relative">
          <button className={style(inMenu)} aria-expanded={open} title={t('header.more')}
            onClick={() => setOpen(!open)}>
            {inMenu ? t(`header.${active}`) : t('header.more')}
            <ChevronDown className="inline w-3 h-3 ml-1" />
          </button>
          {open && <div className="absolute top-full right-0 mt-1 p-1 min-w-32 flex flex-col items-stretch bg-[var(--bg-elevated)] rounded-lg shadow-[var(--shadow-popover)]">
            {overflow.map(button)}
          </div>}
        </div>
      )}
    </nav>
  )
}
