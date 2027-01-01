import { WorkstreamStore } from '@rail/core/storage'
import { projectAutoSync } from '@rail/core/github/github-sync'
import { boardConfig, publishBoardTasks, publishCreatedIssue } from './workstream-board'
import { readWorkspaceState, hasLocalBinding, projectRoot } from './local-projects'
import { extractAgentSessions, extractCommentAgentSessions } from '../shared/agent-sessions'
import { isUncertainWriteError } from '../shared/error-messages'
import { isCompletedStatus, isPullRequestHeadOid, normalizeStatusKey } from '../shared/helpers'
import {
  budgetTier,
  CATALOG_MANUAL_COOLDOWN_MS,
  CATALOG_REUSE_MS,
  clickSettleMs,
  computeRateLimitBackoffUntil,
  CONTENT_BATCH_SIZE,
  FOCUS_SYNC_COOLDOWN_MS,
  FULL_DETAIL_MAX_ISSUES,
  isFullBoardReadDue,
  isRateLimitMessage,
  issueActivityReuseMs,
  POLL_INTERVAL_MS,
  PROJECT_SELECT_COOLDOWN_MS,
  RATE_LIMIT_EPISODE_GAP_MS,
  RATE_LIMIT_RESUME_TICK_MS,
  refreshCooldownMs,
  REPO_PR_REFRESH_INTERVAL_MS,
  selectOutdatedBoards,
  selectReposToRefreshPullRequests,
  MANUAL_REFRESH_COOLDOWN_MS,
  WORKFLOW_CHECK_REUSE_MS,
  type IssueReadTrigger,
  type RefreshScope,
  type RefreshTrigger
} from '../shared/sync-policy'
import type {
  AccountApiQuota,
  AccountApiUsage,
  AccountRateLimit,
  AccountSyncState,
  ActiveSyncContext,
  ApiUsageSource,
  BudgetTier,
  CreateIssueInput,
  CreateProjectInput,
  GitHubAccount,
  IssueActivityPayload,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  OutboxRecord,
  ProjectWorkflowSyncStatus,
  RailComment,
  RailIssue,
  RailLinkedPR,
  RailProject,
  RailSnapshot,
  RailTimelineEvent,
  ProjectResult,
  RepoSummary,
  RepositoryProjects,
  SetupWorkflowSyncInput,
  SyncRefreshResult,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput
} from '../shared/types'
import {
  currentApiUsageSource,
  fetchGraphQLQuota,
  withApiUsage,
  type GraphQLUsage
} from './api-usage'
import { readBoard, readIssueContents, type BoardDetail, type BoardSource } from './board-read'
import { isTemporaryId, RailDatabase } from './db'
import {
  CONFIRM_AFTER_MS,
  confirmWrite,
  isRepeatable,
  isTransientWriteError,
  isWaitingForCreation,
  MAX_WRITE_ATTEMPTS,
  sendWrite
} from './outbox'
import { discoverGhAccounts, getGhTokenForUser } from './gh-auth'
import {
  configureNewProject,
  createPrivateRepository,
  copyProjectFromTemplate,
  fetchRepositoryProjects,
  linkRepository,
  createProject,
  fetchIssueDetails,
  fetchRepoPullRequests,
  fetchViewer,
  fetchBoundProjects,
  fetchViewerRepos,
  GitHubGraphQLError,
  markPullRequestReady,
  mergePullRequest,
  fetchIssuesClosedByMerge,
  type SyncedProjectData
} from './github-graphql'
import { ReadGate } from './read-gate'
import {
  checkRepoWorkflowSync,
  computeWorkflowSyncStatus,
  REST_RATE_LIMIT_ERROR,
  setupRepoWorkflowSync,
  type WorkflowSyncRequestDeps
} from './workflow-sync'
import { cleanupCompletedWorktrees, syncWorktreeLocksForIssues } from './worktree-dispatch'

export type SyncListener = (snapshot: RailSnapshot) => void

interface IssueActivity {
  events: RailTimelineEvent[]
  linkedPrs: RailLinkedPR[]
  /** The issue's own `updatedAt` when this was read; a later one means there is news. */
  issueUpdatedAt: string | undefined
}

/** Rail itself held a request back; GitHub was not asked, so this says nothing new about its limits. */
class PausedAccountError extends Error {
  constructor() {
    super('GitHub API rate limit exceeded')
  }
}

/** GitHub counts GraphQL points in fixed one-hour windows. */
const QUOTA_WINDOW_MS = 60 * 60_000

export class RailSyncEngine {
  private db: RailDatabase
  private getResolvedTheme: () => 'light' | 'dark'
  private tokenCache = new Map<string, string>()
  private activeSyncCount = 0
  private inFlightByScope = new Map<string, Promise<SyncRefreshResult>>()
  private lastSuccessAtByScope = new Map<string, number>()
  private lastFailureAtByScope = new Map<string, number>()
  private activeContext: ActiveSyncContext = { activeNav: 'inbox', projectId: null }
  /** Pull request lists by `login:owner/name`, shared by boards, the PR page and merges. */
  private repoPullRequests = new ReadGate<void>()
  private issueActivity = new ReadGate<IssueActivity>()
  private workflowChecks = new ReadGate<ProjectWorkflowSyncStatus>()
  private restPausedUntil = new Map<string, number>()
  /** Actions that must not run twice when pressed twice, by what they act on. */
  private actionsUnderWay = new Map<string, Promise<unknown>>()
  private lastViewSwitchAt = 0
  private viewSwitchTimer: NodeJS.Timeout | null = null
  private lastIssueOpenAt = 0
  private lastIssueOpened: string | null = null
  private rateLimitBackoffUntil = new Map<string, number>()
  private rateLimitEpisodes = new Map<string, { until: number; streak: number; resumed: boolean }>()
  private rateLimitResumeTimer: NodeJS.Timeout | null = null
  private quotaReads = new ReadGate<void>()
  private apiQuotaByLogin = new Map<string, AccountApiQuota>()
  private boardReads = new Map<string, Promise<SyncRefreshResult>>()
  private accountProbes = new Map<string, Promise<boolean>>()
  /** Each account's list of boards. */
  private repositoryLists = new ReadGate<RepoSummary[]>()
  private bindingReads = new ReadGate<SyncedProjectData[]>()
  private repositoryProjects = new ReadGate<RepositoryProjects>()
  private catalogs = new ReadGate<SyncedProjectData[]>()
  private syncingAccounts = new Set<string>()
  private launch: Promise<void> | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private windowVisible = true
  private sendingWriteId: number | null = null
  private outboxFlushPromise: Promise<void> | null = null
  private outboxFlushQueued = false
  private listeners = new Set<SyncListener>()

  constructor(db: RailDatabase, getResolvedTheme: () => 'light' | 'dark' = () => 'dark') {
    this.db = db
    this.getResolvedTheme = getResolvedTheme
    this.restoreRateLimits()
  }

  private get isSyncing(): boolean {
    return this.activeSyncCount > 0
  }

  private async runTracked<T>(fn: () => Promise<T>, opts?: { quiet?: boolean }): Promise<T> {
    if (opts?.quiet) {
      // Background checks do not spin the Sync button; they only publish what they found.
      try {
        return await fn()
      } finally {
        this.emitSnapshot()
      }
    }
    this.activeSyncCount += 1
    this.emitSnapshot()
    try {
      return await fn()
    } finally {
      this.activeSyncCount = Math.max(0, this.activeSyncCount - 1)
      this.emitSnapshot()
    }
  }

  /** A second press while the first is still running gets the first one's result. */
  private once<T>(key: string, action: () => Promise<T>): Promise<T> {
    const underWay = this.actionsUnderWay.get(key) as Promise<T> | undefined
    if (underWay) return underWay
    const run = action().finally(() => this.actionsUnderWay.delete(key))
    this.actionsUnderWay.set(key, run)
    return run
  }

  /** Asking GitHub during a pause would only prolong it. */
  private assertNotPaused(login: string): void {
    if (this.isAccountBackedOff(login)) throw new PausedAccountError()
  }

  private isAccountBackedOff(login: string, nowMs = Date.now()): boolean {
    const until = this.rateLimitBackoffUntil.get(login)
    if (!until) return false
    if (nowMs >= until) {
      this.rateLimitBackoffUntil.delete(login)
      this.db.setAccountPausedUntil(login, null)
      return false
    }
    return true
  }

  private getEarliestRetryAt(logins: string[], nowMs = Date.now()): number | null {
    if (logins.length === 0) return null
    const waits: number[] = []
    for (const login of logins) {
      if (!this.isAccountBackedOff(login, nowMs)) {
        return null
      }
      const until = this.rateLimitBackoffUntil.get(login)
      if (until) waits.push(until)
    }
    return waits.length > 0 ? Math.min(...waits) : null
  }

  private recordSyncError(login: string, err: unknown): void {
    this.noteRateLimit(login, err)
    this.db.setAccountSyncState(login, null, err instanceof Error ? err.message : String(err))
  }

  /** Starts (or extends) the account's pause when `err` is a rate limit; other errors are ignored. */
  private noteRateLimit(login: string, err: unknown): void {
    if (err instanceof PausedAccountError) return
    const msg = err instanceof Error ? err.message : String(err)
    const isRateLimit =
      (err instanceof GitHubGraphQLError && err.isRateLimit) || isRateLimitMessage(msg)
    if (!isRateLimit) return

    const nowMs = Date.now()
    const last = this.rateLimitEpisodes.get(login)
    let streak = 0
    if (last && nowMs < last.until) streak = last.streak
    else if (last && nowMs - last.until < RATE_LIMIT_EPISODE_GAP_MS) streak = last.streak + 1

    // Within one pause the wait only ever grows: a late error without headers must not shorten it.
    const until = Math.max(
      last?.until ?? 0,
      computeRateLimitBackoffUntil({
        resetEpochSec: err instanceof GitHubGraphQLError ? err.rateLimitResetAt : null,
        retryAfterHeader: err instanceof GitHubGraphQLError ? err.retryAfterHeader : null,
        nowMs,
        streak
      })
    )
    this.rateLimitBackoffUntil.set(login, until)
    this.rateLimitEpisodes.set(login, { until, streak, resumed: false })
    this.db.setAccountPausedUntil(login, until)
    this.scheduleRateLimitResume()
  }

