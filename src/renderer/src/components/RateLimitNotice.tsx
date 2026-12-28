import React, { useEffect, useRef, useState } from 'react'
import { pickPrimaryRateLimit } from '../../../shared/sync-policy'
import type { AccountRateLimit } from '../../../shared/types'
import { formatRecoveryTime, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

const NO_RATE_LIMITS: AccountRateLimit[] = []

/** Stays beside the Sync button for as long as GitHub is rate limiting an enabled account. */
export function RateLimitNotice({
  compact,
  activeLogin
}: {
  compact: boolean
  activeLogin: string | null
}): React.ReactElement | null {
  const { t, resolvedLanguage } = useI18n()
  const rateLimits = useRailStore((s) => s.snapshot?.syncStatus.rateLimits ?? NO_RATE_LIMITS)
  const pendingOutbox = useRailStore((s) => s.snapshot?.syncStatus.pendingOutbox ?? 0)
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)

  const primary = pickPrimaryRateLimit(rateLimits, activeLogin)
  const visible = primary !== null

  useEffect(() => {
    if (!visible) setOpen(false)
  }, [visible])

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

  if (!primary) return null

  const time = formatRecoveryTime(primary.retryAt, resolvedLanguage)

  return (
    <div ref={containerRef} className="relative no-drag">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 h-[26px] px-2 rounded-md text-[length:var(--fs-ui)] font-medium whitespace-nowrap transition-colors ${
          open
            ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
        title={t('sidebar.rateLimitedTooltip', { time })}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[var(--status-progress)] shrink-0" />
        <span role="status" className="tabular-nums">
          {t(compact ? 'rateLimit.pillCompact' : 'rateLimit.pill', { time })}
        </span>
      </button>

      {open && (
        <div className="absolute right-0 top-[32px] z-50 w-[272px] rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden select-none">
          <div className="px-3 pt-2.5 pb-3 space-y-1">
            <p className="text-[length:var(--fs-sm)] font-semibold text-[var(--text-primary)]">
              {t('rateLimit.title')}
            </p>
            <p className="text-[length:var(--fs-meta)] leading-relaxed text-[var(--text-secondary)]">
              {t('rateLimit.body')}
            </p>
          </div>

          <dl className="px-3 py-2.5 border-t border-[var(--border-subtle)] space-y-1.5 text-[length:var(--fs-meta)] font-medium">
            {rateLimits.map((limit) => (
              <div key={limit.login} className="flex items-center justify-between gap-3">
                <dt className="truncate text-[var(--text-secondary)]">
                  {rateLimits.length > 1 ? limit.login : t('rateLimit.resumesAt')}
                </dt>
                <dd className="shrink-0 tabular-nums text-[var(--text-primary)]">
                  {formatRecoveryTime(limit.retryAt, resolvedLanguage)}
                </dd>
              </div>
            ))}
            {pendingOutbox > 0 && (
              <div className="flex items-center justify-between gap-3">
                <dt className="truncate text-[var(--text-secondary)]">{t('rateLimit.pending')}</dt>
                <dd className="shrink-0 tabular-nums text-[var(--text-primary)]">
                  {pendingOutbox}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  )
}
