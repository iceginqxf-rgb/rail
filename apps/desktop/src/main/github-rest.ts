import { UncertainGitHubWriteError } from '../shared/error-messages'
import { computeRateLimitBackoffUntil, isRateLimitMessage } from '../shared/sync-policy'

const DEFAULT_REST_RETRY_DELAYS_MS = [400, 1000]
const DEFAULT_REST_TIMEOUT_MS = 12_000

export interface GitHubRestRequestDeps {
  fetchImpl?: typeof fetch
  retryDelaysMs?: number[]
  timeoutMs?: number
  /** Called with the time until which GitHub wants no more REST requests from this account. */
  onRateLimit?: (retryAt: number) => void
}

export const REST_RATE_LIMIT_ERROR = 'HTTP 429: GitHub API rate limit exceeded'

export interface GitHubRestResponse {
  status: number
  json: Record<string, unknown> | null
  rateLimited: boolean
}

export function isRestReadMethod(method?: string): boolean {
  const m = (method ?? 'GET').trim().toUpperCase()
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS'
}

function isRetryableRestStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504
}

export async function githubRest(
  token: string,
  path: string,
  init?: RequestInit,
  deps?: GitHubRestRequestDeps
): Promise<GitHubRestResponse> {
  const fetchImpl = deps?.fetchImpl ?? fetch
  const retryDelays = deps?.retryDelaysMs ?? DEFAULT_REST_RETRY_DELAYS_MS
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_REST_TIMEOUT_MS
  const method = (init?.method ?? 'GET').trim().toUpperCase()
  const isWrite = !isRestReadMethod(method)
  const maxAttempts = isWrite ? 1 : retryDelays.length + 1
  let lastError: unknown = null

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`https://api.github.com${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'rail-desktop',
          ...(init?.headers ?? {})
        }
      })

      if (isRetryableRestStatus(res.status)) {
        if (!isWrite && attempt + 1 < maxAttempts) {
          await res.text().catch(() => '')
          await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 400))
          continue
        }
        if (isWrite) {
          await res.text().catch(() => '')
          throw new UncertainGitHubWriteError(
            'rest_write',
            `HTTP ${res.status} on ${method} ${path}`
          )
        }
      }

      const text = await res.text()
      let json: Record<string, unknown> | null = null
      if (text) {
        try {
          json = JSON.parse(text) as Record<string, unknown>
        } catch {
          json = null
        }
      }
      const rateLimited =
        res.status === 429 ||
        (res.status === 403 &&
          (res.headers?.get?.('x-ratelimit-remaining') === '0' ||
            Boolean(res.headers?.get?.('retry-after')) ||
            isRateLimitMessage(String(json?.message ?? ''))))
      if (rateLimited) {
        const remaining = res.headers?.get?.('x-ratelimit-remaining')
        deps?.onRateLimit?.(
          computeRateLimitBackoffUntil({
            resetEpochSec: remaining === '0' ? Number(res.headers.get('x-ratelimit-reset')) : null,
            retryAfterHeader: res.headers?.get?.('retry-after'),
            nowMs: Date.now()
          })
        )
      }
      return { status: res.status, json, rateLimited }
    } catch (err) {
      lastError = err
      if (err instanceof UncertainGitHubWriteError) throw err
      if (isWrite) {
        throw new UncertainGitHubWriteError(
          'rest_write',
          err instanceof Error ? err.message : String(err),
          err
        )
      }
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt] ?? 400))
        continue
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

export function assertRestResponseOk(res: GitHubRestResponse): void {
  if (res.status >= 200 && res.status < 300) return
  if (res.status === 404) return
  if (res.rateLimited || res.status === 429) throw new Error(REST_RATE_LIMIT_ERROR)
  if (res.status === 401) throw new Error('HTTP 401: Unauthorized')
  if (res.status === 403) throw new Error(`HTTP 403: ${String(res.json?.message ?? 'Forbidden')}`)
  if (res.status >= 500) throw new Error(`HTTP ${res.status}: GitHub server error`)
  throw new Error(`HTTP ${res.status}: ${String(res.json?.message ?? 'Request failed')}`)
}