  private restoreRateLimits(): void {
    const nowMs = Date.now()
    for (const { login, until } of this.db.listPausedAccounts()) {
      // GitHub never asks for more than an hour; anything longer means the clock was changed.
      if (until <= nowMs || until > nowMs + 2 * QUOTA_WINDOW_MS) {
        this.db.setAccountPausedUntil(login, null)
        continue
      }
      this.rateLimitBackoffUntil.set(login, until)
      this.rateLimitEpisodes.set(login, { until, streak: 0, resumed: false })
    }
    this.scheduleRateLimitResume()
  }

  private listActiveRateLimits(): AccountRateLimit[] {
    const nowMs = Date.now()
    return this.db
      .listAccounts()
      .filter((a) => a.enabled && this.isAccountBackedOff(a.login, nowMs))
      .map((a) => ({ login: a.login, retryAt: this.rateLimitBackoffUntil.get(a.login)! }))
      .sort((a, b) => a.retryAt - b.retryAt)
  }

  private scheduleRateLimitResume(): void {
    if (this.rateLimitResumeTimer) clearTimeout(this.rateLimitResumeTimer)
    this.rateLimitResumeTimer = null
    const waiting = [...this.rateLimitEpisodes.values()].filter((e) => !e.resumed)
    if (waiting.length === 0) return
    const waitMs = Math.min(...waiting.map((e) => e.until)) - Date.now()
    this.rateLimitResumeTimer = setTimeout(
      () => void this.resumeAfterRateLimit(),
      Math.min(Math.max(waitMs, 0), RATE_LIMIT_RESUME_TICK_MS)
    )
    this.rateLimitResumeTimer.unref?.()
  }

  /** One catch-up when a pause ends: push queued edits, then refresh the view on screen once. */
  private async resumeAfterRateLimit(): Promise<void> {
    this.rateLimitResumeTimer = null
    const nowMs = Date.now()
    let recovered = false
    for (const episode of this.rateLimitEpisodes.values()) {
      if (episode.resumed || nowMs < episode.until) continue
      episode.resumed = true
      recovered = true
    }
    this.scheduleRateLimitResume()
    if (!recovered) return
    try {
      await withApiUsage({ source: 'resume' }, async () => {
        await this.flushOutboxAndEmit()
        await this.refreshCurrentView('focus')
      })
    } catch {
      // Errors are already recorded per account; the next focus or manual refresh retries.
    }
  }

