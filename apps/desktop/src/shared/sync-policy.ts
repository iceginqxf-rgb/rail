import type { AccountApiQuota, AccountRateLimit, ActiveSyncContext, BudgetTier } from './types'

export const MANUAL_REFRESH_COOLDOWN_MS = 10_000
export const PROJECT_SELECT_COOLDOWN_MS = 10_000
export const OVERVIEW_SYNC_COOLDOWN_MS = 30_000
export const FOCUS_SYNC_COOLDOWN_MS = 30_000
/** How often a visible window looks for changes, and how old its data must be to do so. */
export const POLL_INTERVAL_MS = 90_000
export const POLL_MIN_AGE_MS = 60_000
/** Pull request lists take one request per repository, so they are polled less often. */
export const PULL_REQUESTS_POLL_MIN_AGE_MS = 5 * 60_000
export const SAVING_REFRESH_INTERVAL_MS = 3 * 60_000
/**
 * An account's list of boards takes 1 point however many boards it has. Coming back to the window
 * is when a board just made on GitHub is expected to show up, so focus looks sooner than the timer.
 */
export const CATALOG_MANUAL_COOLDOWN_MS = 30_000
export const CATALOG_FOCUS_MIN_AGE_MS = 60_000
export const CATALOG_POLL_MIN_AGE_MS = 5 * 60_000
export const CATALOG_SAVING_MIN_AGE_MS = 15 * 60_000
/** Syncing an account by hand reuses a list this recent, such as one a background check just read. */
export const CATALOG_REUSE_MS = 5_000
export const REPO_PR_REFRESH_INTERVAL_MS = 10 * 60_000
/** An issue without news is not read again this soon; checks of an open PR change without a trace. */
export const ISSUE_UNCHANGED_REUSE_MS = 10 * 60_000
export const ISSUE_OPEN_PR_REUSE_MS = 60_000
export const WORKFLOW_CHECK_REUSE_MS = 10 * 60_000
/** Clicks closer together than this are passing by; only the one they stop at is read. */
export const RAPID_CLICK_WINDOW_MS = 800
export const RAPID_CLICK_SETTLE_MS = 300
/** Some changes, such as a renamed label, leave no trace in a board index; a full read finds them. */
export const FULL_BOARD_READ_INTERVAL_MS = 24 * 60 * 60_000
/** Up to this many issues, reading their linked PRs too still costs a single point. */
export const FULL_DETAIL_MAX_ISSUES = 14
export const CONTENT_BATCH_SIZE = 50
export const RATE_LIMIT_DEFAULT_BACKOFF_MS = 120_000
export const RATE_LIMIT_MAX_FALLBACK_BACKOFF_MS = 60 * 60_000
/** A new rate limit this soon after the last one ended counts as the same episode. */
export const RATE_LIMIT_EPISODE_GAP_MS = 10 * 60_000
/** Re-check the clock at least this often so a sleeping Mac still recovers promptly on wake. */
export const RATE_LIMIT_RESUME_TICK_MS = 30_000

/**
 * GitHub's short-term limits on bursts. They pass within a minute or so, so the hourly reset time
 * that comes with the response does not apply to them.
 */
export function isSecondaryRateLimit(message: string, remaining: number | null): boolean {
  return /secondary rate limit|abuse detection/i.test(message) || (remaining !== null && remaining > 0)
}

export function isRateLimitMessage(message: string, status?: number): boolean {
  if (status === 429) return true
  return /rate limit|secondary rate limit|abuse detection/i.test(message)
}

export function parseRetryAfterMs(header: string | null | undefined, nowMs: number): number | null {
  if (!header) return null
  const trimmed = header.trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) {
    const sec = Number(trimmed)
    return Number.isFinite(sec) && sec > 0 ? nowMs + sec * 1000 : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > nowMs ? parsed : null
}

export function computeRateLimitBackoffUntil(params: {
  resetEpochSec?: number | null
  retryAfterHeader?: string | null
  nowMs: number
  /** How many times in a row the wait already ended in another rate limit. */
  streak?: number
}): number {
  const { resetEpochSec, retryAfterHeader, nowMs, streak = 0 } = params
  const retryAfterMs = parseRetryAfterMs(retryAfterHeader, nowMs) ?? 0
  const resetMs =
    typeof resetEpochSec === 'number' &&
    Number.isFinite(resetEpochSec) &&
    resetEpochSec * 1000 > nowMs
      ? resetEpochSec * 1000 + 2_000
      : 0
  const explicitDeadline = Math.max(retryAfterMs, resetMs)
  if (explicitDeadline > nowMs) return explicitDeadline
  // GitHub gave no deadline: widen the guess each time so automatic resumes never hammer the API.
  const fallbackMs = RATE_LIMIT_DEFAULT_BACKOFF_MS * 2 ** Math.min(Math.max(streak, 0), 10)
  return nowMs + Math.min(fallbackMs, RATE_LIMIT_MAX_FALLBACK_BACKOFF_MS)
}

