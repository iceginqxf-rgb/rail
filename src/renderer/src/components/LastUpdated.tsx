import React, { useEffect, useState } from 'react'
import { formatRelativeTime, formatShortDate } from './StatusIcons'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

/**
 * What Sync is doing, right after its button: running now, or how old the data on screen is.
 * Says why when refreshing has slowed down.
 */
export function LastUpdated(): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const syncedAt = useRailStore((s) => {
    if (s.activeNav !== 'project') return s.snapshot?.syncStatus.lastSyncAt ?? null
    return s.snapshot?.projects.find((p) => p.id === s.selectedProjectId)?.syncedAt ?? null
  })
  const syncing = useRailStore((s) => s.snapshot?.syncStatus.syncing ?? false)
  const tier = useRailStore((s) => s.snapshot?.syncStatus.budgetTier ?? 'normal')
  const [, tick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  const slowed =
    tier === 'critical'
      ? t('app.refreshPaused')
      : tier === 'saving'
        ? t('app.refreshSlowed')
        : null
  const updatedAt =
    syncedAt &&
    t('app.updatedAt', {
      time: new Date(syncedAt).toLocaleTimeString(resolvedLanguage, {
        hour: '2-digit',
        minute: '2-digit'
      })
    })
  const label = syncing
    ? t('app.updating')
    : syncedAt
      ? t('app.updatedAgo', { time: formatRelativeTime(syncedAt, resolvedLanguage) })
      : t('app.notUpdatedYet')
  // The longest labels, laid out unseen, hold the width so Sync never moves when the text changes.
  const widest = [
    t('time.justNow'),
    t('time.minutesAgo', { n: 59 }),
    formatShortDate('2026-12-28', resolvedLanguage)
  ]

  return (
    <span
      className="grid min-w-0 px-1 text-[length:var(--fs-xs)] tabular-nums text-[var(--text-muted)] whitespace-nowrap"
      title={[updatedAt, slowed].filter(Boolean).join('\n')}
    >
      <span className="[grid-area:1/1] truncate">{label}</span>
      {widest.map((time) => (
        <span key={time} aria-hidden className="[grid-area:1/1] h-0 overflow-hidden invisible">
          {t('app.updatedAgo', { time })}
        </span>
      ))}
    </span>
  )
}