  onSnapshot(listener: SyncListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emitSnapshot(): void {
    const snap = this.getSnapshot()
    for (const listener of this.listeners) {
      listener(snap)
    }
  }

  notifyAppearanceChanged(): void {
    this.emitSnapshot()
  }

  getSnapshot(): RailSnapshot {
    const snapshot = this.db.getSnapshot(this.isSyncing, this.getResolvedTheme())
    snapshot.syncStatus.rateLimits = this.listActiveRateLimits()
    snapshot.syncStatus.budgetTier = this.tierOnScreen(snapshot)
    snapshot.syncStatus.accountSync = snapshot.accounts
      .filter((a) => a.enabled)
      .map((a) => this.accountSyncState(a.login))
    return snapshot
  }

  private accountSyncState(login: string): AccountSyncState {
    const tier = this.tierOf(login)
    const lastSuccess = this.lastSuccessAtByScope.get(`account:${login}`)
    const readyAt =
      lastSuccess === undefined
        ? 0
        : lastSuccess + (refreshCooldownMs('manual', 'catalog', tier) ?? 0)
    return {
      login,
      syncing: this.syncingAccounts.has(login),
      readyAt: readyAt > Date.now() ? readyAt : null,
      budgetTier: tier
    }
  }

  /** While the window can be seen, looks for changes made elsewhere. Unchanged boards cost 1 point. */
  startBackgroundSync(): void {
    if (this.pollTimer) return
    this.pollTimer = setInterval(() => void this.poll(), POLL_INTERVAL_MS)
    this.pollTimer.unref?.()
  }

  stopBackgroundSync(): void {
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    if (this.rateLimitResumeTimer) clearTimeout(this.rateLimitResumeTimer)
    this.rateLimitResumeTimer = null
    if (this.viewSwitchTimer) clearTimeout(this.viewSwitchTimer)
    this.viewSwitchTimer = null
  }

  setWindowVisible(visible: boolean): void {
    const appeared = visible && !this.windowVisible
    this.windowVisible = visible
    if (appeared) void this.refreshCurrentView('focus')
  }

  private async poll(): Promise<void> {
    try {
      // Saving edits depends neither on the window nor on how much budget is left for refreshing.
      if (this.db.hasSendableWrites()) await this.flushOutboxAndEmit()
      if (this.windowVisible) await this.refreshCurrentView('poll')
    } catch {
      // Errors are already recorded per account; the next round tries again.
    }
  }

  setActiveContext(
    context: ActiveSyncContext,
    opts?: { triggerImmediateSync?: boolean }
  ): void {
    const prev = this.activeContext
    this.activeContext = context

    if (!opts?.triggerImmediateSync) return

    const changed = prev.activeNav !== context.activeNav || prev.projectId !== context.projectId
    if (!changed) return

    const nowMs = Date.now()
    const settleMs = clickSettleMs(this.lastViewSwitchAt, nowMs)
    this.lastViewSwitchAt = nowMs
    if (this.viewSwitchTimer) clearTimeout(this.viewSwitchTimer)
    this.viewSwitchTimer = null
    if (settleMs === 0) {
      void this.refreshCurrentView('nav_switch')
      return
    }
    this.viewSwitchTimer = setTimeout(() => {
      this.viewSwitchTimer = null
      void this.refreshCurrentView('nav_switch')
    }, settleMs)
  }

  private async resolveToken(login: string, forceRefresh = false): Promise<string | null> {
    if (!forceRefresh && this.tokenCache.has(login)) {
      return this.tokenCache.get(login) ?? null
    }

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

  /** Hourly quota per account and what Rail itself spent of it. Asking GitHub for this is free. */
  async getApiUsage(): Promise<AccountApiUsage[]> {
    const accounts = this.db.listAccounts().filter((a) => a.enabled)
    return await Promise.all(
      accounts.map(async ({ login }) => {
        // Switching settings tabs or enabling another account can remount the panel.
        if (!this.isAccountBackedOff(login) && !this.isRestPaused(login) &&
          !this.quotaReads.isFresh(login, 30_000) && !this.quotaReads.failedWithin(login, 30_000)) {
          await this.quotaReads.read(login, async () => {
            const fresh = await this.withToken(login, fetchGraphQLQuota)
            if (fresh) this.apiQuotaByLogin.set(login, fresh)
          }).catch(() => { /* Keep the previous quota until its reset time. */ })
        }
        const known = this.apiQuotaByLogin.get(login) ?? null
        const nowMs = Date.now()
        const quota = known && known.resetAt > nowMs ? known : null
        const bySource = this.db.summarizeApiUsage(
          login,
          (quota?.resetAt ?? nowMs) - QUOTA_WINDOW_MS
        )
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
    return withApiUsage({ login, record: this.recordApiUsage }, () =>
      this.callWithToken(login, fn)
    )
  }

  private async callWithToken<T>(
    login: string,
    fn: (token: string) => Promise<T>
  ): Promise<T> {
    const token = await this.resolveToken(login, false)
    if (!token) {
      throw new Error(`No GitHub token found for account "${login}"`)
    }
    try {
      return await fn(token)
    } catch (err) {
      if (err instanceof GitHubGraphQLError && err.status === 401) {
        const refreshed = await this.resolveToken(login, true)
        if (refreshed && refreshed !== token) {
          return await fn(refreshed)
        }
      }
      throw err
    }
  }

  /** Signs in and loads the first view. Refreshes asked for meanwhile wait and reuse its result. */
  start(): Promise<void> {
    this.launch ??= (async () => {
      try {
        await this.initAccounts()
        await this.syncStartup()
      } finally {
        this.launch = null
      }
    })()
    return this.launch
  }

  async initAccounts(): Promise<void> {
    return await withApiUsage({ source: 'startup' }, () =>
      this.discoverAccounts()
    )
  }

  private async discoverAccounts(): Promise<void> {
    await this.scanConfiguredAccounts()
    if (this.activeContext.activeNav !== 'project' || !this.activeContext.projectId) return
    const active = this.db.listProjects().find(p => p.id === this.activeContext.projectId)
    const acc = this.db.listAccounts().find(a => a.enabled && a.login === active?.accountLogin)
    if (!acc || this.boardRefreshBlock(acc.login)) return
    try {
      const viewer = await this.withToken(acc.login, (token) => fetchViewer(token))
      this.db.upsertAccount({
        login: viewer.login, nodeId: viewer.id, avatarUrl: viewer.avatarUrl, source: acc.source
      })
      this.db.setAccountSyncState(acc.login, null, null)
    } catch (err) {
      this.recordSyncError(acc.login, err)
    }
    this.emitSnapshot()
  }

  async scanConfiguredAccounts(): Promise<void> {
    const ghAccounts = await discoverGhAccounts(true)
    for (const acc of ghAccounts) {
      if (!this.db.getPatToken(acc.login)) this.db.upsertAccount({ login: acc.login, source: 'gh' })
    }
    // Reauthorizing in the browser can rotate the token while the account login
    // stays the same, so every configured-account scan refreshes cached tokens.
    this.tokenCache.clear()
    this.emitSnapshot()
  }

  async addPatAccount(patToken: string): Promise<void> {
    const viewer = await fetchViewer(patToken.trim())
    this.tokenCache.set(viewer.login, patToken.trim())
    this.db.upsertAccount({
      login: viewer.login,
      nodeId: viewer.id,
      avatarUrl: viewer.avatarUrl,
      source: 'pat',
      patToken: patToken.trim(),
      enabled: true
    })
    this.emitSnapshot()
    await this.syncAccountCatalog(viewer.login)
  }

  private runScopedRefresh(
    scopeKey: string,
    cooldownMs: number,
    fn: () => Promise<SyncRefreshResult>,
    opts?: { bypassCooldown?: boolean; quiet?: boolean; automatic?: boolean }
  ): Promise<SyncRefreshResult> {
    const existing = this.inFlightByScope.get(scopeKey)
    if (existing && !opts?.bypassCooldown) return existing

    const nowMs = Date.now()
    if (!opts?.bypassCooldown && cooldownMs > 0) {
      // By hand, a failed refresh can be repeated at once; on its own, Rail waits its turn.
      const last = Math.max(
        this.lastSuccessAtByScope.get(scopeKey) ?? 0,
        opts?.automatic ? (this.lastFailureAtByScope.get(scopeKey) ?? 0) : 0
      )
      if (last > 0 && nowMs - last < cooldownMs) {
        const remainingMs = cooldownMs - (nowMs - last)
        return Promise.resolve({
          status: 'cooldown',
          cooldownRemainingSec: Math.max(1, Math.ceil(remainingMs / 1000))
        })
      }
    }

    const job = this.runTracked(fn, { quiet: opts?.quiet })
      .then((res) => {
        if (res.status === 'refreshed') {
          this.lastSuccessAtByScope.set(scopeKey, Date.now())
        } else if (res.status === 'error') {
          this.lastFailureAtByScope.set(scopeKey, Date.now())
        }
        return res
      })
      .finally(() => {
        if (this.inFlightByScope.get(scopeKey) === job) this.inFlightByScope.delete(scopeKey)
      })

    this.inFlightByScope.set(scopeKey, job)
    return job
  }

  /** The catch-up after a rate limit reuses the focus rules but is reported on its own. */
  private usageSourceFor(trigger: RefreshTrigger): ApiUsageSource {
    return currentApiUsageSource() === 'resume' ? 'resume' : trigger
  }

  async refreshCurrentView(trigger: RefreshTrigger = 'manual'): Promise<SyncRefreshResult> {
    return await withApiUsage({ source: this.usageSourceFor(trigger) }, () =>
      this.refreshActiveView(trigger)
    )
  }

  private async refreshActiveView(trigger: RefreshTrigger): Promise<SyncRefreshResult> {
    if (this.launch && trigger !== 'manual') await this.launch.catch(() => {})
    const { activeNav, projectId } = this.activeContext
    // Global pages render from disk. Only the separate syncPullRequests action
    // may query repositories from the PR page.
    if (activeNav !== 'project' || !projectId) return { status: 'refreshed' }
    const result = await this.refreshProject(projectId, trigger)
    if ((trigger === 'poll' || trigger === 'focus') && result.status !== 'error') {
      await this.refreshBoundMetadata(trigger, projectId)
    }
    return result
  }

  private boardRefreshBlock(login: string): SyncRefreshResult | undefined {
    const account = this.db.boardAccount(login)
    if (!account?.enabled) return { status: 'error' }
    const retryAt = account.retryAt ?? this.getEarliestRetryAt([login])
    if (retryAt) return { status: 'rate_limited', retryAt }
  }

  // A foreground refresh may update metadata for this account's local bindings only.
  private async refreshBoundMetadata(trigger: RefreshTrigger, projectId: string): Promise<void> {
    const project = this.db.listProjects().find(p => p.id === projectId)
    if (!project || !hasLocalBinding(project, this.db.listRepoLocalPaths())) return
    const login = project.accountLogin
    if (this.boardRefreshBlock(login)) return
    const minAgeMs = refreshCooldownMs(trigger, 'catalog', this.tierOf(login))
    if (minAgeMs === null || this.catalogs.isFresh(login, minAgeMs) ||
        this.catalogs.failedWithin(login, minAgeMs)) return
    try {
      await this.readCatalog(login)
    } catch (err) {
      this.noteRateLimit(login, err)
    }
    this.emitSnapshot()
  }

  private async readCatalog(
    login: string,
    opts?: { fresh?: boolean }
  ): Promise<SyncedProjectData[]> {
    return await this.catalogs.read(
      login,
      async () => {
        const paths = this.db.listRepoLocalPaths()
        const ids = this.db.listProjects().filter(p => p.accountLogin === login &&
          hasLocalBinding(p, paths)).map(p => p.id)
        const boards: SyncedProjectData[] = []
        for (let i = 0; i < ids.length; i += 50) {
          this.assertNotPaused(login)
          boards.push(...await this.withToken(login, token => fetchBoundProjects(token, ids.slice(i, i + 50))))
        }
        if (boards.length) this.db.replaceAccountProjects(login, boards, 'upsert')
        return boards
      },
      opts
    )
  }

  private async recentCatalog(login: string): Promise<SyncedProjectData[]> {
    const known = this.catalogs.last(login)
    return known && this.catalogs.isFresh(login, CATALOG_REUSE_MS)
      ? known
      : await this.readCatalog(login)
  }

  /** Its data is gone from this Mac, so adding the account again has to read everything. */
  forgetAccount(login: string): void {
    this.tokenCache.delete(login)
    this.catalogs.forget(login)
    this.repositoryLists.forget(login)
    for (const key of this.repositoryProjects.keysRead()) {
      if (key.startsWith(login + ':')) this.repositoryProjects.forget(key)
    }
  }

  private isDueOnScreen(projectId: string): boolean {
    if (this.activeContext.activeNav !== 'project') return false
    const lastRead = this.lastSuccessAtByScope.get(`project:${projectId}`)
    return lastRead === undefined || Date.now() - lastRead >= MANUAL_REFRESH_COOLDOWN_MS
  }

  private outdatedBoards(boards: SyncedProjectData[]): SyncedProjectData[] {
    return selectOutdatedBoards(
      boards,
      (board) => this.db.getProjectSyncState(board.id).itemsVersion,
      this.activeContext.projectId
    )
  }

  /** Explicit account refresh only visits boards with a local binding. */
  async syncAccount(login: string): Promise<SyncRefreshResult> {
    return await withApiUsage({ source: 'account' }, () => this.refreshAccount(login))
  }

  private async refreshAccount(login: string): Promise<SyncRefreshResult> {
    const blocked = this.boardRefreshBlock(login)
    if (blocked) return blocked

    return await this.runScopedRefresh(
      `account:${login}`,
      refreshCooldownMs('manual', 'catalog', this.tierOf(login)) ?? 0,
      async () => {
        this.syncingAccounts.add(login)
        this.emitSnapshot()
        try {
          return await this.readAccountBoards(login)
        } finally {
          this.syncingAccounts.delete(login)
        }
      },
      // The button shows its own progress; the header speaks for the view on screen.
      { quiet: true }
    )
  }

  private async readAccountBoards(login: string): Promise<SyncRefreshResult> {
    try {
      // Account initialization reads the same catalog, so wait and build on it.
      await this.accountProbes.get(login)
      await this.flushOutbox()
      const pausedUntil = this.getEarliestRetryAt([login])
      if (pausedUntil) return { status: 'rate_limited', retryAt: pausedUntil }

      const boards = await this.recentCatalog(login)
      // Global Inbox starts offline. Populate the repository picker on first account sync.
      if (!this.db.listRepos().some(repo => repo.accountLogin === login)) {
        const repos = await this.withToken(login, token => fetchViewerRepos(token, login))
        this.db.replaceAccountRepos(login, repos)
      }
      this.emitSnapshot()

      const outdated = this.outdatedBoards(boards)
      const queue = [...outdated]
      const onScreen = boards.find((b) => b.id === this.activeContext.projectId && !b.closed)
      if (onScreen && !outdated.includes(onScreen) && this.isDueOnScreen(onScreen.id)) {
        // An edited title or comment does not touch the board, so the one on screen is always read.
        queue.unshift(onScreen)
      }

      let boardsSkipped = 0
      let anyFailed = false
      for (const board of queue) {
        // Checked before every board: reading the first ones may use up what was left.
        if (this.tierOf(login) === 'critical') {
          if (outdated.includes(board)) boardsSkipped += 1
          continue
        }
        const res = await this.syncProjectInternal(board.id, { skipFlush: true })
        if (res.status === 'rate_limited') return res
        if (res.status !== 'refreshed') anyFailed = true
        this.emitSnapshot()
      }
      if (anyFailed) return { status: 'error' }
      // Only a sync that left nothing out makes the cards on screen as recent as now.
      const syncedAt = boardsSkipped === 0 ? new Date(Date.now()).toISOString() : null
      this.db.setAccountSyncState(login, syncedAt, null)
      return boardsSkipped > 0 ? { status: 'refreshed', boardsSkipped } : { status: 'refreshed' }
    } catch (err) {
      this.recordSyncError(login, err)
      const retryAt = this.getEarliestRetryAt([login])
      return retryAt ? { status: 'rate_limited', retryAt } : { status: 'error' }
    }
  }

  async syncAccountCatalog(login: string): Promise<void> {
    return await withApiUsage({ source: 'account' }, () =>
      this.runAccountCatalogSync(login)
    )
  }

  private async runAccountCatalogSync(login: string): Promise<void> {
    await this.runTracked(async () => {
      await this.flushOutbox()
      const acc = this.db.listAccounts().find((a) => a.login === login && a.enabled)
      if (!acc) return
      // Switched off and on again: everything read a moment ago is still here.
      if (this.catalogs.isFresh(login, CATALOG_MANUAL_COOLDOWN_MS)) return
      await this.probeAccountMetadata(acc.login, acc.nodeId)
    })
  }

  async syncStartup(): Promise<void> {
    return await withApiUsage({ source: 'startup' }, () =>
      this.runStartupSync()
    )
  }

  private async runStartupSync(): Promise<void> {
    await this.runTracked(async () => {
      await this.flushOutbox()
      if (this.activeContext.activeNav !== 'project' || !this.activeContext.projectId) return
      const target = this.db.listProjects().find(p => p.id === this.activeContext.projectId)
      const account = this.db.listAccounts().find(a => a.enabled && a.login === target?.accountLogin)
      if (!target || !hasLocalBinding(target, this.db.listRepoLocalPaths())) return
      if (account && !target.syncedAt) await this.probeAccountMetadata(account.login, account.nodeId)

      const targetId = this.activeContext.projectId
      if (
        this.activeContext.activeNav === 'project' && targetId &&
        !this.lastSuccessAtByScope.has(`project:${targetId}`) &&
        this.boardCooldownMs(targetId, 'nav_switch') !== null
      ) {
        await this.syncProjectInternal(targetId, { skipFlush: true })
      }
    })
  }

  /** The budget behind the view on screen; across accounts, the lowest one. */
  private tierOnScreen(snapshot: RailSnapshot): BudgetTier {
    const project =
      this.activeContext.activeNav === 'project'
        ? snapshot.projects.find((p) => p.id === this.activeContext.projectId)
        : undefined
    const logins = project
      ? [project.accountLogin]
      : snapshot.accounts.filter((a) => a.enabled).map((a) => a.login)
    const tiers = logins.map((login) => this.tierOf(login))
    return tiers.includes('critical') ? 'critical' : tiers.includes('saving') ? 'saving' : 'normal'
  }

  private tierOf(login: string): BudgetTier {
    return budgetTier(this.apiQuotaByLogin.get(login), Date.now())
  }

  /** Accounts whose budget still allows `trigger`; one low account must not hold back the others. */
  private accountsAllowed(trigger: RefreshTrigger, scope: RefreshScope): GitHubAccount[] {
    return this.db
      .listAccounts()
      .filter((a) => a.enabled && refreshCooldownMs(trigger, scope, this.tierOf(a.login)) !== null)
  }

  private async refreshPullRequestsView(): Promise<SyncRefreshResult> {
    return this.runScopedRefresh('pull_requests', MANUAL_REFRESH_COOLDOWN_MS, () =>
      this.refreshPullRequestsViewInternal()
    )
  }

  private async refreshPullRequestsViewInternal(): Promise<SyncRefreshResult> {
    await this.flushOutbox()
    const accounts = this.accountsAllowed('manual', 'pull_requests')
    const retryAt = this.getEarliestRetryAt(accounts.map((a) => a.login))
    if (retryAt) {
      return { status: 'rate_limited', retryAt }
    }

    const allProjects = this.db.listProjects()
    const allIssues = this.db.listIssues()
    const allPullRequests = this.db.listPullRequests()
    const cachedRepos = this.db.listRepos()

    let anySuccess = false
    let anyError = false

    await Promise.all(
      accounts.map(async (acc) => {
        if (this.isAccountBackedOff(acc.login)) return
        try {
          const cachedRepoUpdatedAtByKey = new Map<string, string>()
          for (const repo of cachedRepos) {
            if (repo.accountLogin === acc.login) {
              cachedRepoUpdatedAtByKey.set(repo.nameWithOwner.toLowerCase(), repo.updatedAt ?? '')
            }
          }

          const knownProjectRepoKeys = new Set<string>()
          for (const proj of allProjects) {
            if (proj.accountLogin === acc.login && !proj.closed && proj.defaultRepoNameWithOwner) {
              knownProjectRepoKeys.add(proj.defaultRepoNameWithOwner.toLowerCase())
            }
          }
          for (const issue of allIssues) {
            if (issue.accountLogin === acc.login && issue.repoNameWithOwner) {
              knownProjectRepoKeys.add(issue.repoNameWithOwner.toLowerCase())
            }
          }

          const openPrRepoKeys = new Set<string>()
          const syncedPrRepoKeys = new Set<string>()
          for (const pr of allPullRequests) {
            if (pr.accountLogin !== acc.login || !pr.repoNameWithOwner) continue
            const key = pr.repoNameWithOwner.toLowerCase()
            syncedPrRepoKeys.add(key)
            if (pr.state === 'OPEN') openPrRepoKeys.add(key)
          }
          const prefix = `${acc.login.toLowerCase()}:`
          for (const cacheKey of this.repoPullRequests.keysRead()) {
            if (cacheKey.startsWith(prefix)) {
              syncedPrRepoKeys.add(cacheKey.slice(prefix.length))
            }
          }

          await this.withToken(acc.login, async (token) => {
            const incomingRepos = await fetchViewerRepos(token, acc.login)
            const targetRepos = selectReposToRefreshPullRequests({
              incomingRepos,
              cachedRepoUpdatedAtByKey,
              knownProjectRepoKeys,
              openPrRepoKeys,
              syncedPrRepoKeys
            })

            const updatedAtByKey = new Map(
              incomingRepos.map((r) => [r.nameWithOwner.toLowerCase(), r.updatedAt ?? ''])
            )
            const reuseMs =
              MANUAL_REFRESH_COOLDOWN_MS
            const failed = new Map<string, unknown>()
            for (const repoName of targetRepos) {
              const key = repoName.toLowerCase()
              const changed = cachedRepoUpdatedAtByKey.get(key) !== updatedAtByKey.get(key)
              try {
                await this.readRepoPullRequests(acc.login, repoName, {
                  reuseMs: changed ? 0 : reuseMs
                })
              } catch (err) {
                this.noteRateLimit(acc.login, err)
                failed.set(key, err)
                // One repository that cannot be read must not hold back the others.
                const affectsAll = !(err instanceof GitHubGraphQLError)
                if (affectsAll || this.isAccountBackedOff(acc.login)) throw err
              }
            }
            // What was not read keeps its old date, so the next refresh still sees that it changed.
            this.db.replaceAccountRepos(
              acc.login,
              incomingRepos.map((repo) => {
                const key = repo.nameWithOwner.toLowerCase()
                return failed.has(key)
                  ? { ...repo, updatedAt: cachedRepoUpdatedAtByKey.get(key) ?? '' }
                  : repo
              })
            )
            if (failed.size > 0 && failed.size === targetRepos.length) throw [...failed.values()][0]
          })
          this.db.setAccountSyncState(acc.login, new Date().toISOString(), null)
          anySuccess = true
        } catch (err) {
          this.recordSyncError(acc.login, err)
          anyError = true
        }
      })
    )

    if (anySuccess) return { status: 'refreshed' }
    const nextRetry = this.getEarliestRetryAt(accounts.map((a) => a.login))
    if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
    return { status: anyError ? 'error' : 'refreshed' }
  }

  private async probeAccountMetadata(
    login: string,
    existingNodeId: string
  ): Promise<boolean> {
    const running = this.accountProbes.get(login)
    if (running) return await running
    const probe = this.readAccountMetadata(login, existingNodeId).finally(() =>
      this.accountProbes.delete(login)
    )
    this.accountProbes.set(login, probe)
    return await probe
  }

  private async readAccountMetadata(
    login: string,
    existingNodeId: string
  ): Promise<boolean> {
    if (this.boardRefreshBlock(login)) return false

    try {
      let anyFailed = false
      await this.withToken(login, async (token) => {
        if (!existingNodeId) {
          const viewer = await fetchViewer(token)
          this.db.upsertAccount({
            login: viewer.login,
            nodeId: viewer.id,
            avatarUrl: viewer.avatarUrl,
            source: this.db.getPatToken(login) ? 'pat' : 'gh'
          })
        }

        const projects = await this.recentCatalog(login)
        const repos = await fetchViewerRepos(token, login)
        this.db.replaceAccountRepos(login, repos)

        const { activeNav, projectId } = this.activeContext
        if (activeNav === 'project' && projectId && projects.some(p => p.id === projectId) &&
            !this.isAccountBackedOff(login)) {
          const res = await this.syncProjectInternal(projectId, { skipFlush: true })
          if (res.status !== 'refreshed') anyFailed = true
        }

        if (!anyFailed && !this.isAccountBackedOff(login)) {
          this.db.setAccountSyncState(login, new Date().toISOString(), null)
        }
      })
      return !anyFailed
    } catch (err) {
      this.recordSyncError(login, err)
      return false
    }
  }

  async syncProject(
    projectId: string,
    opts?: { skipFlush?: boolean; force?: boolean; bypassCooldown?: boolean }
  ): Promise<SyncRefreshResult> {
    const trigger = opts?.force ? 'manual' : 'nav_switch'
    return await withApiUsage({ source: trigger }, () =>
      this.refreshProject(projectId, trigger, {
        skipFlush: opts?.skipFlush,
        bypassCooldown: opts?.bypassCooldown
      })
    )
  }

  private async refreshProject(
    projectId: string,
    trigger: RefreshTrigger,
    opts?: { skipFlush?: boolean; forcePrs?: boolean; bypassCooldown?: boolean }
  ): Promise<SyncRefreshResult> {
    const cooldownMs = this.boardCooldownMs(projectId, trigger)
    if (cooldownMs === null) return { status: 'cooldown' }
    return await this.runScopedRefresh(
      `project:${projectId}`,
      cooldownMs,
      async () =>
        await this.syncProjectInternal(projectId, {
          skipFlush: opts?.skipFlush,
          forcePrs: opts?.forcePrs ?? trigger === 'manual',
          afterCurrent: opts?.bypassCooldown
        }),
      {
        bypassCooldown: opts?.bypassCooldown,
        quiet: trigger === 'poll',
        automatic: trigger !== 'manual'
      }
    )
  }

  private boardCooldownMs(projectId: string, trigger: RefreshTrigger): number | null {
    const project = this.db.listProjects().find((p) => p.id === projectId)
    const neverLoaded = project !== undefined && project.syncedAt === null && project.itemCount === 0
    return refreshCooldownMs(
      trigger,
      'project',
      // Opening a board for the first time has nothing to fall back on, so it always loads.
      project && !neverLoaded ? this.tierOf(project.accountLogin) : 'normal'
    )
  }

  /** Every way to refresh a board ends here, and a board is never read twice at the same time. */
  private async syncProjectInternal(
    projectId: string,
    opts?: { skipFlush?: boolean; forcePrs?: boolean; afterCurrent?: boolean }
  ): Promise<SyncRefreshResult> {
    const running = this.boardReads.get(projectId)
    if (running) {
      if (!opts?.afterCurrent) return await running
      // The read under way may predate the change the caller wants to see.
      await running
      const next = this.boardReads.get(projectId)
      if (next) return await next
    }
    const read = this.readProject(projectId, opts).finally(() => {
      if (this.boardReads.get(projectId) === read) this.boardReads.delete(projectId)
    })
    this.boardReads.set(projectId, read)
    return await read
  }

  private async readProject(
    projectId: string,
    opts?: { skipFlush?: boolean; forcePrs?: boolean }
  ): Promise<SyncRefreshResult> {
    const project = this.db.listProjects().find((p) => p.id === projectId)
    if (!project || !hasLocalBinding(project, this.db.listRepoLocalPaths())) return { status: 'refreshed' }

    const blocked = this.boardRefreshBlock(project.accountLogin)
    if (blocked) return blocked

    try {
      if (!opts?.skipFlush) {
        await this.flushOutbox()
      }
      await this.withToken(project.accountLogin, async (token) => {
        const status = await this.syncBoardCards(token, project)
        publishBoardTasks(this.db, project, status)
        const issues = this.db.listIssues().filter((i) => i.projectId === project.id)
        try {
          syncWorktreeLocksForIssues(this.db, issues)
        } catch {
          // non-fatal: local git worktree lock sync must not fail project sync
        }

        const repoNames = new Set<string>()
        if (project.defaultRepoNameWithOwner) {
          repoNames.add(project.defaultRepoNameWithOwner)
        }
        for (const issue of issues) {
          if (issue.repoNameWithOwner) {
            repoNames.add(issue.repoNameWithOwner)
          }
        }
        const reposToRefresh = Array.from(repoNames).slice(0, 4)
        for (const repoName of reposToRefresh) {
          try {
            await this.readRepoPullRequests(project.accountLogin, repoName, {
              reuseMs: opts?.forcePrs ? MANUAL_REFRESH_COOLDOWN_MS : REPO_PR_REFRESH_INTERVAL_MS
            })
          } catch (err) {
            // non-fatal: PR listing failure must not abort project sync
            this.noteRateLimit(project.accountLogin, err)
            if (this.isAccountBackedOff(project.accountLogin)) break
          }
        }
      })
      this.lastSuccessAtByScope.set(`project:${project.id}`, Date.now())
      this.db.setAccountSyncState(project.accountLogin, new Date().toISOString(), null)
      return { status: 'refreshed' }
    } catch (err) {
      this.recordSyncError(project.accountLogin, err)
      const nextRetry = this.getEarliestRetryAt([project.accountLogin])
      if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
      return { status: 'error' }
    }
  }

  /** The only way to read a repository's PR list, so whoever reads it spares the others. */
  private async readRepoPullRequests(
    login: string,
    repoName: string,
    opts: { reuseMs: number } | { fresh: true }
  ): Promise<void> {
    const key = `${login}:${repoName}`.toLowerCase()
    const fresh = 'fresh' in opts
    if (!fresh && this.repoPullRequests.isFresh(key, opts.reuseMs)) return
    this.assertNotPaused(login)
    await this.repoPullRequests.read(
      key,
      async () => {
        const prs = await this.withToken(login, (token) =>
          fetchRepoPullRequests(token, login, repoName)
        )
        this.db.replaceRepoPullRequests(login, repoName, prs)
      },
      { fresh }
    )
  }

  /**
   * Brings a board's cards up to date: a one-point index first, then only the issues whose content
   * changed. A full read runs once a day to catch what GitHub does not count as an update.
   */
  private async syncBoardCards(token: string, project: RailProject) {
    const fields = this.db.listProjectFields()
    const board: BoardSource = {
      id: project.id,
      accountLogin: project.accountLogin,
      statusFieldId: project.statusFieldId,
      priorityFieldId: project.priorityFieldId,
      statusFieldName: fields.find((f) => f.id === project.statusFieldId)?.name,
      priorityFieldName: fields.find((f) => f.id === project.priorityFieldId)?.name
    }
    const since = this.db.getLocalRevision()
    const startedAt = new Date(Date.now()).toISOString()
    const { fullSyncedAt } = this.db.getProjectSyncState(project.id)

    if (isFullBoardReadDue(fullSyncedAt, Date.now())) {
      // Linked PRs cost more than the rest of the board together, so only the very first read
      // includes them; after that the agents already recognised are kept.
      const isFirstLoad = fullSyncedAt === null && project.itemCount === 0
      const read = await readBoard(token, board, isFirstLoad ? 'full' : 'lean')
      this.db.replaceProjectIssues(project.id, read.issues, {
        since,
        keepKnownAgents: !isFirstLoad
      })
      this.db.markProjectItemsSynced(project.id, {
        itemsVersion: read.updatedAt ?? project.updatedAt,
        syncedAt: startedAt,
        full: true
      })
      return read.statusField
    }

    const index = await readBoard(token, board, 'index')
    const changed = this.db.applyProjectIndex(project.id, index.issues, {
      since,
      complete: index.complete
    })
    if (changed.length > 0) {
      this.emitSnapshot()
      const detail: BoardDetail = changed.length <= FULL_DETAIL_MAX_ISSUES ? 'full' : 'lean'
      for (let i = 0; i < changed.length; i += CONTENT_BATCH_SIZE) {
        const batch = changed.slice(i, i + CONTENT_BATCH_SIZE)
        this.db.applyIssueContents(project.id, await readIssueContents(token, batch, detail), {
          since
        })
      }
    }
    this.db.markProjectItemsSynced(project.id, {
      itemsVersion: index.updatedAt ?? project.updatedAt,
      syncedAt: startedAt,
      full: false
    })
    return index.statusField
  }

  /** What Rail already has on an issue. Never asks GitHub. */
  getIssueActivity(
    issueId: string,
    result: SyncRefreshResult = { status: 'cooldown' }
  ): IssueActivityPayload {
    const known = this.issueActivity.last(issueId)
    return {
      comments: this.db.listIssueComments(issueId).map((c) => {
        const agentSessions = extractCommentAgentSessions(c)
        return agentSessions.length > 0 ? { ...c, agentSessions } : c
      }),
      events: known?.events ?? [],
      linkedPrs: known?.linkedPrs ?? [],
      readAt: this.issueActivity.readAt(issueId) || null,
      result
    }
  }

  async loadIssueComments(
    accountLogin: string,
    issueId: string,
    trigger: IssueReadTrigger = 'open'
  ): Promise<IssueActivityPayload> {
    if (trigger === 'open') {
      const nowMs = Date.now()
      const settleMs = clickSettleMs(this.lastIssueOpenAt, nowMs)
      this.lastIssueOpenAt = nowMs
      this.lastIssueOpened = issueId
      if (settleMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, settleMs))
        if (this.lastIssueOpened !== issueId) return this.getIssueActivity(issueId)
      }
    }
    return await withApiUsage({ source: 'issue' }, () =>
      this.readIssueActivity(accountLogin, issueId, trigger)
    )
  }

  private async readIssueActivity(
    accountLogin: string,
    issueId: string,
    trigger: IssueReadTrigger | 'changed'
  ): Promise<IssueActivityPayload> {
    if (isTemporaryId(issueId)) return this.getIssueActivity(issueId)

    const issueUpdatedAt = this.db.listIssues().find((i) => i.issueId === issueId)?.updatedAt
    const readAt = this.issueActivity.readAt(issueId)
    if (trigger !== 'changed' && readAt > 0) {
      const known = this.issueActivity.last(issueId)
      const reuseMs = issueActivityReuseMs(trigger, this.tierOf(accountLogin), {
        changed: known?.issueUpdatedAt !== issueUpdatedAt,
        hasOpenPullRequest: known?.linkedPrs.some((pr) => pr.state === 'OPEN') ?? false
      })
      if (reuseMs === null || this.issueActivity.isFresh(issueId, reuseMs)) {
        const waitMs = readAt + MANUAL_REFRESH_COOLDOWN_MS - Date.now()
        return this.getIssueActivity(issueId, {
          status: 'cooldown',
          cooldownRemainingSec: Math.max(1, Math.ceil(waitMs / 1000))
        })
      }
    }

    const retryAt = this.getEarliestRetryAt([accountLogin])
    if (retryAt) return this.getIssueActivity(issueId, { status: 'rate_limited', retryAt })
    if (
      trigger === 'open' &&
      this.issueActivity.failedWithin(issueId, PROJECT_SELECT_COOLDOWN_MS)
    ) {
      return this.getIssueActivity(issueId, { status: 'error' })
    }

    try {
      await this.issueActivity.read(
        issueId,
        async () => {
          const details = await this.withToken(accountLogin, (token) =>
            fetchIssueDetails(token, issueId)
          )
          this.db.replaceIssueComments(
            issueId,
            details.comments,
            details.detectedSessions,
            details.commentsTotal
          )
          return { events: details.events, linkedPrs: details.linkedPrs, issueUpdatedAt }
        },
        { fresh: trigger === 'changed' }
      )
      this.emitSnapshot()
      return this.getIssueActivity(issueId, { status: 'refreshed' })
    } catch (err) {
      this.noteRateLimit(accountLogin, err)
      const pausedUntil = this.getEarliestRetryAt([accountLogin])
      if (!pausedUntil) return this.getIssueActivity(issueId, { status: 'error' })
      this.emitSnapshot()
      return this.getIssueActivity(issueId, { status: 'rate_limited', retryAt: pausedUntil })
    }
  }

  async syncPullRequests(
    projectId?: string | null
  ): Promise<SyncRefreshResult> {
    return await withApiUsage({ source: 'manual' }, () =>
      projectId
        ? this.syncProjectPullRequests(projectId)
        : this.refreshPullRequestsView()
    )
  }

  private async syncProjectPullRequests(projectId: string): Promise<SyncRefreshResult> {
    return await this.runScopedRefresh(
      `prs:${projectId}`,
      MANUAL_REFRESH_COOLDOWN_MS,
      async () => {
        const targetRepos = new Map<string, { accountLogin: string; repoName: string }>()
        const projects = this.db.listProjects().filter((p) => !p.closed)
        const scopedProjects = projects.filter((p) => p.id === projectId)
        const targetAccountLogins = Array.from(new Set(scopedProjects.map((p) => p.accountLogin)))

        const retryAt = this.getEarliestRetryAt(targetAccountLogins)
        if (retryAt) return { status: 'rate_limited', retryAt }

        for (const proj of scopedProjects) {
          if (proj.defaultRepoNameWithOwner) {
            targetRepos.set(`${proj.accountLogin}:${proj.defaultRepoNameWithOwner.toLowerCase()}`, {
              accountLogin: proj.accountLogin,
              repoName: proj.defaultRepoNameWithOwner
            })
          }
        }
        for (const issue of this.db.listIssues()) {
          if (issue.projectId !== projectId) continue
          if (!issue.repoNameWithOwner) continue
          const key = `${issue.accountLogin}:${issue.repoNameWithOwner.toLowerCase()}`
          if (!targetRepos.has(key)) {
            targetRepos.set(key, { accountLogin: issue.accountLogin, repoName: issue.repoNameWithOwner })
          }
        }

        let anySuccess = false
        let anyError = false
        for (const entry of targetRepos.values()) {
          if (this.isAccountBackedOff(entry.accountLogin)) continue
          try {
            await this.readRepoPullRequests(entry.accountLogin, entry.repoName, {
              reuseMs: MANUAL_REFRESH_COOLDOWN_MS
            })
            anySuccess = true
          } catch (err) {
            this.recordSyncError(entry.accountLogin, err)
            anyError = true
          }
        }
        if (anySuccess) return { status: 'refreshed' }
        const nextRetry = this.getEarliestRetryAt(targetAccountLogins)
        if (nextRetry) return { status: 'rate_limited', retryAt: nextRetry }
        return { status: anyError ? 'error' : 'refreshed' }
      }
    )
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
    this.assertNotPaused(input.accountLogin)
    // A PR opened from an issue may be too old for the cached list; it is usually in the same repo.
    const repoName =
      this.db.listPullRequests().find((p) => p.id === input.pullRequestId)?.repoNameWithOwner ??
      this.db.listIssues().find((i) => i.issueId === input.issueId)?.repoNameWithOwner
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
      if (input.issueId) this.issueActivity.forget(input.issueId)
      if (repoName) {
        await this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true }).catch(
          (err) => this.noteRateLimit(input.accountLogin, err)
        )
      }
      this.emitSnapshot()
      throw error
    }

    this.db.updatePullRequestState(input.pullRequestId, {
      state: 'MERGED',
      isDraft: false,
      mergedAt: mergeRes.mergedAt
    })

    const targetIssueIds = new Set(await this.withToken(input.accountLogin, (token) =>
      fetchIssuesClosedByMerge(token, mergeRes)
    ).catch(() => []))

    const allProjects = this.db.listProjects()
    const allFields = this.db.listProjectFields()
    const allIssues = this.db.listIssues()

    for (const targetIssueId of targetIssueIds) {
      const matchingIssues = allIssues.filter(
        (i) =>
          i.issueId === targetIssueId &&
          (!input.projectId || i.projectId === input.projectId)
      )
      for (const issue of matchingIssues) {
        const project = allProjects.find((p) => p.id === issue.projectId)
        if (!project || isCompletedStatus(issue.statusName)) continue
        const statusField = allFields.find(
          (f) => f.projectId === project.id && f.name.trim().toLowerCase() === 'status'
        )
        const doneOpt = statusField?.options.find((opt) => normalizeStatusKey(opt.name) === 'done')
        if (doneOpt) {
          this.updateIssueStatus({
            projectId: project.id,
            projectItemId: issue.projectItemId,
            issueId: issue.issueId,
            statusOptionId: doneOpt.id,
            statusName: doneOpt.name
          }, { issueAlreadyClosed: true })
        }
      }
    }

    const activity = input.issueId
      ? await this.readIssueActivity(input.accountLogin, input.issueId, 'changed')
      : null

    if (repoName) {
      void this.readRepoPullRequests(input.accountLogin, repoName, { fresh: true })
        .then(() => this.emitSnapshot())
        .catch((err) => this.noteRateLimit(input.accountLogin, err))
    }
    if (input.projectId) {
      // The board joins the PR list read above and leaves its other repositories alone.
      void this.refreshProject(input.projectId, 'manual', {
        forcePrs: false,
        bypassCooldown: true
      })
    }

    return { activity, affectedIssueIds: Array.from(targetIssueIds) }
  }

