import React from 'react'
import { pickPrimaryRateLimit } from '../../../shared/sync-policy'
import type { AccountRateLimit } from '../../../shared/types'
import { formatRecoveryTime, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { HeaderNotice } from './HeaderNotice'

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
  const primary = pickPrimaryRateLimit(rateLimits, activeLogin)
  if (!primary) return null

  const time = formatRecoveryTime(primary.retryAt, resolvedLanguage)

  return (
    <HeaderNotice
      label={t(compact ? 'rateLimit.pillCompact' : 'rateLimit.pill', { time })}
      tooltip={t('sidebar.rateLimitedTooltip', { time })}
      dotClass="bg-[var(--status-progress)]"
    >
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
    </HeaderNotice>
  )
}
