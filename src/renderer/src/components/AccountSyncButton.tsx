import React, { useEffect, useRef, useState } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import { formatRecoveryTime, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

const DONE_MS = 1_600

/**
 * Refreshes one account's boards. When a sync is not possible right now it looks dimmed but still
 * takes the press, so the reason shows up as a message as well as in the tooltip.
 */
export function AccountSyncButton({ login }: { login: string }): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const syncAccount = useRailStore((s) => s.syncAccount)
  const state = useRailStore((s) =>
    s.snapshot?.syncStatus.accountSync.find((a) => a.login === login)
  )
  const retryAt = useRailStore(
    (s) => s.snapshot?.syncStatus.rateLimits.find((r) => r.login === login)?.retryAt ?? null
  )
  const [pressed, setPressed] = useState(false)
  const [done, setDone] = useState(false)
  const [, refresh] = useState(0)
  const running = useRef(false)
  const doneTimer = useRef<number | undefined>(undefined)

  const readyAt = state?.readyAt ?? null
  useEffect(() => {
    if (readyAt === null) return
    const timer = window.setTimeout(() => refresh((n) => n + 1), readyAt - Date.now() + 50)
    return () => window.clearTimeout(timer)
  }, [readyAt])

  useEffect(() => () => window.clearTimeout(doneTimer.current), [])

  const syncing = pressed || (state?.syncing ?? false)
  const waitMs = readyAt === null ? 0 : readyAt - Date.now()
  const blocked = !syncing && (retryAt !== null || waitMs > 0)

  const tooltip = syncing
    ? t('sidebar.syncingAccount')
    : retryAt !== null
      ? t('sidebar.rateLimitedTooltip', { time: formatRecoveryTime(retryAt, resolvedLanguage) })
      : waitMs > 0
        ? t('toast.syncCooldown', { sec: Math.ceil(waitMs / 1000) })
        : state?.budgetTier === 'critical'
          ? t('sidebar.syncAccountListOnly')
          : t('sidebar.syncAccount')

  const press = async (): Promise<void> => {
    if (syncing || running.current) return
    running.current = true
    setPressed(true)
    try {
      const result = await syncAccount(login)
      if (result.status !== 'refreshed') return
      setDone(true)
      window.clearTimeout(doneTimer.current)
      doneTimer.current = window.setTimeout(() => setDone(false), DONE_MS)
    } finally {
      running.current = false
      setPressed(false)
    }
  }

  return (
    <button
      type="button"
      onClick={() => void press()}
      // The tooltip counts seconds, so work it out again whenever it is about to be read.
      onPointerEnter={() => refresh((n) => n + 1)}
      onFocus={() => refresh((n) => n + 1)}
      aria-label={t('sidebar.syncAccountLabel', { login })}
      aria-busy={syncing}
      aria-disabled={syncing || blocked}
      title={tooltip}
      className={`w-[24px] h-[24px] shrink-0 flex items-center justify-center rounded-[5px] text-[var(--text-muted)] transition-colors ${
        syncing || blocked
          ? 'cursor-default'
          : 'hover:text-[var(--text-primary)] hover:bg-[var(--bg-active-nav)]'
      }`}
    >
      {done && !syncing ? (
        <Check className="w-3.5 h-3.5 text-[#22C55E]" />
      ) : (
        <RefreshCw
          className={`w-3.5 h-3.5 ${
            syncing ? 'animate-spin text-[var(--accent)]' : blocked ? 'opacity-40' : ''
          }`}
        />
      )}
    </button>
  )
}
