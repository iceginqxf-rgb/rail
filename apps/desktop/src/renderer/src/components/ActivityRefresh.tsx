import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { formatRecoveryTime, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { formatRelativeTime } from './StatusIcons'

/** Beside the activity heading: reads this issue again, or says why what is shown may be old. */
export function ActivityRefresh({
  accountLogin,
  issueId
}: {
  accountLogin: string
  issueId: string
}): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const loading = useRailStore((s) => s.loadingCommentsFor === issueId)
  const state = useRailStore((s) => s.activityStateByIssueId[issueId])
  const retryAt = useRailStore(
    (s) => s.snapshot?.syncStatus.rateLimits.find((r) => r.login === accountLogin)?.retryAt
  )
  const loadComments = useRailStore((s) => s.loadComments)
  const [, tick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])

  const notice = loading
    ? null
    : retryAt
      ? t('drawer.activityPaused', { time: formatRecoveryTime(retryAt, resolvedLanguage) })
      : state?.status === 'error'
        ? t('drawer.activityFailed')
        : null
  const updated =
    state?.readAt &&
    t('app.updatedAgo', {
      time: formatRelativeTime(new Date(state.readAt).toISOString(), resolvedLanguage)
    })
  const label = t('drawer.refreshActivity')

  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <span
        role="status"
        className="truncate text-[length:var(--fs-meta)] text-[var(--text-muted)]"
      >
        {notice}
      </span>
      <button
        type="button"
        disabled={loading || Boolean(retryAt)}
        aria-busy={loading}
        aria-label={label}
        title={[label, updated].filter(Boolean).join('\n')}
        onClick={() => void loadComments(accountLogin, issueId, 'manual')}
        className="inline-flex items-center justify-center w-[26px] h-[26px] -mr-1.5 shrink-0 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-60 disabled:pointer-events-none transition-colors"
      >
        <RefreshCw
          className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[var(--accent)]' : ''}`}
        />
      </button>
    </div>
  )
}
