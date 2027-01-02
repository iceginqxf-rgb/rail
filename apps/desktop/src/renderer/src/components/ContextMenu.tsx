import React, { useEffect, useRef } from 'react'
import { ESCAPE_PRIORITY } from '../../../shared/escape-stack'
import { useEscapeLayer } from '../hooks/useEscapeLayer'

export interface ContextMenuItem {
  id: string
  label: string
  icon?: React.ReactNode
  danger?: boolean
  disabled?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

export function ContextMenu({
  x,
  y,
  items,
  onClose,
  ariaLabel
}: {
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
  ariaLabel?: string
}): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  useEscapeLayer(true, onClose, { priority: ESCAPE_PRIORITY.menu, dismissOnModalOpen: true })

  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose()
    }
    const onScrollOrResize = (): void => onClose()
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('blur', onScrollOrResize)
    window.addEventListener('resize', onScrollOrResize)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('blur', onScrollOrResize)
      window.removeEventListener('resize', onScrollOrResize)
    }
  }, [onClose])

  if (typeof window === 'undefined') return <></>
  const estimatedHeight = items.length * 34 + 20
  const left = Math.max(8, Math.min(x, window.innerWidth - 220 - 8))
  const top = Math.max(8, Math.min(y, window.innerHeight - estimatedHeight))

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={ariaLabel}
      style={{ position: 'fixed', left, top, zIndex: 80 }}
      className="min-w-[200px] max-w-[260px] p-1 rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] text-[length:var(--fs-meta)]"
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.separatorBefore && (
            <div className="my-1 h-px bg-[var(--border-subtle)]" />
          )}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              if (item.disabled) return
              onClose()
              item.onSelect()
            }}
            className={`w-full flex items-center gap-2 px-2.5 h-[30px] rounded-[7px] text-left font-medium transition-colors disabled:opacity-45 ${
              item.danger
                ? 'text-red-500 hover:bg-red-500/10'
                : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            {item.icon && (
              <span className="w-3.5 h-3.5 shrink-0 inline-flex items-center justify-center text-[var(--text-muted)]">
                {item.icon}
              </span>
            )}
            <span className="truncate">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  )
}