  async checkProjectWorkflowSync(
    projectId: string,
    opts?: { force?: boolean }
  ): Promise<ProjectWorkflowSyncStatus> {
    const project = this.db.listProjects().find((p) => p.id === projectId)
    if (!project) {
      throw new Error('Project not found')
    }
    if (!project.defaultRepoNameWithOwner) {
      return {
        repoNameWithOwner: '',
        hasWorkflow: false,
        workflowUpToDate: false,
        hasSecret: false,
        configuredProjectNumber: null,
        configuredProjectOwner: null,
        projectNumberMatches: false,
        ready: false
      }
    }
    const login = project.accountLogin
    const owner = project.url.match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\//)?.[1] ?? login
    const repo = project.defaultRepoNameWithOwner
    const key = `${projectId}:${repo}`
    const known = this.workflowChecks.last(key)
    // A failed check can be repeated by hand at once; opening the panel again waits a little.
    const reuseMs = known?.error
      ? opts?.force
        ? 0
        : FOCUS_SYNC_COOLDOWN_MS
      : opts?.force
        ? MANUAL_REFRESH_COOLDOWN_MS
        : WORKFLOW_CHECK_REUSE_MS
    if (known && this.workflowChecks.isFresh(key, reuseMs)) return known
    if (this.isRestPaused(login)) {
      return known && !known.error
        ? known
        : computeWorkflowSyncStatus({
            repoNameWithOwner: repo,
            hasWorkflow: false,
            workflowUpToDate: false,
            hasSecret: false,
            configuredProjectNumber: null,
            configuredProjectOwner: null,
            expectedProjectNumber: project.number,
            expectedOwner: owner,
            error: REST_RATE_LIMIT_ERROR
          })
    }
    return await this.workflowChecks.read(key, () =>
      this.withToken(login, (token) =>
        checkRepoWorkflowSync(token, repo, project.number, owner, this.restDeps(login))
      )
    )
  }

