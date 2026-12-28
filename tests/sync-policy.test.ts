import { describe, expect, it } from 'vitest'
import {
  budgetTier,
  computeRateLimitBackoffUntil,
  FOCUS_SYNC_COOLDOWN_MS,
  isRateLimitMessage,
  isSecondaryRateLimit,
  MANUAL_REFRESH_COOLDOWN_MS,
  parseRetryAfterMs,
  pickPrimaryRateLimit,
  PROJECT_SELECT_COOLDOWN_MS,
  RATE_LIMIT_DEFAULT_BACKOFF_MS,
  refreshCooldownMs,
  selectOutdatedBoards,
  selectProjectsToRefreshAfterProbe,
  selectReposToRefreshPullRequests,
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

    expect(selected).toEqual(['P_active', 'P_inactive_changed', 'P_new'])
  })

  it('in overview skips unchanged in-progress projects on auto probe, and includes them on manual refresh', () => {
    const autoSelected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: cached,
      activeContext: { activeNav: 'all_active', projectId: 'P_active' },
      inProgressProjectIds: new Set(['P_in_progress']),
      includeInProgress: false
    })
    expect(autoSelected).toEqual(['P_inactive_changed', 'P_new'])

    const manualSelected = selectProjectsToRefreshAfterProbe({
      incomingProjects: incoming,
      cachedProjectsById: cached,
      activeContext: { activeNav: 'all_active', projectId: 'P_active' },
      inProgressProjectIds: new Set(['P_in_progress']),
      includeInProgress: true
    })
    expect(manualSelected).toEqual(['P_inactive_changed', 'P_new', 'P_in_progress'])
    expect(manualSelected).not.toContain('P_closed_unchanged')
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

  it('selects only changed, open-PR, or unsynced project repos in PR queue probe', () => {
    const repos = selectReposToRefreshPullRequests({
      incomingRepos: [
        { nameWithOwner: 'acme/Dormant', updatedAt: '2026-11-01T00:00:00Z' },
        { nameWithOwner: 'acme/Changed', updatedAt: '2026-12-10T01:00:00Z' },
        { nameWithOwner: 'acme/OpenPr', updatedAt: '2026-11-01T00:00:00Z' },
        { nameWithOwner: 'acme/UnlinkedChanged', updatedAt: '2026-12-10T02:00:00Z' }
      ],
      cachedRepoUpdatedAtByKey: new Map([
        ['acme/dormant', '2026-11-01T00:00:00Z'],
        ['acme/changed', '2026-12-09T00:00:00Z'],
        ['acme/openpr', '2026-11-01T00:00:00Z'],
        ['acme/never-synced', '2026-11-01T00:00:00Z']
      ]),
      knownProjectRepoKeys: new Set([
        'acme/dormant',
        'acme/changed',
        'acme/openpr',
        'acme/never-synced'
      ]),
      openPrRepoKeys: new Set(['acme/openpr']),
      syncedPrRepoKeys: new Set(['acme/dormant', 'acme/changed', 'acme/openpr'])
    })

    expect(repos).toEqual(['acme/Changed', 'acme/OpenPr', 'acme/never-synced'])
    expect(repos).not.toContain('acme/Dormant')
    expect(repos).not.toContain('acme/UnlinkedChanged')
  })

  it('enforces focus and on-demand project selection cooldowns', () => {
    expect(shouldRunFocusSync(0, 1_000)).toBe(true)
    expect(shouldRunFocusSync(10_000, 10_000 + FOCUS_SYNC_COOLDOWN_MS - 1)).toBe(false)
    expect(shouldRunFocusSync(10_000, 10_000 + FOCUS_SYNC_COOLDOWN_MS)).toBe(true)

    expect(shouldRunOnDemandProjectSync(undefined, 5_000)).toBe(true)
    expect(shouldRunOnDemandProjectSync(5_000, 5_000 + PROJECT_SELECT_COOLDOWN_MS - 1)).toBe(false)
    expect(shouldRunOnDemandProjectSync(5_000, 5_000 + PROJECT_SELECT_COOLDOWN_MS)).toBe(true)
  })

  it('parses Retry-After and honors full GitHub wait deadlines (>15m) without early cap', () => {
    expect(isRateLimitMessage('API rate limit already exceeded', 403)).toBe(true)
    expect(isRateLimitMessage('Too many requests', 429)).toBe(true)
    expect(isRateLimitMessage('You have exceeded a secondary rate limit', 403)).toBe(true)
    expect(isRateLimitMessage('Network timeout', 504)).toBe(false)

    const nowMs = 1_700_000_000_000
    expect(parseRetryAfterMs('90', nowMs)).toBe(nowMs + 90_000)
    expect(parseRetryAfterMs(new Date(nowMs + 240_000).toUTCString(), nowMs)).toBe(nowMs + 240_000)
    expect(parseRetryAfterMs('invalid', nowMs)).toBeNull()

    expect(computeRateLimitBackoffUntil({ resetEpochSec: null, nowMs })).toBe(
      nowMs + RATE_LIMIT_DEFAULT_BACKOFF_MS
    )
    expect(computeRateLimitBackoffUntil({ resetEpochSec: nowMs / 1000 + 45, nowMs })).toBe(
      nowMs + 47_000
    )
    // >15 minute reset must be honored directly
    expect(computeRateLimitBackoffUntil({ resetEpochSec: nowMs / 1000 + 2400, nowMs })).toBe(
      nowMs + 2_402_000
    )
    expect(
      computeRateLimitBackoffUntil({
        resetEpochSec: nowMs / 1000 + 30,
        retryAfterHeader: '300',
        nowMs
      })
    ).toBe(nowMs + 300_000)

    // Unknown deadline: grows per consecutive limit, capped at one hour
    expect(computeRateLimitBackoffUntil({ nowMs, streak: 2 })).toBe(nowMs + 480_000)
    expect(computeRateLimitBackoffUntil({ nowMs, streak: 99 })).toBe(nowMs + 3_600_000)
  })

  it('surfaces the on-screen account first, otherwise the earliest recovery', () => {
    const limits = [
      { login: 'alice', retryAt: 300 },
      { login: 'bob', retryAt: 200 }
    ]
    expect(pickPrimaryRateLimit([], 'alice')).toBeNull()
    expect(pickPrimaryRateLimit(limits, 'alice')?.login).toBe('alice')
    expect(pickPrimaryRateLimit(limits, 'carol')?.login).toBe('bob')
    expect(pickPrimaryRateLimit(limits, null)?.login).toBe('bob')
  })
})

