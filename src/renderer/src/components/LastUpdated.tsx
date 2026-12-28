import React, { useEffect, useState } from 'react'
import { formatRelativeTime } from './StatusIcons'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

/** Age of the data on screen, next to the Sync button. Says why when refreshing has slowed down. */
export function LastUpdated(): React.ReactElement | null {
  const { t, resolvedLanguage } = useI18n()
  const syncedAt = useRailStore((s) => {
    if (s.activeNav !== 'project') return s.snapshot?.syncStatus.lastSyncAt ?? null
    return s.snapshot?.projects.find((p) => p.id === s.selectedProjectId)?.syncedAt ?? null
  })
  const tier = useRailStore((s) => s.snapshot?.syncStatus.budgetTier ?? 'normal')
  const [, tick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  if (!syncedAt) return null
  const time = new Date(syncedAt).toLocaleTimeString(resolvedLanguage, {
    hour: '2-digit',
    minute: '2-digit'
  })
  const slowed =
    tier === 'critical'
      ? t('app.refreshPaused')
      : tier === 'saving'
        ? t('app.refreshSlowed')
        : null

  return (
    <span
      className="px-1 text-[length:var(--fs-xs)] tabular-nums text-[var(--text-muted)] whitespace-nowrap"
      title={[t('app.updatedAt', { time }), slowed].filter(Boolean).join('\n')}
    >
      {t('app.updatedAgo', { time: formatRelativeTime(syncedAt, resolvedLanguage) })}
    </span>
  )
}
