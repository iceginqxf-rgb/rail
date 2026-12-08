import { describe, expect, it } from 'vitest'
import {
  computeRateLimitBackoffUntil,
  FOCUS_SYNC_COOLDOWN_MS,
  isRateLimitMessage,
  PROJECT_SELECT_COOLDOWN_MS,
  RATE_LIMIT_DEFAULT_BACKOFF_MS,
  RATE_LIMIT_MAX_BACKOFF_MS,
  selectProjectsToRefreshAfterProbe,
  shouldRunFocusSync,
  shouldRunOnDemandProjectSync
} from '../src/shared/sync-policy'

describe('sync-policy', () => {
  const incoming = [
    { id: 'P_inactive_unchanged', updatedAt: '2026-12-08T00:00:00Z', closed: false },
    { id: 'P_active', updatedAt: '2026-12-08T00:00:00Z', closed: false },
    { id: 'P_inactive_changed', updatedAt: '2026-12-08T01:00:00Z', closed: false },
    { id: 'P_new', updatedAt: '2026-12-08T00:30:00Z', closed: false },
    { id: 'P_closed_unchanged', updatedAt: '2026-11-01T00:00:00Z', closed: true },
    { id: 'P_in_progress', updatedAt: '2026-12-08T00:00:00Z', closed: false }
  ]

  const cached = new Map([
    ['P_inactive_unchanged', { updatedAt: '2026-12-08T00:00:00Z', itemCount: 5 }],
    ['P_active', { updatedAt: '2026-12-08T00:00:00Z', itemCount: 12 }],
    ['P_inactive_changed', { updatedAt: '2026-12-07T00:00:00Z', itemCount: 8 }],
    ['P_closed_unchanged', { updatedAt: '2026-11-01T00:00:00Z', itemCount: 0 }],
    ['P_in_progress', { updatedAt: '2026-12-08T00:00:00Z', itemCount: 3 }]
  ])

  it('selects active, updatedAt-changed, and new projects while skipping unchanged inactive ones', () => {
    const selected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: cached,
      activeContext: { activeNav: 'project', projectId: 'P_active' },
      inProgressProjectIds: new Set(['P_in_progress'])
    })

    // Active project is always ordered first; P_inactive_unchanged, P_in_progress, P_closed_unchanged skipped
    expect(selected).toEqual(['P_active', 'P_inactive_changed', 'P_new'])
  })

  it('selects updatedAt-changed and active in-progress projects in global views', () => {
    const selected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: cached,
      activeContext: { activeNav: 'all_active', projectId: 'P_active' },
      inProgressProjectIds: new Set(['P_in_progress'])
    })

    expect(selected).toEqual(['P_inactive_changed', 'P_new', 'P_in_progress'])
    expect(selected).not.toContain('P_active')
    expect(selected).not.toContain('P_inactive_unchanged')
    expect(selected).not.toContain('P_closed_unchanged')
  })

  it('includes open uncached projects on startup when includeUncached is true', () => {
    const withEmptyOpen = new Map(cached)
    withEmptyOpen.set('P_inactive_unchanged', { updatedAt: '2026-12-08T00:00:00Z', itemCount: 0 })

    const selected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: withEmptyOpen,
      activeContext: { activeNav: 'project', projectId: 'P_active' },
      inProgressProjectIds: new Set(),
      includeUncached: true
    })

    expect(selected).toContain('P_inactive_unchanged')
    expect(selected).not.toContain('P_closed_unchanged')
  })

  it('includes all projects with active project first when forceAll is true', () => {
    const selected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: cached,
      activeContext: { activeNav: 'project', projectId: 'P_active' },
      inProgressProjectIds: new Set(),
      forceAll: true
    })

    expect(selected[0]).toBe('P_active')
    expect(selected[selected.length - 1]).toBe('P_closed_unchanged')
    expect(selected).toHaveLength(incoming.length)
  })

  it('enforces focus and on-demand project selection cooldowns', () => {
    expect(shouldRunFocusSync(0, 1_000)).toBe(true)
    expect(shouldRunFocusSync(10_000, 10_000 + FOCUS_SYNC_COOLDOWN_MS - 1)).toBe(false)
    expect(shouldRunFocusSync(10_000, 10_000 + FOCUS_SYNC_COOLDOWN_MS)).toBe(true)

    expect(shouldRunOnDemandProjectSync(undefined, 5_000)).toBe(true)
    expect(shouldRunOnDemandProjectSync(5_000, 5_000 + PROJECT_SELECT_COOLDOWN_MS - 1)).toBe(false)
    expect(shouldRunOnDemandProjectSync(5_000, 5_000 + PROJECT_SELECT_COOLDOWN_MS)).toBe(true)
  })

  it('detects rate limit errors and computes bounded backoff timestamps', () => {
    expect(isRateLimitMessage('API rate limit already exceeded', 403)).toBe(true)
    expect(isRateLimitMessage('Too many requests', 429)).toBe(true)
    expect(isRateLimitMessage('You have exceeded a secondary rate limit', 403)).toBe(true)
    expect(isRateLimitMessage('Network timeout', 504)).toBe(false)

    const nowMs = 1_700_000_000_000
    expect(computeRateLimitBackoffUntil({ resetEpochSec: null, nowMs })).toBe(
      nowMs + RATE_LIMIT_DEFAULT_BACKOFF_MS
    )
    expect(computeRateLimitBackoffUntil({ resetEpochSec: nowMs / 1000 + 45, nowMs })).toBe(
      nowMs + 47_000
    )
    expect(computeRateLimitBackoffUntil({ resetEpochSec: nowMs / 1000 + 3600, nowMs })).toBe(
      nowMs + RATE_LIMIT_MAX_BACKOFF_MS
    )
  })
})