describe('refresh budget', () => {
  const nowMs = 1_800_000_000_000
  const quota = (remaining: number, resetAt = nowMs + 60_000) => ({ limit: 5000, used: 5000 - remaining, remaining, resetAt })

  it('grades what is left, and treats an unknown or expired quota as plenty', () => {
    expect([5000, 2501, 2500, 1000, 999, 0].map((r) => budgetTier(quota(r), nowMs))).toEqual([
      'normal', 'normal', 'saving', 'saving', 'critical', 'critical'
    ])
    expect(budgetTier(null, nowMs)).toBe('normal')
    expect(budgetTier(quota(0, nowMs), nowMs)).toBe('normal')
  })

  it('never holds back a manual refresh', () => {
    for (const tier of ['normal', 'saving', 'critical'] as const) {
      expect(refreshCooldownMs('manual', 'project', tier)).toBe(MANUAL_REFRESH_COOLDOWN_MS)
    }
    expect(refreshCooldownMs('poll', 'overview', 'critical')).toBeNull()
    expect(refreshCooldownMs('poll', 'pull_requests', 'saving')).toBe(5 * 60_000)
  })

  it('looks for new boards less and less often as the quota shrinks', () => {
    const waits = (tier: 'normal' | 'saving' | 'critical') =>
      (['manual', 'focus', 'poll'] as const).map((t) => refreshCooldownMs(t, 'catalog', tier))
    expect(waits('normal')).toEqual([30_000, 60_000, 5 * 60_000])
    expect(waits('saving')).toEqual([30_000, 15 * 60_000, 15 * 60_000])
    expect(waits('critical')).toEqual([30_000, null, null])
  })

  it('puts the board on screen first, then new ones, and skips closed and current ones', () => {
    const board = (id: string, updatedAt: string, closed = false) => ({ id, updatedAt, closed })
    const versions: Record<string, string> = { changed: '1', current: '2', screen: '1', newer: '3' }
    const picked = selectOutdatedBoards(
      [board('changed', '2'), board('new', '2'), board('current', '2'), board('newer', '2'), board('gone', '2', true), board('screen', '2')],
      (b) => versions[b.id] ?? '',
      'screen'
    )
    expect(picked.map((b) => b.id)).toEqual(['screen', 'new', 'changed'])
  })

  it('tells burst limits from an empty hourly quota', () => {
    expect(isSecondaryRateLimit('You have exceeded a secondary rate limit', null)).toBe(true)
    expect(isSecondaryRateLimit('Rate limited', 3000)).toBe(true)
    expect(isSecondaryRateLimit('API rate limit exceeded', 0)).toBe(false)
    expect(isSecondaryRateLimit('API rate limit exceeded', null)).toBe(false)
  })
})
