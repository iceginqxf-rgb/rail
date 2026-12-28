import type { AccountRateLimit, ActiveSyncContext } from './types'

export const MANUAL_REFRESH_COOLDOWN_MS = 10_000
export const PROJECT_SELECT_COOLDOWN_MS = 10_000
export const OVERVIEW_SYNC_COOLDOWN_MS = 30_000
export const FOCUS_SYNC_COOLDOWN_MS = 30_000
export const REPO_PR_REFRESH_INTERVAL_MS = 10 * 60_000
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
