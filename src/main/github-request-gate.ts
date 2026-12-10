import { AsyncLocalStorage } from 'node:async_hooks'
import { RATE_LIMIT_DEFAULT_BACKOFF_MS, retryAfterDeadline } from '../shared/sync-policy'
import type { RailDatabase } from './db'

export type GitHubWaitReason = 'quota' | 'throttled' | 'retry-after'

export interface GitHubWait {
  until: number
  reason: GitHubWaitReason
}

export class GitHubRequestDeferred extends Error {
  constructor(readonly wait: GitHubWait) {
    super('GitHub refresh deferred')
  }
}

interface RequestScope {
  run: <T>(task: () => Promise<T>) => Promise<T>
  observe: (headers: Headers, limited: boolean) => void
}

const scope = new AsyncLocalStorage<RequestScope>()

export function runGitHubRequest<T>(task: () => Promise<T>): Promise<T> {
  return scope.getStore()?.run(task) ?? task()
}

export function observeGitHubResponse(headers: Headers, limited: boolean): void {
  scope.getStore()?.observe(headers, limited)
}

export class GitHubRequestGate {
  private readonly tails = new Map<string, Promise<void>>()

  constructor(private readonly db: RailDatabase, private readonly now: () => number) {}

  getWait(login: string): GitHubWait | null {
    try {
      const current = JSON.parse(this.db.getSetting(`githubRefreshWait:${login.toLowerCase()}`, 'null')) as GitHubWait | null
      return current && Number.isFinite(current.until) && current.until > this.now() ? current : null
    } catch {
      return null
    }
  }

  assertAvailable(login: string): void {
    const wait = this.getWait(login)
    if (wait) throw new GitHubRequestDeferred(wait)
  }

  forAccount<T>(login: string, task: () => Promise<T>): Promise<T> {
    return scope.run({
      run: (request) => this.enqueue(login.toLowerCase(), request),
      observe: (headers, limited) => this.observe(login, headers, limited)
    }, task)
  }

  private enqueue<T>(login: string, request: () => Promise<T>): Promise<T> {
    const job = (this.tails.get(login) ?? Promise.resolve()).then(() => {
      this.assertAvailable(login)
      return request()
    })
    // Publish the tail before starting I/O so every caller sees the same gate.
    const tail = job.then(() => {}, () => {})
    this.tails.set(login, tail)
    void tail.then(() => {
      if (this.tails.get(login) === tail) this.tails.delete(login)
    })
    return job
  }

  private observe(login: string, headers: Headers, limited: boolean): void {
    const now = this.now()
    const explicit = retryAfterDeadline(headers.get('retry-after'), now)
    const exhausted = headers.get('x-ratelimit-remaining') === '0'
    const reset = exhausted ? Number(headers.get('x-ratelimit-reset')) * 1000 : 0
    const quotaDeadline = Number.isFinite(reset) && reset > now ? reset : 0
    const deadline = Math.max(explicit ?? 0, quotaDeadline)
    if (!deadline && !limited && !exhausted) return
    const until = deadline || now + RATE_LIMIT_DEFAULT_BACKOFF_MS
    const previous = this.getWait(login)
    const reason = exhausted ? 'quota' : limited ? 'throttled' : 'retry-after'
    if (previous && (until < previous.until ||
        (until === previous.until && !(previous.reason === 'retry-after' && reason === 'throttled')))) return
    this.db.setSetting(`githubRefreshWait:${login.toLowerCase()}`, JSON.stringify({ until, reason }))
  }
}
