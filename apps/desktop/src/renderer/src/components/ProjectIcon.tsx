import React, { useEffect, useRef } from 'react'
import {
  Box,
  Compass,
  Cpu,
  FileText,
  GitBranch,
  Layers,
  Rocket,
  Settings,
  Shield,
  Star,
  Terminal,
  Zap,
  type LucideIcon
} from 'lucide-react'
import {
  PROJECT_ICON_IDS,
  normalizeProjectIconId,
  type ProjectIconId
} from '../../../shared/project-views'
import { useI18n, type MessageKey } from '../i18n'

const ICONS: Record<ProjectIconId, LucideIcon> = {
  cube: Box,
  terminal: Terminal,
  branch: GitBranch,
  rocket: Rocket,
  layers: Layers,
  compass: Compass,
  chip: Cpu,
  star: Star,
  file: FileText,
  bolt: Zap,
  shield: Shield,
  gear: Settings
}

const ICON_LABEL_KEYS: Record<ProjectIconId, MessageKey> = {
  cube: 'projectIcon.cube',
  terminal: 'projectIcon.terminal',
  branch: 'projectIcon.branch',
  rocket: 'projectIcon.rocket',
  layers: 'projectIcon.layers',
  compass: 'projectIcon.compass',
  chip: 'projectIcon.chip',
  star: 'projectIcon.star',
  file: 'projectIcon.file',
  bolt: 'projectIcon.bolt',
  shield: 'projectIcon.shield',
  gear: 'projectIcon.gear'
}

export function ProjectIcon({
  id,
  size = 16,
  className,
  style
}: {
  id?: string | null
  size?: number
  className?: string
  style?: React.CSSProperties
}): React.ReactElement {
  const Icon = ICONS[normalizeProjectIconId(id)]
  return (
    <Icon
      width={size}
      height={size}
      strokeWidth={1.8}
      className={className}
      style={style}
      aria-hidden="true"
    />
  )
}

export function ProjectIconPicker({
  currentId,
  onPick,
  onClose,
  align = 'left'
}: {
  currentId: ProjectIconId
  onPick: (id: ProjectIconId) => void
  onClose: () => void
  align?: 'left' | 'right'
}): React.ReactElement {
  const { t } = useI18n()
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t('overview.changeIcon')}
      className={`absolute top-full mt-1.5 z-50 w-[188px] p-2 rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] grid grid-cols-4 gap-1 ${
        align === 'right' ? 'right-0' : 'left-0'
      }`}
    >
      {PROJECT_ICON_IDS.map((id) => {
        const label = t(ICON_LABEL_KEYS[id])
        const selected = id === currentId
        return (
          <button
            key={id}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={selected}
            onClick={() => onPick(id)}
            className={`w-9 h-9 rounded-[8px] flex items-center justify-center transition-colors ${
              selected
                ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <ProjectIcon id={id} size={18} />
          </button>
        )
      })}
    </div>
  )
}