  /** REST has a quota of its own, so its pauses are kept apart from the GraphQL ones. */
  private isRestPaused(login: string): boolean {
    return Date.now() < (this.restPausedUntil.get(login) ?? 0)
  }

  private restDeps(login: string): WorkflowSyncRequestDeps {
    return { onRateLimit: (retryAt) => this.restPausedUntil.set(login, retryAt) }
  }

  async setupProjectWorkflowSync(input: SetupWorkflowSyncInput): Promise<ProjectWorkflowSyncStatus> {
    const project = this.db.listProjects().find((p) => p.id === input.projectId)
    if (!project) {
      throw new Error('Project not found')
    }
    if (!project.defaultRepoNameWithOwner) {
      throw new Error('Bind a default repository before enabling auto-sync')
    }
    const login = project.accountLogin
    const owner = project.url.match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\//)?.[1] ?? login
    const repo = project.defaultRepoNameWithOwner
    if (this.isRestPaused(login)) throw new Error(REST_RATE_LIMIT_ERROR)
    return await this.once(`workflow:${project.id}`, () =>
      this.withToken(login, (token) =>
        setupRepoWorkflowSync(
          {
            token,
            repoNameWithOwner: repo,
            projectNumber: project.number,
            projectOwner: owner,
            customSecretToken: input.customSecretToken
          },
          this.restDeps(login)
        )
      ).finally(() => this.workflowChecks.forget(`${project.id}:${repo}`))
    )
  }

