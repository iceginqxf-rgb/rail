import React, { useState } from 'react'
import { Monitor } from 'lucide-react'

export function AccountAvatar({ login, avatarUrl }: { login: string; avatarUrl: string }): React.ReactElement {
  const [failed, setFailed] = useState('')
  const fallback = `https://github.com/${encodeURIComponent(login)}.png?size=48`
  const src = avatarUrl && failed !== avatarUrl ? avatarUrl : fallback
  const style = 'w-[18px] h-[18px] rounded-[4px] ring-1 ring-[var(--border-subtle)] shrink-0'
  return failed === fallback
    ? <span className={style + ' bg-[var(--accent-soft)] text-center text-xs'}>{login[0]?.toUpperCase()}</span>
    : <img src={src} alt="" className={style} referrerPolicy="no-referrer" onError={() => setFailed(src)} />
}

export function PlatformIcon(): React.ReactElement {
  if (window.rail.platform === 'win32') return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor" aria-hidden>
      <path d="M1 1h7.4v7.4H1zm8.6 0H17v7.4H9.6zM1 9.6h7.4V17H1zm8.6 0H17V17H9.6z" />
    </svg>
  )
  if (window.rail.platform !== 'darwin') return <Monitor size={18} />
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden>
      <path d="M10 5C9.9 2.6 11.8.6 14 .4c.1 2.4-1.9 4.5-4 4.6ZM17.4 6.9c-3 2-2.7 6.1.6 7.5-.7 2-2.6 5.2-4.3 5.2-1.3 0-2-1-3.7-1s-2.5 1-3.7 1C4 19.6 1.5 14.3 1.5 10.8c0-3.4 2.1-5.6 4.9-5.6 1.4 0 2.7 1 3.6 1 .9 0 2.4-1.1 4-1.1 1.4 0 2.6.6 3.4 1.8Z" />
    </svg>
  )
}