/** The limit to surface first: the account on screen when it is limited, else the earliest to recover. */
export function pickPrimaryRateLimit(
  rateLimits: AccountRateLimit[],
  activeLogin?: string | null
): AccountRateLimit | null {
  if (rateLimits.length === 0) return null
  const active = rateLimits.find((r) => r.login === activeLogin)
  if (active) return active
  return rateLimits.reduce((min, r) => (r.retryAt < min.retryAt ? r : min))
}

export type RefreshTrigger = 'manual' | 'focus' | 'nav_switch' | 'poll'
export type IssueReadTrigger = 'open' | 'manual'
/** `catalog` is an account's list of boards, without their cards. */
export type RefreshScope = 'project' | 'overview' | 'pull_requests' | 'catalog'

/** What is left of the shared hourly quota decides how freely Rail refreshes on its own. */
export function budgetTier(quota: AccountApiQuota | null | undefined, nowMs: number): BudgetTier {
  if (!quota || quota.limit <= 0 || nowMs >= quota.resetAt) return 'normal'
  const left = quota.remaining / quota.limit
  return left > 0.5 ? 'normal' : left >= 0.2 ? 'saving' : 'critical'
}

/**
 * How old the data must be before `trigger` may refresh it, or null when it must not refresh at
 * all. Saving edits and refreshing by hand are never held back by the budget.
 */
export function refreshCooldownMs(
  trigger: RefreshTrigger,
  scope: RefreshScope,
  tier: BudgetTier
): number | null {
  if (trigger === 'manual') {
    return scope === 'catalog' ? CATALOG_MANUAL_COOLDOWN_MS : MANUAL_REFRESH_COOLDOWN_MS
  }
  if (tier === 'critical') return null
  if (scope === 'catalog') {
    if (tier === 'saving') return CATALOG_SAVING_MIN_AGE_MS
    return trigger === 'focus' ? CATALOG_FOCUS_MIN_AGE_MS : CATALOG_POLL_MIN_AGE_MS
  }
  const normal =
    trigger === 'focus'
      ? FOCUS_SYNC_COOLDOWN_MS
      : trigger === 'poll'
        ? scope === 'pull_requests'
          ? PULL_REQUESTS_POLL_MIN_AGE_MS
          : POLL_MIN_AGE_MS
        : scope === 'project'
          ? PROJECT_SELECT_COOLDOWN_MS
          : OVERVIEW_SYNC_COOLDOWN_MS
  return tier === 'saving' ? Math.max(normal, SAVING_REFRESH_INTERVAL_MS) : normal
}

/**
 * How old an issue's comments and activity must be before they are read again, or null when they
 * must not be. An issue never read before, or just edited here, is always read.
 */
export function issueActivityReuseMs(
  trigger: IssueReadTrigger,
  tier: BudgetTier,
  issue: { changed: boolean; hasOpenPullRequest: boolean }
): number | null {
  if (trigger === 'manual') return MANUAL_REFRESH_COOLDOWN_MS
  const cooldownMs = refreshCooldownMs('nav_switch', 'project', tier)
  if (cooldownMs === null || issue.changed) return cooldownMs
  return Math.max(
    cooldownMs,
    issue.hasOpenPullRequest ? ISSUE_OPEN_PR_REUSE_MS : ISSUE_UNCHANGED_REUSE_MS
  )
}

/** How long a click waits before it reads: not at all, unless it follows another one closely. */
export function clickSettleMs(previousClickAt: number, nowMs: number): number {
  return nowMs - previousClickAt < RAPID_CLICK_WINDOW_MS ? RAPID_CLICK_SETTLE_MS : 0
}

export function isFullBoardReadDue(lastFullAt: string | null, nowMs: number): boolean {
  const last = lastFullAt ? Date.parse(lastFullAt) : NaN
  return !(nowMs - last < FULL_BOARD_READ_INTERVAL_MS)
}

