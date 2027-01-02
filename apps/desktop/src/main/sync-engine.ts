import { extractCommentAgentSessions } from '../shared/agent-sessions'
import { isCompletedStatus, isPullRequestHeadOid, normalizeStatusKey } from '../shared/helpers'
import { computeRateLimitBackoffUntil, isRateLimitMessage, MANUAL_REFRESH_COOLDOWN_MS, type IssueReadTrigger } from '../shared/sync-policy'
import {
  assignRepoAccounts,
  filterPullRequestsByRepos,
  matchRepoAccount
} from '../shared/workspace-model'
import type {
  AccountApiQuota,
  AccountApiUsage,
  ApiUsageSource,
  GitHubAccount,
  IssueActivityPayload,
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
import { ReadGate } from './read-gate'
import { cleanupCompletedWorktrees } from './worktree-dispatch'

export type SyncListener = (snapshot: RailSnapshot) => void

export interface WorkspaceReposProvider {
  allGithubRepos(): string[]
  workspaceGithubRepos(workspaceRoot: string): string[]
}

const QUOTA_WINDOW_MS = 60 * 60_000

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
  private repoPullRequests = new ReadGate<void>()
  private issueActivity = new ReadGate<IssueActivityPayload>()
  private quotaReads = new ReadGate<void>()
  private apiQuotaByLogin = new Map<string, AccountApiQuota>()
  private rateLimitBackoffUntil = new Map<string, number>()
  private actionsUnderWay = new Map<string, Promise<unknown>>()
  private syncingAccounts = new Set<string>()

  constructor(
    db: RailDatabase,
    getResolvedTheme: () => 'light' | 'dark' = () => 'dark',
    workspaceRepos?: WorkspaceReposProvider
  ) {
    this.db = db
    this.getResolvedTheme = getResolvedTheme
    this.workspaceRepos = workspaceRepos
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
    const paused = this.db.listPausedAccounts().find((account) => account.login === login)
    return Boolean(paused && paused.until > nowMs)
  }

  private getEarliestRetryAt(logins: string[], nowMs = Date.now()): number | null {
    const candidates = logins
      .map((login) => this.rateLimitBackoffUntil.get(login) ?? 0)
      .filter((at) => at > nowMs)
    return candidates.length > 0 ? Math.min(...candidates) : null
  }

  private noteRateLimit(login: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err)
    if (!isRateLimitMessage(message)) return
    let retryAt = Date.now() + 60_000
    if (err instanceof GitHubGraphQLError) {
      retryAt = computeRateLimitBackoffUntil({
        resetEpochSec: err.rateLimitResetAt ? Math.floor(err.rateLimitResetAt / 1000) : null,
        retryAfterHeader: err.retryAfterHeader,
        nowMs: Date.now()
      })
    }
    const previous = this.rateLimitBackoffUntil.get(login) ?? 0
    if (retryAt > previous) this.rateLimitBackoffUntil.set(login, retryAt)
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
      return this.workspaceRepos.workspaceGithubRepos(scope.workspaceRoot)
    }
    return this.workspaceRepos.allGithubRepos()
  }

  /** Snapshot is the lightweight account/PR projection of the current workspace repositories. */
  getSnapshot(): RailSnapshot {
    const snapshot = this.db.getSnapshot(this.isSyncing, this.getResolvedTheme())
    if (this.workspaceRepos) {
      const repos = this.scopedGithubRepos()
      snapshot.pullRequests = filterPullRequestsByRepos(snapshot.pullRequests, repos)
    }
    snapshot.syncStatus.rateLimits = [...this.rateLimitBackoffUntil.entries()]
      .filter(([, until]) => until > Date.now())
      .map(([login, until]) => ({ login, retryAt: until }))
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
    this.emitSnapshot()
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
    this.apiQuotaByLogin.delete(login)
  }

  startBackgroundSync(): void {
    // GitHub is read on explicit refreshes and focus, never on a background timer.
  }

  stopBackgroundSync(): void {
    // Kept for lifecycle symmetry; there is no interval to clear.
  }

  setWindowVisible(visible: boolean): void {
    void visible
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
            if (fresh) this.apiQuotaByLogin.set(login, fresh)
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
    const token = await this.resolveToken(login, false)
    if (!token) throw new Error(`No GitHub token found for account "${login}"`)
    try {
      return await fn(token)
    } catch (err) {
      if (err instanceof GitHubGraphQLError && err.status === 401) {
        const refreshed = await this.resolveToken(login, true)
        if (refreshed && refreshed !== token) return await fn(refreshed)
      }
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

  async refreshCurrentView(_trigger: 'manual' | 'focus' | 'startup' | 'nav_switch' = 'manual'): Promise<SyncRefreshResult> {
    return await withApiUsage({ source: currentApiUsageSource() }, () =>
      this.runScopedRefresh('pull_requests', MANUAL_REFRESH_COOLDOWN_MS, () => this.syncPullRequestsInternal({}), { bypassCooldown: true })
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
        const repos = await fetchViewerRepos(token, login)
        this.db.replaceAccountRepos(login, repos)
      })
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
    await this.refreshAccount(login)
  }

  async syncPullRequests(scope: PullRequestSyncScope = {}): Promise<SyncRefreshResult> {
    const key = `prs:${scope.workspaceRoot ?? '*'}:${(scope.repos ?? []).join(',')}`
    return await withApiUsage({ source: 'manual' }, () =>
      this.runScopedRefresh(key, MANUAL_REFRESH_COOLDOWN_MS, () => this.syncPullRequestsInternal(scope), { bypassCooldown: true })
    )
  }

  private async syncPullRequestsInternal(scope: PullRequestSyncScope): Promise<SyncRefreshResult> {
    const repos = this.scopedGithubRepos(scope)
    if (repos.length === 0) {
      // Without associated GitHub repositories Rail sends no request at all.
      return { status: 'refreshed' }
    }
    const accounts = this.db.listAccounts().filter((account) => account.enabled)
    if (accounts.length === 0) return { status: 'refreshed' }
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
    // Owner/catalog matches win; an org repo without a synced catalog still uses the credential pool.
    const assignmentByRepo = new Map(matched.map((item) => [item.repoNameWithOwner.toLowerCase(), item.accountLogin]))
    const assignments = repos.map((repoNameWithOwner) => ({
      repoNameWithOwner,
      accountLogin: assignmentByRepo.get(repoNameWithOwner.toLowerCase()) ?? accounts[0].login
    }))
    if (assignments.length === 0) return { status: 'refreshed' }
    const retryAt = this.getEarliestRetryAt([...new Set(assignments.map((item) => item.accountLogin))])
    if (retryAt) return { status: 'rate_limited', retryAt }

    let anySuccess = false
    let anyError = false
    for (const assignment of assignments) {
      const login = assignment.accountLogin
      if (this.isAccountBackedOff(login)) continue
      try {
        await this.readRepoPullRequests(login, assignment.repoNameWithOwner, { reuseMs: MANUAL_REFRESH_COOLDOWN_MS })
        anySuccess = true
      } catch (err) {
        this.recordSyncError(login, err)
        anyError = true
      }
    }
    const nextRetry = this.getEarliestRetryAt([...new Set(assignments.map((item) => item.accountLogin))])
    if (anySuccess) return { status: 'refreshed' }
    if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
    return { status: anyError ? 'error' : 'refreshed' }
  }

  private async readRepoPullRequests(
    login: string,
    repoName: string,
    opts: { reuseMs: number } | { fresh: true }
  ): Promise<void> {
    const key = `${login}:${repoName}`.toLowerCase()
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

  /** Which account credential owns a repository (owner login match, then cached repository list). */
  accountForRepo(repoNameWithOwner: string): GitHubAccount | null {
    const accounts = this.db.listAccounts().filter((account) => account.enabled)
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
    return await this.once(`merge:${input.pullRequestId}`, () =>
      withApiUsage({ source: 'merge' }, () => this.confirmAndMergePullRequest(input))
    )
  }

  private async confirmAndMergePullRequest(input: MergePullRequestInput): Promise<{
    activity: IssueActivityPayload | null
    affectedIssueIds: string[]
  }> {
    if (!isPullRequestHeadOid(input.expectedHeadOid)) {
      throw new Error('Review and confirm a GitHub commit before merging')
    }
    const retryAt = this.getEarliestRetryAt([input.accountLogin])
    if (retryAt) throw new Error(`GitHub API rate limit exceeded`)
    const pr = this.db.listPullRequests().find((candidate) => candidate.id === input.pullRequestId)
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
      this.noteRateLimit(input.accountLogin, error)
      if (repoName) {
        await this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true }).catch(() => {})
      }
      this.emitSnapshot()
      throw error
    }

    this.db.updatePullRequestState(input.pullRequestId, {
      state: 'MERGED',
      isDraft: false,
      mergedAt: mergeRes.mergedAt
    })
    const affectedIssueIds = await this.withToken(input.accountLogin, (token) =>
      fetchIssuesClosedByMerge(token, mergeRes)
    ).catch(() => [])

    if (repoName) {
      await this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true }).catch(() => {})
    }
    this.emitSnapshot()
    return { activity: null, affectedIssueIds }
  }

  async markPullRequestReady(input: MarkPullRequestReadyInput): Promise<IssueActivityPayload | null> {
    return await this.once(`ready:${input.pullRequestId}`, () =>
      withApiUsage({ source: 'merge' }, async () => {
        const retryAt = this.getEarliestRetryAt([input.accountLogin])
        if (retryAt) throw new Error('GitHub API rate limit exceeded')
        try {
          await this.withToken(input.accountLogin, (token) => markPullRequestReady(token, input.pullRequestId))
        } catch (err) {
          this.noteRateLimit(input.accountLogin, err)
          throw err
        }
        this.db.updatePullRequestState(input.pullRequestId, { isDraft: false })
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
