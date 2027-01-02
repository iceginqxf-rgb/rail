import { extractCommentAgentSessions } from '../shared/agent-sessions'
import { isCompletedStatus, isPullRequestHeadOid, normalizeStatusKey } from '../shared/helpers'
import {
  budgetTier,
  computeRateLimitBackoffUntil,
  isRateLimitMessage,
  MANUAL_REFRESH_COOLDOWN_MS,
  refreshCooldownMs,
  type IssueReadTrigger,
  type RefreshTrigger
} from '../shared/sync-policy'
import {
  assignRepoAccounts,
  filterPullRequestsByRepos,
  matchRepoAccount
} from '../shared/workspace-model'
import type {
  AccountApiQuota,
  AccountApiUsage,
  ApiUsageSource,
  BudgetTier,
  GitHubAccount,
  IssueActivityPayload,
  LinkedIssueSummary,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  PullRequestSyncScope,
  RailComment,
  RailSnapshot,
  SyncRefreshResult
} from '../shared/types'
import { currentApiUsageSource, fetchGraphQLQuota, withApiUsage, type GraphQLUsage } from './api-usage'
import { RailDatabase } from './db'
import { discoverGhAccounts, getGhTokenForUser } from './gh-auth'
import {
  addIssueComment,
  fetchIssueDetails,
  fetchIssuesClosedByMerge,
  fetchRepoPullRequests,
  fetchViewer,
  fetchViewerRepos,
  GitHubGraphQLError,
  markPullRequestReady,
  mergePullRequest
} from './github-graphql'
import { assertRestResponseOk, githubRest, REST_RATE_LIMIT_ERROR } from './github-rest'
import { ReadGate } from './read-gate'
import { cleanupCompletedWorktrees } from './worktree-dispatch'

export type SyncListener = (snapshot: RailSnapshot) => void

export interface WorkspaceReposProvider {
  allGithubRepos(): string[]
  workspaceGithubRepos(workspaceRoot: string, workstreamId?: string | null): string[]
  /** Workspace-linked GitHub account preference, keyed by lowercase owner/repo. */
  repoAccountLogins?(workspaceRoot?: string | null, workstreamId?: string | null): Record<string, string>
}

const QUOTA_WINDOW_MS = 60 * 60_000
const QUOTA_CACHE_SETTING = 'apiQuotaCache'
const REPO_ACCOUNT_CACHE_SETTING = 'syncRepoAccountCache'

class AccountPausedError extends Error {
  retryAt: number
  constructor(login: string, retryAt: number) {
    super(`GitHub API rate limit exceeded for ${login}; retry at ${new Date(retryAt).toISOString()}`)
    this.name = 'AccountPausedError'
    this.retryAt = retryAt
  }
}

export class RailSyncEngine {
  private db: RailDatabase
  private getResolvedTheme: () => 'light' | 'dark'
  private workspaceRepos?: WorkspaceReposProvider
  private tokenCache = new Map<string, string>()
  private listeners = new Set<SyncListener>()
  private activeSyncCount = 0
  private inFlightByScope = new Map<string, Promise<SyncRefreshResult>>()
  private lastSuccessAtByScope = new Map<string, number>()
  private lastFailureAtByScope = new Map<string, number>()
  private lastRefreshAtByAccount = new Map<string, number>()
  private lastCatalogAtByAccount = new Map<string, number>()
  private repoPullRequests = new ReadGate<void>()
  private issueActivity = new ReadGate<IssueActivityPayload>()
  private quotaReads = new ReadGate<void>()
  private apiQuotaByLogin = new Map<string, AccountApiQuota>()
  private rateLimitBackoffUntil = new Map<string, number>()
  private actionsUnderWay = new Map<string, Promise<unknown>>()
  private syncingAccounts = new Set<string>()
  private windowVisible = false

  constructor(
    db: RailDatabase,
    getResolvedTheme: () => 'light' | 'dark' = () => 'dark',
    workspaceRepos?: WorkspaceReposProvider
  ) {
    this.db = db
    this.getResolvedTheme = getResolvedTheme
    this.workspaceRepos = workspaceRepos
    this.apiQuotaByLogin = this.loadQuotaCache()
  }

