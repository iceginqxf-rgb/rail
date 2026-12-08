import type { ActiveSyncContext } from './types'

export const FOCUS_SYNC_COOLDOWN_MS = 10_000
export const PROJECT_SELECT_COOLDOWN_MS = 3_000
export const METADATA_PROBE_INTERVAL_MS = 150_000
export const REPO_REFRESH_INTERVAL_MS = 15 * 60_000
export const RATE_LIMIT_DEFAULT_BACKOFF_MS = 120_000
export const RATE_LIMIT_MAX_BACKOFF_MS = 15 * 60_000

export function isRateLimitMessage(message: string, status?: number): boolean {
  if (status === 429) return true
  return /rate limit|secondary rate limit|abuse detection/i.test(message)
}

export function computeRateLimitBackoffUntil(params: {
  resetEpochSec?: number | null
  nowMs: number
}): number {
  const { resetEpochSec, nowMs } = params
  if (
    typeof resetEpochSec === 'number' &&
    Number.isFinite(resetEpochSec) &&
    resetEpochSec * 1000 > nowMs
  ) {
    return Math.min(nowMs + RATE_LIMIT_MAX_BACKOFF_MS, resetEpochSec * 1000 + 2_000)
  }
  return nowMs + RATE_LIMIT_DEFAULT_BACKOFF_MS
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
}): string[] {
  const {
    incomingProjects,
    cachedProjectsById,
    activeContext,
    inProgressProjectIds,
    forceAll = false,
    includeUncached = false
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
      (activeContext.activeNav !== 'project' && !p.closed && inProgressProjectIds.has(p.id))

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
