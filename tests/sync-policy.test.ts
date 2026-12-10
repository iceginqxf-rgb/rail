import { describe, expect, it } from 'vitest'
import { historyWindow, isRateLimitMessage, isRecentProject, RECENT_PROJECT_MS, retryAfterDeadline } from '../src/shared/sync-policy'

describe('three-tier refresh time policy', () => {
  it('uses an inclusive 24-hour recency boundary for opens and changes', () => {
    const now = new Date(2026, 11, 10, 12).getTime()
    const boundary = now - RECENT_PROJECT_MS
    expect(isRecentProject(boundary, 0, now)).toBe(true)
    expect(isRecentProject(0, boundary, now)).toBe(true)
    expect(isRecentProject(boundary - 1, boundary - 1, now)).toBe(false)
    expect(isRecentProject(0, 0, now)).toBe(false)
  })

  it('opens only brief windows at 09:00 and 18:00 local time', () => {
    const local = (hour: number, minute: number) => new Date(2026, 11, 10, hour, minute).getTime()
    expect(historyWindow(local(8, 59))).toBeNull()
    expect(historyWindow(local(9, 0))).toMatchObject({ hour: 9, startsAt: local(9, 0) })
    expect(historyWindow(local(9, 5))).toBeNull()
    expect(historyWindow(local(18, 4))).toMatchObject({ hour: 18, startsAt: local(18, 0) })
    expect(historyWindow(local(18, 5))).toBeNull()
  })

  it('reads either Retry-After format without a 15-minute cap', () => {
    const now = Date.UTC(2026, 11, 10)
    const until = now + 40 * 60_000
    expect(retryAfterDeadline('2400', now)).toBe(until)
    expect(retryAfterDeadline(new Date(until).toUTCString(), now)).toBe(until)
    expect(retryAfterDeadline('invalid', now)).toBeNull()
    expect(isRateLimitMessage('', 403)).toBe(false)
    expect(isRateLimitMessage('', 429)).toBe(true)
  })
})