  private loadQuotaCache(): Map<string, AccountApiQuota> {
    const out = new Map<string, AccountApiQuota>()
    if (typeof this.db.getSetting !== 'function') return out
    const raw = this.db.getSetting(QUOTA_CACHE_SETTING, '')
    if (!raw) return out
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (!parsed || typeof parsed !== 'object') return out
      for (const [login, value] of Object.entries(parsed)) {
        if (!value || typeof value !== 'object') continue
        const quota = value as Record<string, unknown>
        const limit = Number(quota.limit)
        const remaining = Number(quota.remaining)
        const resetAt = Number(quota.resetAt)
        if (!login || !Number.isFinite(limit) || !Number.isFinite(remaining) || !Number.isFinite(resetAt) || limit <= 0) continue
        out.set(login, {
          limit,
          used: Math.max(0, limit - remaining),
          remaining: Math.max(0, remaining),
          resetAt
        })
      }
    } catch {
      // Ignore an unreadable cache and ask GitHub again.
    }
    return out
  }

  private persistQuotaCache(): void {
    if (typeof this.db.setSetting !== 'function') return
    this.db.setSetting(QUOTA_CACHE_SETTING, JSON.stringify(Object.fromEntries(this.apiQuotaByLogin)))
  }

  private tierOf(login: string): BudgetTier {
    return budgetTier(this.apiQuotaByLogin.get(login), Date.now())
  }

  private aggregateBudgetTier(accounts: ReadonlyArray<{ login: string }>): BudgetTier {
    let worst: BudgetTier = 'normal'
    for (const account of accounts) {
      const tier = this.tierOf(account.login)
      if (tier === 'critical') return 'critical'
      if (tier === 'saving') worst = 'saving'
    }
    return worst
  }

  setWorkspaceReposProvider(provider: WorkspaceReposProvider): void {
    this.workspaceRepos = provider
  }

  private get isSyncing(): boolean {
    return this.activeSyncCount > 0
  }

  private async runTracked<T>(fn: () => Promise<T>, opts?: { quiet?: boolean }): Promise<T> {
    this.activeSyncCount += 1
    if (!opts?.quiet) this.emitSnapshot()
    try {
      return await fn()
    } finally {
      this.activeSyncCount = Math.max(0, this.activeSyncCount - 1)
      if (!opts?.quiet) this.emitSnapshot()
    }
  }

  private once<T>(key: string, action: () => Promise<T>): Promise<T> {
    const existing = this.actionsUnderWay.get(key) as Promise<T> | undefined
    if (existing) return existing
    const running = action().finally(() => this.actionsUnderWay.delete(key))
    this.actionsUnderWay.set(key, running)
    return running
  }

  private isAccountBackedOff(login: string, nowMs = Date.now()): boolean {
    if (nowMs < (this.rateLimitBackoffUntil.get(login) ?? 0)) return true
    const paused = typeof this.db.listPausedAccounts === 'function'
      ? this.db.listPausedAccounts().find((account) => account.login === login)
      : undefined
    return Boolean(paused && paused.until > nowMs)
  }

  private getEarliestRetryAt(logins: string[], nowMs = Date.now()): number | null {
    const candidates = logins
      .map((login) => this.rateLimitBackoffUntil.get(login) ?? 0)
      .filter((at) => at > nowMs)
    const pausedAccounts = typeof this.db.listPausedAccounts === 'function'
      ? this.db.listPausedAccounts()
      : []
    for (const paused of pausedAccounts) {
      if (logins.includes(paused.login) && paused.until > nowMs) candidates.push(paused.until)
    }
    return candidates.length > 0 ? Math.min(...candidates) : null
  }

  private isRateLimitError(err: unknown): boolean {
    if (err instanceof GitHubGraphQLError) {
      return err.isRateLimit || isRateLimitMessage(err.message, err.status)
    }
    if (err instanceof Error) return isRateLimitMessage(err.message)
    return false
  }

  private pauseAccountUntil(login: string, until: number): void {
    const previous = this.rateLimitBackoffUntil.get(login) ?? 0
    const paused = typeof this.db.listPausedAccounts === 'function'
      ? this.db.listPausedAccounts().find((account) => account.login === login)?.until ?? 0
      : 0
    const next = Math.max(previous, paused, until)
    if (next > previous) this.rateLimitBackoffUntil.set(login, next)
    if (typeof this.db.setAccountPausedUntil === 'function' && next > paused) {
      this.db.setAccountPausedUntil(login, next)
    }
  }

  private noteRateLimit(login: string, err: unknown): void {
    if (err instanceof AccountPausedError) return
    if (!this.isRateLimitError(err)) return
    const nowMs = Date.now()
    let retryAt = nowMs + 60_000
    if (err instanceof GitHubGraphQLError) {
      retryAt = computeRateLimitBackoffUntil({
        // rateLimitResetAt is already an epoch-seconds value from x-ratelimit-reset.
        resetEpochSec: err.rateLimitResetAt,
        retryAfterHeader: err.retryAfterHeader,
        nowMs
      })
    }
    this.pauseAccountUntil(login, retryAt)
  }

  private recordSyncError(login: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    this.db.setAccountSyncState(login, null, message)
    this.noteRateLimit(login, err)
  }

  onSnapshot(listener: SyncListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emitSnapshot(): void {
    const snapshot = this.getSnapshot()
    for (const listener of this.listeners) listener(snapshot)
  }

  notifyAppearanceChanged(): void {
    this.emitSnapshot()
  }

  private scopedGithubRepos(scope?: PullRequestSyncScope): string[] {
    if (scope?.repos && scope.repos.length > 0) {
      return [...new Set(scope.repos.map((repo) => repo.trim()).filter((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo)))]
    }
    if (!this.workspaceRepos) return []
    if (scope?.workspaceRoot) {
      return this.workspaceRepos.workspaceGithubRepos(scope.workspaceRoot, scope.workstreamId)
    }
    return this.workspaceRepos.allGithubRepos()
  }

  private repoAccountLogins(scope?: {
    workspaceRoot?: string | null
    workstreamId?: string | null
  }): Record<string, string> {
    const raw = this.workspaceRepos?.repoAccountLogins?.(
      scope?.workspaceRoot ?? null,
      scope?.workstreamId ?? null
    )
    if (!raw) return {}
    const enabledLogins = new Set(
      this.db.listAccounts()
        .filter((account) => account.enabled !== false)
        .map((account) => account.login.trim().toLowerCase())
        .filter(Boolean)
    )
    const out: Record<string, string> = {}
    for (const [repo, login] of Object.entries(raw)) {
      const key = repo.trim().toLowerCase()
      const trimmed = typeof login === 'string' ? login.trim() : ''
      if (!/^[\w.-]+\/[\w.-]+$/.test(key) || !trimmed) continue
      if (!enabledLogins.has(trimmed.toLowerCase())) continue
      out[key] = trimmed
    }
    return out
  }

  private requireEnabledWriteAccount(loginInput: string): GitHubAccount {
    const login = typeof loginInput === 'string' ? loginInput.trim() : ''
    if (!login) throw new Error('Missing GitHub account')
    const account = this.db.listAccounts().find(
      (candidate) => candidate.login.trim().toLowerCase() === login.toLowerCase()
    )
    if (!account) {
      throw new Error(`GitHub account "${login}" is not connected or has been removed`)
    }
    if (account.enabled === false) {
      throw new Error(`GitHub account "${account.login}" is disabled; enable it in Settings before changing pull requests`)
    }
    return account
  }

  /** Snapshot is the lightweight account/PR projection of the current workspace repositories. */
  getSnapshot(): RailSnapshot {
    const snapshot = this.db.getSnapshot(this.isSyncing, this.getResolvedTheme())
    const enabledLogins = new Set(
      snapshot.accounts
        .filter((account) => account.enabled !== false)
        .map((account) => account.login.trim().toLowerCase())
    )
    snapshot.pullRequests = snapshot.pullRequests.filter((pr) =>
      enabledLogins.has(pr.accountLogin.trim().toLowerCase())
    )
    if (this.workspaceRepos) {
      const repos = this.scopedGithubRepos()
      snapshot.pullRequests = filterPullRequestsByRepos(snapshot.pullRequests, repos)
    }
    const nowMs = Date.now()
    const limits = new Map(this.rateLimitBackoffUntil)
    if (typeof this.db.listPausedAccounts === 'function') {
      for (const paused of this.db.listPausedAccounts()) {
        if (!Number.isFinite(paused.until)) continue
        const previous = limits.get(paused.login) ?? 0
        if (paused.until > previous) limits.set(paused.login, paused.until)
      }
    }
    snapshot.syncStatus.rateLimits = [...limits.entries()]
      .filter(([, until]) => until > nowMs)
      .map(([login, until]) => ({ login, retryAt: until }))
    const enabled = snapshot.accounts.filter((account) => account.enabled)
    snapshot.syncStatus.budgetTier = this.aggregateBudgetTier(enabled)
    snapshot.syncStatus.accountSync = enabled.map((account) => {
      const tier = this.tierOf(account.login)
      const cooldown = refreshCooldownMs('manual', 'catalog', tier)
      const persistedLast = account.lastSyncAt ? Date.parse(account.lastSyncAt) : 0
      const last = this.lastCatalogAtByAccount.get(account.login) ?? (Number.isFinite(persistedLast) ? persistedLast : 0)
      return {
        login: account.login,
        syncing: this.syncingAccounts.has(account.login),
        readyAt: last > 0 && cooldown !== null ? last + cooldown : null,
        budgetTier: tier
      }
    })
    return snapshot
  }

  async start(): Promise<void> {
    await this.initAccounts()
    await this.refreshCurrentView('startup')
  }

  async initAccounts(): Promise<void> {
    await withApiUsage({ source: 'startup' }, () => this.scanConfiguredAccounts())
  }

  async scanConfiguredAccounts(): Promise<void> {
    const ghAccounts = await discoverGhAccounts(true)
    for (const acc of ghAccounts) {
      if (!this.db.getPatToken(acc.login)) this.db.upsertAccount({ login: acc.login, source: 'gh' })
    }
    // Reauthorizing in the browser can rotate the token while the login stays the same.
    this.tokenCache.clear()
    if (typeof this.db.listAccounts === 'function') {
      for (const account of this.db.listAccounts()) {
        if (account.enabled === false) continue
        if (!this.canAutoRefreshCatalog(account.login, account.lastSyncAt)) continue
        try {
          await this.fetchAndStoreViewerRepos(account.login)
          this.db.setAccountSyncState?.(account.login, new Date(Date.now()).toISOString(), null)
        } catch {
          // Keep the previously cached catalog when a refresh fails.
        }
      }
    }
    this.emitSnapshot()
  }

  private canAutoRefreshCatalog(login: string, persistedLastAt?: string | null): boolean {
    if (this.isAccountBackedOff(login)) return false
    const cooldown = refreshCooldownMs('focus', 'catalog', this.tierOf(login))
    if (cooldown === null) return false
    const persisted = persistedLastAt ? Date.parse(persistedLastAt) : 0
    const last = this.lastCatalogAtByAccount.get(login) ??
      (Number.isFinite(persisted) ? persisted : 0)
    return !(last > 0 && Date.now() - last < cooldown)
  }

  async addPatAccount(patToken: string): Promise<void> {
    const token = typeof patToken === 'string' ? patToken.trim() : ''
    if (!token) throw new Error('Missing GitHub token')
    const viewer = await fetchViewer(token)
    this.tokenCache.set(viewer.login, token)
    this.db.upsertAccount({
      login: viewer.login,
      nodeId: viewer.id,
      avatarUrl: viewer.avatarUrl,
      source: 'pat',
      patToken: token,
      enabled: true
    })
    this.emitSnapshot()
    await this.syncAccount(viewer.login)
  }

  forgetAccount(login: string): void {
    this.tokenCache.delete(login)
    this.rateLimitBackoffUntil.delete(login)
    this.lastRefreshAtByAccount.delete(login)
    this.lastCatalogAtByAccount.delete(login)
    this.apiQuotaByLogin.delete(login)
    this.persistQuotaCache()
  }

  startBackgroundSync(): void {
    // GitHub is read on explicit refreshes and focus, never on a background timer.
  }

  stopBackgroundSync(): void {
    // Kept for lifecycle symmetry; there is no interval to clear.
  }

  setWindowVisible(visible: boolean): void {
    const next = visible === true
    if (next === this.windowVisible) return
    this.windowVisible = next
    if (next) void this.refreshCurrentView('focus')
  }

  setActiveContext(): void {
    // Retained as a no-op for callers that still report navigation state.
  }

  private async resolveToken(login: string, forceRefresh = false): Promise<string | null> {
    if (!forceRefresh && this.tokenCache.has(login)) return this.tokenCache.get(login) ?? null
    const pat = this.db.getPatToken(login)
    if (pat) {
      this.tokenCache.set(login, pat)
      return pat
    }
    const ghToken = await getGhTokenForUser(login)
    if (ghToken) {
      this.tokenCache.set(login, ghToken)
      return ghToken
    }
    return null
  }

  private readonly recordApiUsage = (
    login: string,
    source: ApiUsageSource,
    usage: GraphQLUsage
  ): void => {
    if (usage.cost > 0) {
      this.db.recordApiUsage({ login, source, operation: usage.operation, points: usage.cost })
    }
    if (usage.limit && usage.remaining !== null && usage.resetAt !== null) {
      this.apiQuotaByLogin.set(login, {
        limit: usage.limit,
        used: Math.max(0, usage.limit - usage.remaining),
        remaining: usage.remaining,
        resetAt: usage.resetAt
      })
      this.persistQuotaCache()
    }
  }

  async getApiUsage(): Promise<AccountApiUsage[]> {
    const accounts = this.db.listAccounts().filter((a) => a.enabled)
    return await Promise.all(
      accounts.map(async ({ login }) => {
        if (!this.isAccountBackedOff(login) &&
          !this.quotaReads.isFresh(login, 30_000) && !this.quotaReads.failedWithin(login, 30_000)) {
          await this.quotaReads.read(login, async () => {
            const fresh = await this.withToken(login, fetchGraphQLQuota)
            if (fresh) {
              this.apiQuotaByLogin.set(login, fresh)
              this.persistQuotaCache()
            }
          }).catch(() => { /* Keep the previous quota until its reset time. */ })
        }
        const known = this.apiQuotaByLogin.get(login) ?? null
        const nowMs = Date.now()
        const quota = known && known.resetAt > nowMs ? known : null
        const bySource = this.db.summarizeApiUsage(login, (quota?.resetAt ?? nowMs) - QUOTA_WINDOW_MS)
        return {
          login,
          quota,
          railPoints: bySource.reduce((sum, row) => sum + row.points, 0),
          railRequests: bySource.reduce((sum, row) => sum + row.requests, 0),
          bySource
        }
      })
    )
  }

  private withToken<T>(login: string, fn: (token: string) => Promise<T>): Promise<T> {
    return withApiUsage({ login, record: this.recordApiUsage }, () => this.callWithToken(login, fn))
  }

  private async callWithToken<T>(login: string, fn: (token: string) => Promise<T>): Promise<T> {
    const pausedUntil = this.getEarliestRetryAt([login])
    if (pausedUntil) throw new AccountPausedError(login, pausedUntil)
    const token = await this.resolveToken(login, false)
    if (!token) throw new Error(`No GitHub token found for account "${login}"`)
    try {
      try {
        return await fn(token)
      } catch (err) {
        if (err instanceof GitHubGraphQLError && err.status === 401) {
          const refreshed = await this.resolveToken(login, true)
          if (refreshed && refreshed !== token) return await fn(refreshed)
        }
        throw err
      }
    } catch (err) {
      this.noteRateLimit(login, err)
      throw err
    }
  }

  private runScopedRefresh(
    scopeKey: string,
    cooldownMs: number,
    fn: () => Promise<SyncRefreshResult>,
    opts?: { bypassCooldown?: boolean; quiet?: boolean }
  ): Promise<SyncRefreshResult> {
    const existing = this.inFlightByScope.get(scopeKey)
    if (existing && !opts?.bypassCooldown) return existing
    const nowMs = Date.now()
    if (!opts?.bypassCooldown && cooldownMs > 0) {
      const last = Math.max(this.lastSuccessAtByScope.get(scopeKey) ?? 0, this.lastFailureAtByScope.get(scopeKey) ?? 0)
      if (last > 0 && nowMs - last < cooldownMs) {
        return Promise.resolve({
          status: 'cooldown',
          cooldownRemainingSec: Math.max(1, Math.ceil((cooldownMs - (nowMs - last)) / 1000))
        })
      }
    }
    const running = this.runTracked(fn, { quiet: opts?.quiet }).then(
      (result) => {
        if (result.status === 'refreshed') this.lastSuccessAtByScope.set(scopeKey, Date.now())
        else this.lastFailureAtByScope.set(scopeKey, Date.now())
        return result
      }
    ).finally(() => {
      if (this.inFlightByScope.get(scopeKey) === running) this.inFlightByScope.delete(scopeKey)
    })
    this.inFlightByScope.set(scopeKey, running)
    return running
  }

  async refreshCurrentView(
    trigger: RefreshTrigger | 'startup' = 'manual'
  ): Promise<SyncRefreshResult> {
    const source: ApiUsageSource = trigger === 'startup' ? 'startup' : trigger
    const automatic = trigger !== 'manual'
    const effectiveTrigger: RefreshTrigger = trigger === 'startup' ? 'focus' : trigger
    return await withApiUsage({ source: source || currentApiUsageSource() }, () =>
      this.scopedGithubRepos({}).length === 0
        ? Promise.resolve({ status: 'refreshed' as const })
        : this.runScopedRefresh(
            'pull_requests',
            MANUAL_REFRESH_COOLDOWN_MS,
            () => this.syncPullRequestsInternal({}, { trigger: effectiveTrigger, automatic }),
            { bypassCooldown: !automatic }
          )
    )
  }

  async syncAccount(login: string): Promise<SyncRefreshResult> {
    return await withApiUsage({ source: 'manual' }, () => this.runScopedRefresh(
      `account:${login}`,
      MANUAL_REFRESH_COOLDOWN_MS,
      () => this.refreshAccount(login),
      { bypassCooldown: true }
    ))
  }

  private async fetchAndStoreViewerRepos(login: string): Promise<void> {
    await this.withToken(login, async (token) => {
      const repos = await fetchViewerRepos(token, login)
      this.db.replaceAccountRepos(login, repos)
    })
    this.lastCatalogAtByAccount.set(login, Date.now())
  }

  /** Force-refresh the remote repository catalog for one authorized GitHub account. */
  async refreshAccountRepos(loginInput: string): Promise<void> {
    const login = typeof loginInput === 'string' ? loginInput.trim() : ''
    if (!login) throw new Error('Missing GitHub account')
    await withApiUsage({ source: 'manual' }, async () => {
      await this.fetchAndStoreViewerRepos(login)
      this.emitSnapshot()
    })
  }

  private async refreshAccount(login: string): Promise<SyncRefreshResult> {
    if (this.syncingAccounts.has(login)) return { status: 'cooldown', cooldownRemainingSec: 2 }
    const retryAt = this.getEarliestRetryAt([login])
    if (retryAt) return { status: 'rate_limited', retryAt }
    this.syncingAccounts.add(login)
    try {
      await this.withToken(login, async (token) => {
        const viewer = await fetchViewer(token)
        this.db.upsertAccount({
          login: viewer.login,
          nodeId: viewer.id,
          avatarUrl: viewer.avatarUrl,
          source: this.db.getPatToken(login) ? 'pat' : 'gh'
        })
      })
      await this.fetchAndStoreViewerRepos(login)
      this.db.setAccountSyncState(login, new Date().toISOString(), null)
      return { status: 'refreshed' }
    } catch (err) {
      this.recordSyncError(login, err)
      const nextRetry = this.getEarliestRetryAt([login])
      if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
      return { status: 'error' }
    } finally {
      this.syncingAccounts.delete(login)
      this.emitSnapshot()
    }
  }

  async syncAccountCatalog(login: string): Promise<void> {
    const cooldown = refreshCooldownMs('focus', 'catalog', this.tierOf(login))
    if (cooldown === null) return
    const last = this.lastCatalogAtByAccount.get(login) ?? 0
    if (last > 0 && Date.now() - last < cooldown) return
    await this.refreshAccount(login)
  }

  async syncPullRequests(scope: PullRequestSyncScope = {}): Promise<SyncRefreshResult> {
    const key = `prs:${scope.workspaceRoot ?? '*'}:${(scope.repos ?? []).join(',')}`
    return await withApiUsage({ source: 'manual' }, () =>
      this.runScopedRefresh(key, MANUAL_REFRESH_COOLDOWN_MS, () => this.syncPullRequestsInternal(scope), { bypassCooldown: true })
    )
  }

  private repoAccountCache(): Record<string, string> {
    if (typeof this.db.getSetting !== 'function') return {}
    const raw = this.db.getSetting(REPO_ACCOUNT_CACHE_SETTING, '')
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, string> = {}
      for (const [repo, login] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof repo === 'string' && typeof login === 'string' && login.trim()) {
          out[repo.toLowerCase()] = login.trim()
        }
      }
      return out
    } catch {
      return {}
    }
  }

  private rememberRepoAccount(repoNameWithOwner: string, login: string): void {
    const repo = repoNameWithOwner.trim().toLowerCase()
    if (!repo || !login) return
    if (typeof this.db.setSetting !== 'function') return
    const cache = this.repoAccountCache()
    if (cache[repo] === login) return
    cache[repo] = login
    this.db.setSetting(REPO_ACCOUNT_CACHE_SETTING, JSON.stringify(cache))
  }

  private candidateAccountsForRepo(
    repoNameWithOwner: string,
    enabledLogins: string[],
    matchedLogin: string | null | undefined,
    repoCache: Record<string, string>,
    preferredLogin?: string | null
  ): string[] {
    const out: string[] = []
    const add = (login: string | null | undefined): void => {
      const needle = login?.trim().toLowerCase()
      if (!needle) return
      const canonical = enabledLogins.find((candidate) => candidate.toLowerCase() === needle)
      if (canonical && !out.includes(canonical)) out.push(canonical)
    }
    add(preferredLogin)
    add(repoCache[repoNameWithOwner.toLowerCase()])
    add(matchedLogin)
    for (const login of enabledLogins) add(login)
    return out
  }

  private automaticAccountBlock(
    login: string,
    trigger: RefreshTrigger,
    nowMs: number
  ): { blocked: boolean; waitMs: number; critical: boolean } {
    const tier = this.tierOf(login)
    const cooldown = refreshCooldownMs(trigger, 'pull_requests', tier)
    if (cooldown === null) return { blocked: true, waitMs: 0, critical: true }
    const last = this.lastRefreshAtByAccount.get(login) ?? 0
    if (last > 0 && nowMs - last < cooldown) {
      return { blocked: true, waitMs: cooldown - (nowMs - last), critical: false }
    }
    return { blocked: false, waitMs: 0, critical: false }
  }

  private async syncPullRequestsInternal(
    scope: PullRequestSyncScope,
    options?: { trigger?: RefreshTrigger; automatic?: boolean }
  ): Promise<SyncRefreshResult> {
    const repos = this.scopedGithubRepos(scope)
    if (repos.length === 0) {
      // Without associated GitHub repositories Rail sends no request at all.
      return { status: 'refreshed' }
    }
    const accounts = this.db.listAccounts().filter((account) => account.enabled)
    if (accounts.length === 0) return { status: 'refreshed' }
    const enabledLogins = accounts.map((account) => account.login)
    const ownedReposByLogin: Record<string, string[]> = {}
    for (const cached of this.db.listRepos()) {
      const list = ownedReposByLogin[cached.accountLogin] ?? []
      list.push(cached.nameWithOwner)
      ownedReposByLogin[cached.accountLogin] = list
    }
    const matched = assignRepoAccounts(
      repos,
      accounts.map((account) => ({ login: account.login, enabled: account.enabled })),
      ownedReposByLogin
    )
    const assignmentByRepo = new Map(matched.map((item) => [item.repoNameWithOwner.toLowerCase(), item.accountLogin]))
    const preferredByRepo = this.repoAccountLogins(scope)
    const repoCache = this.repoAccountCache()
    const automatic = options?.automatic === true
    const trigger = options?.trigger ?? 'manual'
    const nowMs = Date.now()

    let anySuccess = false
    let anyError = false
    let budgetBlocked = false
    let minBudgetWait = 0
    const failedRepos: string[] = []
    const failedErrors = new Map<string, unknown>()
    const skippedBackoffLogins = new Set<string>()
    const batchEligibleLogins = new Set(enabledLogins)
    const batchRefreshStarts = new Map<string, number>()

    if (automatic) {
      for (const login of enabledLogins) {
        const block = this.automaticAccountBlock(login, trigger, nowMs)
        if (!block.blocked) continue
        batchEligibleLogins.delete(login)
        budgetBlocked = true
        if (block.waitMs > 0) {
          minBudgetWait = minBudgetWait > 0 ? Math.min(minBudgetWait, block.waitMs) : block.waitMs
        }
      }
    }

    const recordBatchStart = (login: string, startedAt: number): void => {
      const previous = batchRefreshStarts.get(login)
      if (previous === undefined || startedAt < previous) batchRefreshStarts.set(login, startedAt)
    }

    for (const repoNameWithOwner of repos) {
      const repoKey = repoNameWithOwner.toLowerCase()
      const candidates = this.candidateAccountsForRepo(
        repoNameWithOwner,
        enabledLogins,
        assignmentByRepo.get(repoKey),
        repoCache,
        preferredByRepo[repoKey]
      )
      const eligible: string[] = []
      for (const login of candidates) {
        if (automatic) {
          if (!batchEligibleLogins.has(login)) continue
          // Quota usage is refreshed after each repository read; pause remaining repos
          // for this account as soon as the batch reaches the critical tier.
          const tier = this.tierOf(login)
          if (refreshCooldownMs(trigger, 'pull_requests', tier) === null) {
            budgetBlocked = true
            continue
          }
        }
        if (this.isAccountBackedOff(login, Date.now())) {
          skippedBackoffLogins.add(login)
          continue
        }
        eligible.push(login)
      }
      if (eligible.length === 0) continue

      let repoOk = false
      const attemptedErrors: Array<{ login: string; err: unknown }> = []
      for (const login of eligible) {
        const startedAt = Date.now()
        recordBatchStart(login, startedAt)
        try {
          await this.readRepoPullRequests(login, repoNameWithOwner, { reuseMs: MANUAL_REFRESH_COOLDOWN_MS })
          this.rememberRepoAccount(repoNameWithOwner, login)
          repoOk = true
          anySuccess = true
          break
        } catch (err) {
          this.noteRateLimit(login, err)
          attemptedErrors.push({ login, err })
        }
      }
      if (!repoOk) {
        anyError = true
        failedRepos.push(repoNameWithOwner)
        for (const { login, err } of attemptedErrors) failedErrors.set(login, err)
      }
    }

    for (const [login, startedAt] of batchRefreshStarts) {
      const previous = this.lastRefreshAtByAccount.get(login) ?? 0
      if (startedAt > previous) this.lastRefreshAtByAccount.set(login, startedAt)
    }

    if (failedErrors.size > 0) {
      for (const [login, err] of failedErrors) this.recordSyncError(login, err)
    }

    const nextRetry = this.getEarliestRetryAt(
      [...failedErrors.keys(), ...skippedBackoffLogins],
      Date.now()
    )
    if (anyError) {
      if (!anySuccess && nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
      return { status: 'error', failedRepos }
    }
    if (anySuccess) return { status: 'refreshed' }
    if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
    if (budgetBlocked) {
      return {
        status: 'cooldown',
        ...(minBudgetWait > 0 ? { cooldownRemainingSec: Math.max(1, Math.ceil(minBudgetWait / 1000)) } : {})
      }
    }
    return { status: 'refreshed' }
  }

  private async readRepoPullRequests(
    login: string,
    repoName: string,
    opts: { reuseMs: number } | { fresh: true }
  ): Promise<void> {
    const pausedUntil = this.getEarliestRetryAt([login])
    if (pausedUntil) throw new AccountPausedError(login, pausedUntil)
    const key = `${login.trim().toLowerCase()}:${repoName.trim().toLowerCase()}`
    const fresh = 'fresh' in opts
    if (!fresh && this.repoPullRequests.isFresh(key, opts.reuseMs)) return
    await this.repoPullRequests.read(
      key,
      async () => {
        const prs = await this.withToken(login, (token) => fetchRepoPullRequests(token, login, repoName))
        this.db.replaceRepoPullRequests(login, repoName, prs)
      },
      { fresh }
    )
  }

  /** Which account credential owns a repository (linked preference, successful fallback, owner login, then catalog). */
  accountForRepo(repoNameWithOwner: string, workspaceRoot?: string | null): GitHubAccount | null {
    const key = repoNameWithOwner.trim().toLowerCase()
    const accounts = this.db.listAccounts().filter((account) => account.enabled)
    const preferredLogin = this.repoAccountLogins({ workspaceRoot })[key]
    if (preferredLogin) {
      const preferredAccount = accounts.find(
        (account) => account.login.toLowerCase() === preferredLogin.toLowerCase()
      )
      if (preferredAccount) return preferredAccount
    }
    const cachedLogin = this.repoAccountCache()[key]
    const cachedAccount = cachedLogin
      ? accounts.find((account) => account.login === cachedLogin)
      : undefined
    if (cachedAccount) return cachedAccount
    const ownedReposByLogin: Record<string, string[]> = {}
    for (const cached of this.db.listRepos()) {
      ;(ownedReposByLogin[cached.accountLogin] ??= []).push(cached.nameWithOwner)
    }
    const login = matchRepoAccount(
      repoNameWithOwner,
      accounts.map((account) => ({ login: account.login, enabled: account.enabled })),
      ownedReposByLogin
    )
    return accounts.find((account) => account.login === login) ?? null
  }

  /**
   * Fetch one GitHub Issue with a minimal REST call using an enabled configured
   * account. Accounts are tried in the same order as repository sync, so a
   * successful org repository mapping is reused and failures fall back.
   */
  async lookupGitHubIssue(
    owner: string,
    repo: string,
    number: number,
    workspaceRoot?: string | null
  ): Promise<LinkedIssueSummary> {
    const repoName = `${owner}/${repo}`
    const accounts = this.db.listAccounts().filter((account) => account.enabled)
    if (accounts.length === 0) throw new Error('No enabled GitHub account is configured')
    const enabledLogins = accounts.map((account) => account.login)
    const ownedReposByLogin: Record<string, string[]> = {}
    for (const cached of this.db.listRepos()) {
      ;(ownedReposByLogin[cached.accountLogin] ??= []).push(cached.nameWithOwner)
    }
    const matchedLogin = matchRepoAccount(
      repoName,
      accounts.map((account) => ({ login: account.login, enabled: account.enabled })),
      ownedReposByLogin
    )
    const preferredLogin = this.repoAccountLogins({ workspaceRoot })[repoName.toLowerCase()]
    const candidates = this.candidateAccountsForRepo(
      repoName,
      enabledLogins,
      matchedLogin,
      this.repoAccountCache(),
      preferredLogin
    )
    if (candidates.length === 0) throw new Error('No enabled GitHub account can read this repository')
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`
    let lastError: unknown = null
    for (const login of candidates) {
      if (this.isAccountBackedOff(login, Date.now())) {
        lastError = new Error(REST_RATE_LIMIT_ERROR)
        continue
      }
      try {
        const res = await withApiUsage({ source: 'issue' }, () =>
          this.withToken(login, (token) => githubRest(token, path, undefined, {
            onRateLimit: (until) => {
              this.pauseAccountUntil(login, until)
            }
          }))
        )
        if (res.rateLimited) {
          lastError = new Error(REST_RATE_LIMIT_ERROR)
          continue
        }
        if (res.status === 404) {
          lastError = new Error(`Issue ${repoName}#${number} was not found or the configured account lacks repo access`)
          continue
        }
        assertRestResponseOk(res)
        const json = res.json
        if (!json) throw new Error('GitHub returned an empty Issue response')
        if (json.pull_request) {
          lastError = new Error(`${repoName}#${number} is a pull request, not an issue`)
          continue
        }
        const url = typeof json.html_url === 'string' && json.html_url.trim()
          ? json.html_url.trim()
          : `https://github.com/${owner}/${repo}/issues/${number}`
        const state = typeof json.state === 'string' && json.state.toLowerCase() === 'closed' ? 'closed' : 'open'
        const title = typeof json.title === 'string' && json.title.trim() ? json.title : `Issue #${number}`
        const nodeId = typeof json.node_id === 'string' && json.node_id ? json.node_id : undefined
        this.rememberRepoAccount(repoName, login)
        return {
          owner,
          repo,
          number,
          url,
          title,
          state,
          ...(nodeId ? { nodeId } : {})
        }
      } catch (err) {
        lastError = err
        this.noteRateLimit(login, err)
      }
    }
    throw lastError instanceof Error ? lastError : new Error(`Could not load Issue ${repoName}#${number}`)
  }

  getIssueActivity(
    issueId: string,
    result: SyncRefreshResult = { status: 'cooldown' }
  ): IssueActivityPayload {
    const cached = this.issueActivity.last(issueId)
    return {
      comments: this.db.listIssueComments(issueId).map((comment) => {
        const agentSessions = extractCommentAgentSessions(comment)
        return agentSessions.length > 0 ? { ...comment, agentSessions } : comment
      }),
      events: cached?.events ?? [],
      linkedPrs: cached?.linkedPrs ?? [],
      readAt: this.issueActivity.readAt(issueId) || null,
      result
    }
  }

  async loadIssueComments(
    accountLogin: string,
    issueId: string,
    trigger: IssueReadTrigger = 'open'
  ): Promise<IssueActivityPayload> {
    const retryAt = this.getEarliestRetryAt([accountLogin])
    if (retryAt) return this.getIssueActivity(issueId, { status: 'rate_limited', retryAt })
    try {
      return await withApiUsage({ source: 'issue' }, () =>
        this.issueActivity.read(issueId, async () => {
          const details = await this.withToken(accountLogin, (token) => fetchIssueDetails(token, issueId))
          this.db.replaceIssueComments(issueId, details.comments, details.detectedSessions, details.commentsTotal)
          return {
            comments: details.comments,
            events: details.events,
            linkedPrs: details.linkedPrs,
            readAt: Date.now(),
            result: { status: 'refreshed' }
          }
        }, { fresh: trigger === 'manual' })
      )
    } catch (err) {
      this.recordSyncError(accountLogin, err)
      const nextRetry = this.getEarliestRetryAt([accountLogin])
      return this.getIssueActivity(issueId, nextRetry ? { status: 'rate_limited', retryAt: nextRetry } : { status: 'error' })
    }
  }

  async mergePullRequest(input: MergePullRequestInput): Promise<{
    activity: IssueActivityPayload | null
    affectedIssueIds: string[]
  }> {
    const account = this.requireEnabledWriteAccount(input.accountLogin)
    const scopedInput = { ...input, accountLogin: account.login }
    return await this.once(`merge:${account.login.trim().toLowerCase()}:${input.pullRequestId}`, () =>
      withApiUsage({ source: 'merge' }, () => this.confirmAndMergePullRequest(scopedInput))
    )
  }

  private async confirmAndMergePullRequest(input: MergePullRequestInput): Promise<{
    activity: IssueActivityPayload | null
    affectedIssueIds: string[]
  }> {
    this.requireEnabledWriteAccount(input.accountLogin)
    if (!isPullRequestHeadOid(input.expectedHeadOid)) {
      throw new Error('Review and confirm a GitHub commit before merging')
    }
    const retryAt = this.getEarliestRetryAt([input.accountLogin])
    if (retryAt) throw new Error(`GitHub API rate limit exceeded`)
    const matchingPrs = this.db.listPullRequests().filter((candidate) => candidate.id === input.pullRequestId)
    const pr = matchingPrs.find(
      (candidate) => candidate.accountLogin.trim().toLowerCase() === input.accountLogin.trim().toLowerCase()
    ) ?? matchingPrs[0]
    const repoName = pr?.repoNameWithOwner
    let mergeRes
    try {
      mergeRes = await this.withToken(input.accountLogin, (token) =>
        mergePullRequest(token, input.pullRequestId, input.mergeMethod, input.expectedHeadOid)
      )
      if (!mergeRes?.merged || mergeRes.state !== 'MERGED' || !mergeRes.mergedAt ||
          mergeRes.id !== input.pullRequestId || mergeRes.headRefOid !== input.expectedHeadOid) {
        throw new Error('GitHub has not confirmed this merge. Check the refreshed pull request.')
      }
    } catch (error) {
      const rateLimited = this.isRateLimitError(error)
      this.noteRateLimit(input.accountLogin, error)
      const paused = rateLimited || Boolean(this.getEarliestRetryAt([input.accountLogin]))
      if (repoName && !paused) {
        await this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true }).catch(() => {})
      }
      this.emitSnapshot()
      throw error
    }

    this.db.updatePullRequestState(input.pullRequestId, {
      state: 'MERGED',
      isDraft: false,
      mergedAt: mergeRes.mergedAt
    }, {
      accountLogin: input.accountLogin,
      ...(repoName ? { repoNameWithOwner: repoName } : {}),
      ...(pr ? { number: pr.number } : {})
    })
    const affectedIssueIds = await this.withToken(input.accountLogin, (token) =>
      fetchIssuesClosedByMerge(token, mergeRes)
    ).catch(() => [])

    if (repoName && !this.getEarliestRetryAt([input.accountLogin])) {
      await this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true }).catch(() => {})
    }
    this.emitSnapshot()
    return { activity: null, affectedIssueIds }
  }

  async markPullRequestReady(input: MarkPullRequestReadyInput): Promise<IssueActivityPayload | null> {
    const account = this.requireEnabledWriteAccount(input.accountLogin)
    const scopedInput = { ...input, accountLogin: account.login }
    return await this.once(`ready:${account.login.trim().toLowerCase()}:${input.pullRequestId}`, () =>
      withApiUsage({ source: 'merge' }, async () => {
        this.requireEnabledWriteAccount(scopedInput.accountLogin)
        const retryAt = this.getEarliestRetryAt([scopedInput.accountLogin])
        if (retryAt) throw new Error('GitHub API rate limit exceeded')
        try {
          await this.withToken(scopedInput.accountLogin, (token) => markPullRequestReady(token, scopedInput.pullRequestId))
        } catch (err) {
          this.noteRateLimit(scopedInput.accountLogin, err)
          throw err
        }
        this.db.updatePullRequestState(scopedInput.pullRequestId, { isDraft: false }, {
          accountLogin: scopedInput.accountLogin
        })
        this.emitSnapshot()
        return null
      })
    )
  }

  addComment(accountLogin: string, issueId: string, body: string): RailComment {
    const tempId = `pending-${Date.now()}`
    void this.withToken(accountLogin, (token) => addIssueComment(token, issueId, body))
      .then(() => this.loadIssueComments(accountLogin, issueId, 'manual'))
      .catch((err) => this.recordSyncError(accountLogin, err))
    const now = new Date().toISOString()
    return {
      id: tempId,
      issueId,
      authorLogin: accountLogin,
      authorAvatarUrl: '',
      body,
      url: '',
      createdAt: now,
      updatedAt: now
    }
  }
}

export async function mergePullRequestAndCleanup(
  engine: RailSyncEngine,
  db: RailDatabase,
  input: MergePullRequestInput,
  homeDir?: string
): Promise<{ activity: IssueActivityPayload | null; cleanedNumbers: number[] }> {
  const { activity, affectedIssueIds } = await engine.mergePullRequest(input)
  const cleanedNumbers = new Set<number>()
  const confirmedMergedHeadOids = new Set([input.expectedHeadOid.toLowerCase()])
  for (const targetIssueId of affectedIssueIds) {
    try {
      const result = cleanupCompletedWorktrees(db, {
        targetIssueId,
        homeDir,
        confirmedMergedHeadOids
      })
      for (const number of result.removedNumbers) cleanedNumbers.add(number)
    } catch {
      // Cleanup errors cannot change the result of a confirmed merge.
    }
  }
  return { activity, cleanedNumbers: [...cleanedNumbers] }
}
