import React, { useEffect, useRef, useState } from 'react'

/** A quiet pill beside the Sync button that opens a small panel with the details. */
export function HeaderNotice({
  label,
  tooltip,
  dotClass,
  width = 'w-[272px]',
  children
}: {
  label: string
  tooltip: string
  dotClass: string
  width?: string
  children: React.ReactNode
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent): void => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative shrink-0 no-drag">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 h-[26px] px-2 rounded-md text-[length:var(--fs-ui)] font-medium whitespace-nowrap transition-colors ${
          open
            ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
        title={tooltip}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
        <span role="status" className="tabular-nums">
          {label}
        </span>
      </button>

      {open && (
        <div
          className={`absolute right-0 top-[32px] z-50 ${width} rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden select-none`}
        >
          {children}
        </div>
      )}
    </div>
  )
}
