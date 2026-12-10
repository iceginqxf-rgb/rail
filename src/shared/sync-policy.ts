export const RECENT_PROJECT_MS = 24 * 60 * 60_000
export const REFRESH_FRESHNESS_MS = 10 * 60_000
export const MANUAL_REFRESH_COOLDOWN_MS = 10_000
export const OVERVIEW_BATCH_SIZE = 3
export const HISTORY_BATCH_SIZE = 2
export const RATE_LIMIT_DEFAULT_BACKOFF_MS = 120_000

export function isRateLimitMessage(message: string, status?: number): boolean {
  return status === 429 || /rate limit|abuse detection/i.test(message)
}

export function retryAfterDeadline(value: string | null, now: number): number | null {
  if (!value) return null
  const seconds = /^\d+$/.test(value) ? Number(value) : NaN
  const asTime = Number.isFinite(seconds) ? now + seconds * 1000 : Date.parse(value)
  return Number.isFinite(asTime) && asTime > now ? asTime : null
}

export function isRecentProject(openedAt: number, changedAt: number, now: number): boolean {
  const latest = Math.max(openedAt, changedAt)
  return latest > 0 && now - latest <= RECENT_PROJECT_MS
}

export function historyWindow(now: number): { hour: 9 | 18; day: string; startsAt: number } | null {
  const date = new Date(now)
  const hour = date.getHours()
  if ((hour !== 9 && hour !== 18) || date.getMinutes() >= 5) return null
  date.setMinutes(0, 0, 0)
  return {
    hour,
    day: [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((part) => String(part).padStart(2, '0')).join('-'),
    startsAt: date.getTime()
  }
}
