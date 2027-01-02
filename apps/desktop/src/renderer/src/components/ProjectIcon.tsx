import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  ICON_KIT_COLORS,
  groupedIcons,
  getIcon,
  isIconColor,
  normalizeIconId,
  resolveWorkstreamIconColor,
  resolveWorkspaceBadgeBackground,
  searchIconKit,
  type IconKitKind
} from '../../../shared/icon-kit'
import { useI18n } from '../i18n'

export function WorkspaceBadgeIcon({
  id,
  color,
  size = 20,
  className,
  style
}: {
  id?: string | null
  color?: string | null
  size?: number
  className?: string
  style?: React.CSSProperties
}): React.ReactElement {
  const item = getIcon('workspace', normalizeIconId('workspace', id))
  const background = resolveWorkspaceBadgeBackground(item?.id ?? 'cube', isIconColor(color) ? color : null)
  const markup = item?.svg ?? ''
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      style={style}
      aria-hidden="true"
      data-icon-kind="workspace"
      data-icon-id={item?.id}
    >
      <rect x="0" y="0" width="24" height="24" rx="5.75" fill={background} />
      <path
        d="M5.7 0.6h12.6"
        stroke="#fff"
        strokeOpacity=".08"
        strokeWidth=".55"
        strokeLinecap="round"
        fill="none"
      />
      <g
        transform="translate(4 4) scale(.666667)"
        color="#FFFCF6"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        dangerouslySetInnerHTML={{ __html: markup }}
      />
    </svg>
  )
}

export function WorkstreamLineIcon({
  id,
  color,
  size = 16,
  theme = 'light',
  className,
  style
}: {
  id?: string | null
  color?: string | null
  size?: number
  theme?: 'light' | 'dark'
  className?: string
  style?: React.CSSProperties
}): React.ReactElement {
  const item = getIcon('workstream', normalizeIconId('workstream', id))
  const stroke = resolveWorkstreamIconColor(item?.id ?? 'project', color, theme)
  const markup = item?.svg ?? ''
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      style={{ color: stroke, ...style }}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon-kind="workstream"
      data-icon-id={item?.id}
    >
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        dangerouslySetInnerHTML={{ __html: markup }}
      />
    </svg>
  )
}

/** Compatibility wrapper: workspaces use the badge, workstreams the line icon. */
export function ProjectIcon({
  id,
  kind = 'workspace',
  color,
  size = 16,
  className,
  style
}: {
  id?: string | null
  kind?: IconKitKind
  color?: string | null
  size?: number
  className?: string
  style?: React.CSSProperties
}): React.ReactElement {
  if (kind === 'workstream') {
    return <WorkstreamLineIcon id={id} color={color} size={size} className={className} style={style} />
  }
  return <WorkspaceBadgeIcon id={id} color={color} size={size} className={className} style={style} />
}

export function IconPicker({
  kind,
  iconId,
  colorId,
  onPickIcon,
  onPickColor,
  onClose,
  align = 'left',
  style
}: {
  kind: IconKitKind
  iconId: string
  colorId?: string | null
  onPickIcon: (id: string) => void
  onPickColor: (color: string) => void
  onClose: () => void
  align?: 'left' | 'right'
  style?: React.CSSProperties
}): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const theme = useRailTheme()
  const zh = resolvedLanguage === 'zh-CN'
  const selectedColor = isIconColor(colorId) ? colorId : null

  useEffect(() => {
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    const onPointerDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const sections = useMemo(() => groupedIcons(kind, query), [kind, query])
  const matches = useMemo(() => searchIconKit(kind, query).length, [kind, query])

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t(kind === 'workspace' ? 'iconPicker.chooseWorkspaceIcon' : 'iconPicker.chooseWorkstreamIcon')}
      data-icon-picker={kind}
      style={style}
      className={`z-50 w-[304px] max-w-[calc(100vw-16px)] p-2.5 rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[length:var(--fs-meta)] text-[var(--text-primary)] ${
        style ? '' : `absolute top-full mt-1.5 ${align === 'right' ? 'right-0' : 'left-0'}`
      }`}
    >
      <div className="relative mb-2.5">
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('iconPicker.searchPlaceholder')}
          aria-label={t('iconPicker.searchPlaceholder')}
          className="w-full h-[30px] pl-2.5 pr-7 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none text-[length:var(--fs-sm)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label={t('common.clear')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-5 h-5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            ×
          </button>
        )}
      </div>

      <div className="mb-2">
        <div className="px-0.5 mb-1.5 text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
          {t('iconPicker.colors')}
        </div>
        <div className="flex items-center gap-1.5 px-0.5">
          {ICON_KIT_COLORS.map((color) => {
            const active = selectedColor === color.id
            return (
              <button
                key={color.id}
                type="button"
                title={zh ? color.label : color.labelEn}
                aria-label={zh ? color.label : color.labelEn}
                aria-pressed={active}
                onClick={() => onPickColor(color.id)}
                className={`w-[22px] h-[22px] rounded-full flex items-center justify-center transition-transform hover:scale-110 ${
                  active ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-elevated)]' : ''
                }`}
              >
                <span
                  className="block w-[18px] h-[18px] rounded-full"
                  style={{ backgroundColor: kind === 'workspace' ? color.hex : (theme === 'dark' ? color.dark : color.hex) }}
                />
              </button>
            )
          })}
        </div>
      </div>

      <div className="max-h-[276px] overflow-y-auto pr-0.5 -mr-0.5">
        {sections.length === 0 || matches === 0 ? (
          <div className="py-6 text-center text-[length:var(--fs-sm)] text-[var(--text-muted)]">
            {t('iconPicker.noResults')}
          </div>
        ) : (
          sections.map(({ group, items }) => (
            <section key={group.id} className="mb-2.5 last:mb-0">
              <div className="px-0.5 mb-1 text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
                {zh ? group.label : group.labelEn}
              </div>
              <div className="grid grid-cols-6 gap-1">
                {items.map((item) => {
                  const active = normalizeIconId(kind, item.id) === normalizeIconId(kind, iconId)
                  return (
                    <button
                      key={`${kind}:${item.id}`}
                      type="button"
                      title={zh ? item.label : item.labelEn}
                      aria-label={zh ? item.label : item.labelEn}
                      aria-pressed={active}
                      data-icon-choice={`${kind}:${item.id}`}
                      onClick={() => onPickIcon(item.id)}
                      className={`h-[40px] rounded-[8px] flex items-center justify-center transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/40'
                          : 'hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {kind === 'workspace' ? (
                        <WorkspaceBadgeIcon id={item.id} color={selectedColor ?? undefined} size={22} />
                      ) : (
                        <WorkstreamLineIcon id={item.id} color={selectedColor ?? undefined} size={19} theme={theme} />
                      )}
                    </button>
                  )
                })}
              </div>
            </section>
          ))
        )}
      </div>

      {kind === 'workspace' && !selectedColor && (
        <div className="mt-1.5 pt-1.5 border-t border-[var(--border-subtle)] text-[length:var(--fs-xs)] text-[var(--text-muted)]">
          {t('iconPicker.defaultBackgroundHint')}
        </div>
      )}
    </div>
  )
}

function useRailTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  )
  useEffect(() => {
    const root = document.documentElement
    const update = (): void => setTheme(root.classList.contains('dark') ? 'dark' : 'light')
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])
  return theme
}
