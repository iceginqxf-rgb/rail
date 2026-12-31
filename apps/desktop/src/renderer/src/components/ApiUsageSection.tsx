import React, { useEffect, useState } from 'react'
import type { AccountApiUsage } from '../../../shared/types'
import { formatRecoveryTime, useI18n } from '../i18n'

/** How much of GitHub's shared hourly quota is gone, and how much of that Rail spent itself. */
export function ApiUsageSection(): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const [usage, setUsage] = useState<AccountApiUsage[] | null>(null)

  useEffect(() => {
    let cancelled = false
    window.rail
      .getApiUsage()
      .then((rows) => {
        if (!cancelled) setUsage(rows)
      })
      .catch(() => {
        if (!cancelled) setUsage([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const num = (value: number): string => value.toLocaleString(resolvedLanguage)
  const percent = (part: number, whole: number): string =>
    `${Math.min(100, (part / Math.max(1, whole)) * 100)}%`

  return (
    <section className="pb-4">
      <h3 className="text-[length:var(--fs-sm)] font-medium text-[var(--text-primary)]">
        {t('settings.usageTitle')}
      </h3>
      <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)] leading-[1.5] mt-0.5">
        {t('settings.usageDesc')}
      </p>

      <div className="mt-3 space-y-3.5">
        {!usage?.length && (
          <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
            {t(usage ? 'settings.usageEmpty' : 'settings.hostWorking')}
          </p>
        )}
        {usage?.map(({ login, quota, railPoints, bySource }) => (
          <div key={login} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3 text-[length:var(--fs-xs)]">
              <span className="truncate font-medium text-[var(--text-secondary)]">{login}</span>
              {!quota && <span>{t('settings.usageUnknown')}</span>}
              {quota && (
                <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                  <span className="font-medium text-[var(--text-primary)]">{num(quota.used)}</span>
                  {' / '}
                  {num(quota.limit)}
                  {' · '}
                  {t('settings.usageResets', {
                    time: formatRecoveryTime(quota.resetAt, resolvedLanguage)
                  })}
                </span>
              )}
            </div>

            {quota && (
              <div className="relative h-1 rounded-full bg-[var(--bg-active-nav)] overflow-hidden">
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-[var(--text-muted)] opacity-50"
                  style={{ width: percent(quota.used, quota.limit) }}
                />
                <div
                  className="absolute inset-y-0 left-0 rounded-full bg-[var(--accent)]"
                  style={{
                    width: percent(Math.min(railPoints, quota.used), quota.limit),
                    minWidth: railPoints > 0 ? 3 : 0
                  }}
                />
              </div>
            )}

            <p className="text-[length:var(--fs-xs)] tabular-nums text-[var(--text-muted)]">
              {t('settings.usageRail', { points: num(railPoints) })}
              {bySource.slice(0, 3).map((row) => (
                <span key={row.source}>
                  {' · '}
                  {t(`settings.usageSource.${row.source}`)} {num(row.points)}
                </span>
              ))}
            </p>
          </div>
        ))}
      </div>
    </section>
  )
}
