import React from 'react'
import { AccountAvatar } from './AccountAvatar'

export function AccountRepoLabel({
  login,
  avatarUrl,
  repoName,
  className = ''
}: {
  login?: string
  avatarUrl?: string
  repoName: string
  className?: string
}): React.ReactElement {
  const accountLogin = login?.trim() ?? ''
  return (
    <span className={`inline-flex items-center gap-1.5 min-w-0 ${className}`}>
      {accountLogin && <AccountAvatar login={accountLogin} avatarUrl={avatarUrl ?? ''} />}
      {accountLogin && (
        <>
          <span className="shrink-0 text-[length:var(--fs-xs)] text-[var(--text-muted)]">{accountLogin}</span>
          <span className="shrink-0 text-[length:var(--fs-xs)] text-[var(--text-muted)]">/</span>
        </>
      )}
      <span className="truncate text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">{repoName}</span>
    </span>
  )
}