  async markPullRequestReady(
    input: MarkPullRequestReadyInput
  ): Promise<IssueActivityPayload | null> {
    return await this.once(`ready:${input.pullRequestId}`, () =>
      withApiUsage({ source: 'merge' }, () => this.confirmPullRequestReady(input))
    )
  }

  private async confirmPullRequestReady(
    input: MarkPullRequestReadyInput
  ): Promise<IssueActivityPayload | null> {
    this.assertNotPaused(input.accountLogin)
    try {
      await this.withToken(input.accountLogin, (token) =>
        markPullRequestReady(token, input.pullRequestId)
      )
    } catch (err) {
      this.noteRateLimit(input.accountLogin, err)
      throw err
    }
    this.db.updatePullRequestState(input.pullRequestId, { isDraft: false })
    this.emitSnapshot()
    if (input.issueId) {
      return await this.readIssueActivity(input.accountLogin, input.issueId, 'changed')
    }
    return null
  }

  // ---- Optimistic Mutations + Outbox ----

  updateIssueStatus(input: UpdateIssueStatusInput, opts?: { issueAlreadyClosed?: boolean }): void {
    const issue = this.db.listIssues().find((i) => i.projectItemId === input.projectItemId)
    if (!issue) return

    const norm = normalizeStatusKey(input.statusName)
    let nextState: 'OPEN' | 'CLOSED' = 'OPEN'
    let nextStateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null = null

    if (norm === 'done') {
      nextState = 'CLOSED'
      nextStateReason = 'COMPLETED'
    } else if (norm === 'canceled') {
      nextState = 'CLOSED'
      nextStateReason = 'NOT_PLANNED'
    } else if (issue.state === 'CLOSED') {
      nextState = 'OPEN'
      nextStateReason = 'REOPENED'
    }

    this.db.optimisticUpdateIssueStatus(
      input.projectItemId,
      input.statusOptionId,
      input.statusName,
      nextState,
      nextStateReason
    )

    const project = this.db.listProjects().find((p) => p.id === input.projectId)
    this.queueWrite(issue.accountLogin, 'update_status', {
      projectId: input.projectId,
      projectItemId: input.projectItemId,
      issueId: input.issueId,
      statusFieldId: project?.statusFieldId ?? null,
      statusOptionId: input.statusOptionId,
      prevState: opts?.issueAlreadyClosed ? 'CLOSED' : issue.state,
      nextState,
      nextStateReason
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
  }

  updateIssuePriority(input: UpdateIssuePriorityInput): void {
    const issue = this.db.listIssues().find((i) => i.projectItemId === input.projectItemId)
    if (!issue) return

    this.db.optimisticUpdateIssuePriority(
      input.projectItemId,
      input.priorityOptionId,
      input.priorityName
    )

    const project = this.db.listProjects().find((p) => p.id === input.projectId)
    this.queueWrite(issue.accountLogin, 'update_priority', {
      projectId: input.projectId,
      projectItemId: input.projectItemId,
      priorityFieldId: project?.priorityFieldId ?? null,
      priorityOptionId: input.priorityOptionId
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
  }

  updateIssueAssignees(input: UpdateIssueAssigneesInput): void {
    const issue = this.db
      .listIssues()
      .find((i) => i.issueId === input.issueId || i.projectItemId === input.projectItemId)
    if (!issue) return

    this.db.optimisticUpdateIssueAssignees(input.issueId, JSON.stringify(input.assignees))
    this.queueWrite(issue.accountLogin, 'update_assignees', {
      issueId: input.issueId,
      logins: input.assignees.map((a) => a.login)
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
  }

  updateIssueContent(input: UpdateIssueContentInput): void {
    const issue = this.db.listIssues().find((i) => i.issueId === input.issueId)
    if (!issue) return

    this.db.optimisticUpdateIssueContent(input.issueId, input.title, input.body)
    this.queueWrite(issue.accountLogin, 'update_issue_content', {
      issueId: input.issueId,
      title: input.title,
      body: input.body
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
  }

  createIssue(input: CreateIssueInput): RailIssue {
    const now = new Date().toISOString()
    const tempSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const tempProjectItemId = `temp-item-${tempSuffix}`
    const tempIssueId = `temp-issue-${tempSuffix}`

    const statusName = input.statusName || 'Todo'
    const closed = isCompletedStatus(statusName)
    const stateReason =
      normalizeStatusKey(statusName) === 'canceled'
        ? 'NOT_PLANNED'
        : closed
          ? 'COMPLETED'
          : null

    const tempIssue: RailIssue = {
      projectItemId: tempProjectItemId,
      issueId: tempIssueId,
      projectId: input.projectId,
      accountLogin: input.accountLogin,
      repoId: input.repoId,
      repoNameWithOwner: input.repoNameWithOwner,
      number: 0,
      title: input.title.trim(),
      body: input.body ?? '',
      url: '',
      state: closed ? 'CLOSED' : 'OPEN',
      stateReason,
      statusOptionId: input.statusOptionId ?? null,
      statusName,
      priorityOptionId: input.priorityOptionId ?? null,
      priorityName: input.priorityName ?? null,
      parentIssueId: input.parentIssueId ?? null,
      subIssuesTotal: 0,
      subIssuesCompleted: 0,
      commentsCount: 0,
      labelsJson: '[]',
      assigneesJson: '[]',
      agentSessionsJson: JSON.stringify(extractAgentSessions(input.body ?? '')),
      updatedAt: now,
      pendingSync: true
    }

    this.db.optimisticInsertIssue(tempIssue)

    const project = this.db.listProjects().find((p) => p.id === input.projectId)
    this.queueWrite(input.accountLogin, 'create_issue', {
      tempProjectItemId,
      tempIssueId,
      projectId: input.projectId,
      accountLogin: input.accountLogin,
      repoId: input.repoId,
      repoNameWithOwner: input.repoNameWithOwner,
      title: tempIssue.title,
      body: tempIssue.body,
      parentIssueId: tempIssue.parentIssueId,
      statusFieldId: project?.statusFieldId ?? null,
      statusOptionId: tempIssue.statusOptionId,
      statusName: tempIssue.statusName,
      priorityFieldId: project?.priorityFieldId ?? null,
      priorityOptionId: tempIssue.priorityOptionId,
      priorityName: tempIssue.priorityName
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
    return tempIssue
  }

  addComment(accountLogin: string, issueId: string, body: string): RailComment {
    const now = new Date().toISOString()
    const tempId = `temp-comment-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const comment: RailComment = {
      id: tempId,
      issueId,
      authorLogin: accountLogin,
      authorAvatarUrl: '',
      body,
      url: '',
      createdAt: now,
      updatedAt: now
    }

    this.db.optimisticInsertComment(comment)
    this.queueWrite(accountLogin, 'add_comment', {
      tempId,
      issueId,
      body
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
    return comment
  }

  async projectRepositories(login: string): Promise<RepoSummary[]> {
    if (!this.db.listAccounts().some(a => a.login === login && a.enabled)) throw new Error('Account unavailable')
    this.assertNotPaused(login)
    const known = this.repositoryLists.last(login)
    if (known && this.repositoryLists.isFresh(login, MANUAL_REFRESH_COOLDOWN_MS)) return known
    return this.repositoryLists.read(login, () => withApiUsage({ source: 'account' }, () =>
      this.withToken(login, token => fetchViewerRepos(token, login))
    )).catch(error => {
      this.noteRateLimit(login, error)
      throw error
    })
  }

  private async newRepository(root: string, login: string, name: string, description?: string): Promise<RepositoryProjects> {
    if (!/^[\w.-]{1,100}$/.test(name) || /^\.{1,2}$/.test(name)) throw new Error('Invalid repository name')
    const account = this.db.listAccounts().find(a => a.login === login && a.enabled)
    if (!account) throw new Error('Account unavailable')
    const viewer = await this.withToken(login, token => fetchViewer(token))
    if (viewer.login.toLowerCase() !== login.toLowerCase()) throw new Error('Account mismatch')
    this.db.upsertAccount({ login, source: account.source, avatarUrl: viewer.avatarUrl, nodeId: viewer.id })
    this.assertNotPaused(login)
    const repo = await this.once(`repo:${login}:${name}`, () => withApiUsage({ source: 'write' }, () =>
      this.withToken(login, token => {
        readWorkspaceState(root)
        return createPrivateRepository(token, login, name, description)
      })
    ))
    this.repositoryLists.forget(login)
    // createRepository without ownerId creates a personal repository for the verified viewer.
    if (repo.nameWithOwner.toLowerCase() !== `${login}/${name}`.toLowerCase()) throw new Error('Repository owner mismatch')
    return { repo, boards: [], projectOwnerId: viewer.id }
  }

  async projectOptions(login: string, repo: string): Promise<RepositoryProjects> {
    const key = `${login}:${repo.toLowerCase()}`
    const account = this.db.listAccounts().find(a => a.login === login && a.enabled)
    if (!account) throw new Error('Account unavailable')
    this.assertNotPaused(login)
    const recent = this.repositoryProjects.last(key)
    if (recent && this.repositoryProjects.isFresh(key, MANUAL_REFRESH_COOLDOWN_MS)) return recent
    return this.repositoryProjects.read(key, () => withApiUsage({ source: 'account' }, () =>
      this.withToken(login, async token => {
        const viewer = await fetchViewer(token)
        if (viewer.login.toLowerCase() !== login.toLowerCase()) throw new Error('Account mismatch')
        this.db.upsertAccount({ login, source: account.source, avatarUrl: viewer.avatarUrl, nodeId: viewer.id })
        this.emitSnapshot()
        this.assertNotPaused(login)
        return fetchRepositoryProjects(token, login, repo)
      })
    )).catch(error => {
      this.noteRateLimit(login, error)
      throw error
    })
  }

  async createProjectReverse(input: CreateProjectInput): Promise<ProjectResult> {
    const { accountLogin: login, repo, workspaceRoot, boardId } = input
    this.assertNotPaused(login)
    return this.once(`create:${login}:${repo}:${workspaceRoot}:${boardId || input.title}`, async () => {
      const root = projectRoot(workspaceRoot)
      readWorkspaceState(root)
      const store = new WorkstreamStore({ workspaceRoot: root, followProjectHost: true, createIfMissing: false })
      if (!input.title.trim() || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Invalid project')
      if (input.newRepoName && (boardId || repo.toLowerCase() !== `${login}/${input.newRepoName}`.toLowerCase())) {
        throw new Error('Invalid repository')
      }
      if (store.isInitialized()) store.assertTaskSourceSwitchable()
      const options = input.newRepoName
        ? await this.newRepository(root, login, input.newRepoName, input.description)
        : await this.projectOptions(login, repo)
      const account = this.db.listAccounts().find(a => a.enabled && a.login === login)
      const selected = options.boards.find(b => b.id === boardId)
      const cached = selected && this.db.listProjects().find(p => p.id === selected.id)
      if (cached && cached.accountLogin !== login) throw new Error('Board belongs to another account')
      if (!account || (boardId && !selected) || !input.title.trim() ||
          options.repo.nameWithOwner.toLowerCase() !== repo.toLowerCase()) throw new Error('Invalid project')
      this.assertNotPaused(login)
      const title = input.title.trim()
      // Keep the creation separate from subsequent reads, so a 401 retry cannot create twice.
      const template = input.useTemplate && account.templateProjectId
      const createBoard = async () => {
        readWorkspaceState(root)
        const ownerId = options.projectOwnerId
        if (!ownerId) throw new Error('Project creation not permitted')
        return withApiUsage({ source: 'write' }, () => this.withToken(login, token =>
          template
            ? copyProjectFromTemplate(token, ownerId, template, title)
            : createProject(token, ownerId, title)
        ))
      }
      const board = selected ?? await createBoard()
      readWorkspaceState(root)
      const result: ProjectResult = { projectId: board.id, url: board.url }
      if (!selected) {
        this.repositoryProjects.forget(`${login}:${repo.toLowerCase()}`)
        this.assertNotPaused(login)
        try {
          await withApiUsage({ source: 'write' }, () => this.withToken(login, token =>
            linkRepository(token, board.id, options.repo.id)))
        } catch (error) {
          this.noteRateLimit(login, error)
          throw new Error('Repository link not confirmed', { cause: error })
        }
        readWorkspaceState(root)
        const fieldId = template ? undefined : board.field?.id
        if (!template && !fieldId) result.setupFailed = true
        try {
          this.assertNotPaused(login)
          await withApiUsage({ source: 'write' }, () => this.withToken(login, token =>
            configureNewProject(token, board.id, fieldId, input.description)))
        } catch (error) {
          this.noteRateLimit(login, error)
          result.setupFailed = true
        }
      }
      // Read precisely the selected board before publishing it to either store.
      this.assertNotPaused(login)
      const [metadata] = await this.bindingReads.read(`${login}:${board.id}`, () =>
        withApiUsage({ source: 'write' }, () =>
          this.withToken(login, token => fetchBoundProjects(token, [board.id]))), { fresh: true })
      if (!metadata || metadata.closed || metadata.number !== board.number) throw new Error('Board unavailable')
      const config = boardConfig(metadata, metadata.fields, options.repo.nameWithOwner, login)
      if (!config.statusFieldId) throw new Error('Missing GitHub Status field')
      const state = readWorkspaceState(root)
      config.autoSyncOnTaskUpdate = projectAutoSync(state?.githubProject ?? state?.rail, board.id, config.projectOwner, board.number)
      store.bindGitHubProject(config, title)
      this.db.replaceAccountProjects(login, [metadata], 'upsert')
      this.db.upsertRepo(options.repo)
      this.db.setProjectDefaultRepo(board.id, options.repo.id, options.repo.nameWithOwner)
      this.db.setRepoLocalPath(repo, root)
      this.catalogs.forget(login)
      const firstRead = await this.syncProject(board.id, { force: true, bypassCooldown: true, skipFlush: true })
      if (firstRead.status !== 'refreshed') result.setupFailed = true
      if (input.installSyncWorkflow) {
        try {
          this.assertNotPaused(login)
          const status = await this.setupProjectWorkflowSync({ projectId: board.id })
          result.workflowFailed = !status.ready
        } catch {
          result.workflowFailed = true
        }
      }
      this.emitSnapshot()
      return result
    })
  }

  private queueWrite(
    accountLogin: string,
    opType: OutboxRecord['opType'],
    payload: Record<string, unknown>
  ): void {
    this.db.enqueueOutbox(accountLogin, opType, payload, { sendingId: this.sendingWriteId })
  }

  private async flushOutboxAndEmit(): Promise<void> {
    await this.flushOutbox()
    this.emitSnapshot()
  }

  async flushOutbox(): Promise<void> {
    if (this.outboxFlushPromise) {
      this.outboxFlushQueued = true
      await this.outboxFlushPromise
      return
    }
    const run = (async () => {
      do {
        this.outboxFlushQueued = false
        await withApiUsage({ source: 'write' }, () => this.flushPendingOutboxOnce())
      } while (this.outboxFlushQueued)
    })()
    this.outboxFlushPromise = run
    try {
      await run
    } finally {
      this.outboxFlushPromise = null
    }
  }

  private async flushPendingOutboxOnce(): Promise<void> {
    for (const { id } of this.db.listOutbox()) {
      // Read again: newer edits may have replaced this one, or its issue may exist by now.
      const op = this.db.getOutboxRecord(id)
      if (!op || op.state === 'failed') continue
      // Paused accounts keep their edits queued; resumeAfterRateLimit pushes them in order.
      if (this.isAccountBackedOff(op.accountLogin) || isWaitingForCreation(op)) continue
      if (op.state === 'uncertain' && Date.now() - (op.attemptedAt ?? 0) < CONFIRM_AFTER_MS) continue

      this.sendingWriteId = op.id
      try {
        const saved = await this.withToken(op.accountLogin, async (token) => {
          if (op.state === 'uncertain') {
            const outcome = await confirmWrite(this.db, token, op)
            if (outcome === 'saved') return true
            if (outcome === 'ambiguous') return false
          }
          await sendWrite(this.db, token, op)
          return true
        })
        // Sending may have changed the record, for example its ids.
        if (saved) {
          const sent = this.db.getOutboxRecord(op.id) ?? op
          this.db.completeWrite(sent)
          // The issue's activity now shows this edit, so opening it next reads it again.
          const { issueId, projectId, created } = JSON.parse(sent.payloadJson) as {
            issueId?: string; projectId?: string; created?: { issueId: string }
          }
          if (issueId) this.issueActivity.forget(issueId)
          if (sent.opType === 'create_issue' && projectId && created?.issueId) {
            // Local publication failure must never retry a confirmed GitHub creation.
            try {
              publishCreatedIssue(this.db, projectId, created.issueId)
            } catch (err) {
              this.recordSyncError(sent.accountLogin, err)
            }
          }
        }
        else this.db.setOutboxState(op.id, 'uncertain')
        // A new issue brings its first status and priority with it.
        if (saved && op.opType === 'create_issue') this.outboxFlushQueued = true
      } catch (err) {
        this.noteFailedWrite(op, err)
      } finally {
        this.sendingWriteId = null
      }
    }
  }

  private noteFailedWrite(op: OutboxRecord, err: unknown): void {
    const error = err instanceof Error ? err.message : String(err)
    if (this.db.mergeIntoNewerEdit(op)) {
      this.noteRateLimit(op.accountLogin, err)
      return
    }
    // `sending` means that it went out, `uncertain` that the look on GitHub before that failed.
    const current = this.db.getOutboxRecord(op.id) ?? op
    if (isTransientWriteError(err)) {
      // A creation whose fate is unknown is looked up before it is ever sent again.
      const created = (JSON.parse(current.payloadJson) as { created?: unknown }).created
      this.db.setOutboxState(op.id, isRepeatable(op.opType) || created ? 'pending' : 'uncertain', { error })
      return
    }
    this.noteRateLimit(op.accountLogin, err)
    if (current.state === 'uncertain' || this.isAccountBackedOff(op.accountLogin)) {
      this.db.setOutboxState(op.id, current.state === 'uncertain' ? 'uncertain' : 'pending', { error })
      return
    }
    const attempts = op.attempts + 1
    this.db.setOutboxState(op.id, attempts >= MAX_WRITE_ATTEMPTS ? 'failed' : 'pending', { error, attempts })
  }

  /** Sends a stuck write again. For an unconfirmed creation the person has checked GitHub first. */
  async retryWrite(id: number): Promise<void> {
    if (!this.db.getOutboxRecord(id)) return
    this.db.setOutboxState(id, 'pending', { attempts: 0 })
    this.emitSnapshot()
    await this.flushOutboxAndEmit()
  }

  /** Gives up on a stuck write and shows what GitHub has instead. */
  async discardWrite(id: number): Promise<void> {
    const op = this.db.getOutboxRecord(id)
    if (!op || op.state === 'pending') return
    const payload = JSON.parse(op.payloadJson) as { projectId?: string; issueId?: string }
    const projectId =
      payload.projectId ?? this.db.listIssues().find((i) => i.issueId === payload.issueId)?.projectId
    this.db.discardWrite(op)
    this.emitSnapshot()
    if (projectId) await this.syncProject(projectId, { force: true, bypassCooldown: true })
    else await this.refreshCurrentView('manual')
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