export function shouldRunFocusSync(
  lastSyncAtMs: number,
  nowMs: number,
  cooldownMs = FOCUS_SYNC_COOLDOWN_MS
): boolean {
  return lastSyncAtMs <= 0 || nowMs - lastSyncAtMs >= cooldownMs
}

export function shouldRunOnDemandProjectSync(
  lastProjectSyncAtMs: number | undefined,
  nowMs: number,
  cooldownMs = PROJECT_SELECT_COOLDOWN_MS
): boolean {
  return !lastProjectSyncAtMs || nowMs - lastProjectSyncAtMs >= cooldownMs
}

export interface ProbeProjectSummary {
  id: string
  updatedAt: string
  closed: boolean
}

export interface CachedProjectSummary {
  updatedAt: string
  itemCount: number
}

export function selectProjectsToRefreshAfterProbe(params: {
  incomingProjects: ProbeProjectSummary[]
  cachedProjectsById: Map<string, CachedProjectSummary>
  activeContext: ActiveSyncContext
  inProgressProjectIds: Set<string>
  forceAll?: boolean
  includeUncached?: boolean
  includeInProgress?: boolean
}): string[] {
  const {
    incomingProjects,
    cachedProjectsById,
    activeContext,
    inProgressProjectIds,
    forceAll = false,
    includeUncached = false,
    includeInProgress = false
  } = params

  const selected: ProbeProjectSummary[] = []
  const seen = new Set<string>()

  for (const p of incomingProjects) {
    if (seen.has(p.id)) continue
    const cached = cachedProjectsById.get(p.id)
    const isActiveProject =
      activeContext.activeNav === 'project' && activeContext.projectId === p.id
    const shouldInclude =
      forceAll ||
      isActiveProject ||
      !cached ||
      (includeUncached && cached.itemCount === 0 && !p.closed) ||
      cached.updatedAt !== p.updatedAt ||
      (includeInProgress &&
        activeContext.activeNav !== 'project' &&
        !p.closed &&
        inProgressProjectIds.has(p.id))

    if (shouldInclude) {
      seen.add(p.id)
      selected.push(p)
    }
  }

  selected.sort((a, b) => {
    const aActive = activeContext.projectId === a.id ? 0 : 1
    const bActive = activeContext.projectId === b.id ? 0 : 1
    if (aActive !== bActive) return aActive - bActive
    const aClosed = a.closed ? 1 : 0
    const bClosed = b.closed ? 1 : 0
    return aClosed - bClosed
  })

  return selected.map((p) => p.id)
}

/**
 * The open boards whose stored cards are older than the board itself, most useful first: the one
 * on screen, then new ones, then the rest in GitHub's order (last changed first).
 */
export function selectOutdatedBoards<T extends ProbeProjectSummary>(
  boards: T[],
  itemsVersionOf: (board: T) => string,
  activeProjectId: string | null
): T[] {
  const rank = (board: T): number =>
    board.id === activeProjectId ? 0 : itemsVersionOf(board) === '' ? 1 : 2
  return boards
    .filter((b) => !b.closed && b.updatedAt > itemsVersionOf(b))
    .sort((a, b) => rank(a) - rank(b))
}

export function selectReposToRefreshPullRequests(params: {
  incomingRepos: Array<{ nameWithOwner: string; updatedAt?: string }>
  cachedRepoUpdatedAtByKey: Map<string, string>
  knownProjectRepoKeys: Set<string>
  openPrRepoKeys: Set<string>
  syncedPrRepoKeys: Set<string>
}): string[] {
  const {
    incomingRepos,
    cachedRepoUpdatedAtByKey,
    knownProjectRepoKeys,
    openPrRepoKeys,
    syncedPrRepoKeys
  } = params

  const byKey = new Map<string, string>()

  for (const repo of incomingRepos) {
    const key = repo.nameWithOwner.toLowerCase()
    if (!knownProjectRepoKeys.has(key) && !openPrRepoKeys.has(key)) continue
    const changed = cachedRepoUpdatedAtByKey.get(key) !== (repo.updatedAt ?? '')
    if (openPrRepoKeys.has(key) || !syncedPrRepoKeys.has(key) || changed) {
      if (!byKey.has(key)) byKey.set(key, repo.nameWithOwner)
    }
  }

  for (const key of knownProjectRepoKeys) {
    if (byKey.has(key)) continue
    if (openPrRepoKeys.has(key) || !syncedPrRepoKeys.has(key)) {
      byKey.set(key, key)
    }
  }

  return Array.from(byKey.values())
}
