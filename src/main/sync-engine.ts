import { extractAgentSessions } from '../shared/agent-sessions'
import { isCompletedStatus, isPullRequestHeadOid, normalizeStatusKey } from '../shared/helpers'
import {
  HISTORY_BATCH_SIZE,
  historyWindow,
  isRecentProject,
  MANUAL_REFRESH_COOLDOWN_MS,
  OVERVIEW_BATCH_SIZE,
  REFRESH_FRESHNESS_MS
} from '../shared/sync-policy'
import type {
  ActiveSyncContext,
  CreateIssueInput,
  CreateProjectInput,
  IssueActivityPayload,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  ProjectRefreshResult,
  ProjectWorkflowSyncStatus,
  RailProject,
  RefreshPartResult,
  RailComment,
  RailIssue,
  RailSnapshot,
  RepoSummary,
  SetupWorkflowSyncInput,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput
} from '../shared/types'
import { RailDatabase } from './db'
import { discoverGhAccounts, getGhTokenForUser } from './gh-auth'
import {
  addIssueComment,
  copyProjectFromTemplate,
  createIssueInProject,
  createPrivateRepository,
  createProject,
  fetchIssueDetails,
  fetchProjectChangeHints,
  fetchProjectItems,
  fetchRepoPullRequests,
  fetchUserNodeId,
  fetchViewer,
  fetchViewerProjects,
  fetchViewerRepos,
  GitHubGraphQLError,
  markPullRequestReady,
  mergePullRequest,
  type ProjectChangeHint,
  fetchIssuesClosedByMerge,
  setIssueState,
  updateIssueAssignees,
  updateIssueContent,
  updateProjectItemSingleSelect
} from './github-graphql'
import { hasTemporaryTarget, outboxTargetKeys, parseOutboxPayload } from './outbox-targets'
import { GitHubRequestDeferred, GitHubRequestGate } from './github-request-gate'
import { consumeLocalCompletionHints, type LocalCompletionHint } from './local-completion-hints'
import { checkRepoWorkflowSync, setupRepoWorkflowSync } from './workflow-sync'
import { cleanupCompletedWorktrees, syncWorktreeLocksForIssues } from './worktree-dispatch'

const SCHEDULER_TICK_MS = 5_000
const OUTBOX_RETRY_MS = 60_000
const OUTBOX_RETRY_MAX_MS = 15 * 60_000
const BACKGROUND_REPO_BATCH_SIZE = 4
const REFRESH_SETTINGS_KEY = 'projectRefreshState'

type RefreshPriority = 'manual' | 'entry' | 'overview' | 'history' | 'hint'

interface RefreshPart {
  updatedAt: number
  revision: number
  applied: number
  failed: boolean
  attemptedAt?: number
}

interface ProjectRefreshState {
  openedAt: number
  changeAt: number
  detectedAt?: number
  remoteUpdatedAt: string
  historyAttemptAt: number
  board: RefreshPart
}

interface RefreshState {
  projects: Record<string, ProjectRefreshState>
  repos: Record<string, RefreshPart>
  overviewProbeAt?: number
}

interface RefreshRuntime {
  now?: () => number
  isOnline?: () => boolean
  isOverviewVisible?: () => boolean
  readHints?: () => LocalCompletionHint[]
}

const emptyPart = (): RefreshPart => ({ updatedAt: 0, revision: 0, applied: 0, failed: false })
const needsRefresh = (part: RefreshPart): boolean => part.failed || part.applied !== part.revision

export type SyncListener = (snapshot: RailSnapshot) => void

export class RailSyncEngine {
  private tokenCache = new Map<string, string>()
  private activeSyncCount = 0
  private activeContext: ActiveSyncContext = { activeNav: 'project', projectId: null }
  private readonly projectsInFlight = new Map<string, Promise<ProjectRefreshResult>>()
  private readonly reposInFlight = new Map<string, Promise<RefreshPartResult>>()
  private readonly outboxInFlight = new Map<string, Promise<void>>()
  private readonly lastProjectResult = new Map<string, { at: number; result: ProjectRefreshResult }>()
  private readonly foregroundHints = new Set<string>()
  private readonly rateGate: GitHubRequestGate
  private readonly refreshState: RefreshState
  private readonly now: () => number
  private readonly startedAt: number
  private readonly isOnline: () => boolean
  private readonly isOverviewVisible: () => boolean
  private readonly consumeHints: typeof consumeLocalCompletionHints
  private scheduledJob: Promise<void> | null = null
  private listeners = new Set<SyncListener>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly db: RailDatabase,
    private readonly getResolvedTheme: () => 'light' | 'dark' = () => 'dark',
    runtime: RefreshRuntime = {}
  ) {
    this.now = runtime.now ?? Date.now
    this.startedAt = this.now()
    this.isOnline = runtime.isOnline ?? (() => true)
    this.isOverviewVisible = runtime.isOverviewVisible ?? (() => true)
    const readHints = runtime.readHints
    this.consumeHints = readHints ? (consume) => consume(readHints()) : consumeLocalCompletionHints
    this.rateGate = new GitHubRequestGate(db, this.now)
    this.refreshState = this.loadRefreshState()
  }

  private loadRefreshState(): RefreshState {
    try {
      const saved = JSON.parse(this.db.getSetting(REFRESH_SETTINGS_KEY, '{}')) as Partial<RefreshState>
      return {
        projects: Object.assign(Object.create(null), saved?.projects),
        repos: Object.assign(Object.create(null), saved?.repos),
        overviewProbeAt: saved?.overviewProbeAt
      }
    } catch {
      return { projects: Object.create(null), repos: Object.create(null) }
    }
  }

  private saveRefreshState(): void {
    this.db.setSetting(REFRESH_SETTINGS_KEY, JSON.stringify(this.refreshState))
  }

  private projectState(project: RailProject): ProjectRefreshState {
    return (this.refreshState.projects[project.id] ??= {
      openedAt: 0,
      changeAt: Date.parse(project.updatedAt) || 0,
      remoteUpdatedAt: project.updatedAt,
      historyAttemptAt: 0,
      board: emptyPart()
    })
  }

  private repoKey(login: string, repo: string): string {
    return `${login.toLowerCase()}:${repo.toLowerCase()}`
  }

  private repoState(login: string, repo: string): RefreshPart {
    return (this.refreshState.repos[this.repoKey(login, repo)] ??= emptyPart())
  }

  private get isSyncing(): boolean {
    return this.activeSyncCount > 0
  }

  private async runTracked<T>(fn: () => Promise<T>): Promise<T> {
    this.activeSyncCount += 1
    this.emitSnapshot()
    try {
      return await fn()
    } finally {
      this.activeSyncCount = Math.max(0, this.activeSyncCount - 1)
      this.emitSnapshot()
    }
  }

  private recordSyncError(login: string): void {
    const wait = this.rateGate.getWait(login)
    this.db.setAccountSyncState(login, null, wait
      ? `GitHub ${wait.reason} until ${new Date(wait.until).toISOString()}`
      : 'GitHub refresh failed')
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
    snapshot.syncStatus.refreshingProjectIds = [...this.projectsInFlight.keys()]
    snapshot.syncStatus.projectRefreshResults = Object.fromEntries(
      [...this.lastProjectResult].map(([id, completed]) => [id, completed.result])
    )
    return snapshot
  }

  startBackgroundSync(): void {
    this.stopBackgroundSync()
    this.timer = setInterval(() => void this.syncScheduled().catch(() => {}), SCHEDULER_TICK_MS)
  }

  stopBackgroundSync(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  setActiveContext(context: ActiveSyncContext): void {
    const previous = this.activeContext
    if (previous.activeNav === context.activeNav && previous.projectId === context.projectId) return
    this.activeContext = context
    if (context.activeNav === 'project' && context.projectId) {
      const project = this.db.listProjects().find((entry) => entry.id === context.projectId)
      if (project) {
        this.projectState(project).openedAt = this.now()
        this.saveRefreshState()
        void this.syncProject(project.id, 'entry').catch(() => {})
      }
    } else if (this.isOverview()) {
      void this.syncScheduled().catch(() => {})
    }
  }

  isSelectedProject(projectId: string): boolean {
    return this.activeContext.activeNav === 'project' && this.activeContext.projectId === projectId
  }

  private isOverview(): boolean {
    return (this.activeContext.activeNav === 'all_active' || this.activeContext.activeNav === 'in_progress') &&
      this.isOverviewVisible()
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

  private async withToken<T>(
    login: string,
    fn: (token: string) => Promise<T>,
    write?: { beginMutation: () => () => void; mayHaveCommitted: () => boolean }
  ): Promise<T> {
    this.rateGate.assertAvailable(login)
    const token = await this.resolveToken(login)
    if (!token) throw new Error('GitHub account credentials unavailable')
    return this.rateGate.forAccount(login, async () => {
      try {
        return await fn(token)
      } catch (error) {
        if (error instanceof GitHubGraphQLError && error.status === 401 && !write?.mayHaveCommitted()) {
          this.rateGate.assertAvailable(login)
          const refreshed = await this.resolveToken(login, true)
          if (refreshed && refreshed !== token) return await fn(refreshed)
        }
        throw error
      }
    }, write?.beginMutation)
  }

  async initAccounts(): Promise<void> {
    for (const account of await discoverGhAccounts()) {
      this.db.upsertAccount({ login: account.login, source: 'gh' })
    }
    this.emitSnapshot()
  }

  async addPatAccount(patToken: string): Promise<void> {
    const token = patToken.trim()
    const existing = this.db.listAccounts().find((account) => this.db.getPatToken(account.login) === token)
    const viewer = existing
      ? await this.withToken(existing.login, fetchViewer)
      : await fetchViewer(token)
    this.tokenCache.set(viewer.login, token)
    this.db.upsertAccount({
      login: viewer.login, nodeId: viewer.id, avatarUrl: viewer.avatarUrl, source: 'pat', patToken: token, enabled: true
    })
    await this.syncAccountCatalog(viewer.login, true)
  }

  async syncAccountCatalog(login: string, includeRepos = false): Promise<void> {
    if (!this.isOnline() || this.rateGate.getWait(login)) return
    const account = this.db.listAccounts().find((entry) => entry.login === login && entry.enabled)
    if (!account) return
    await this.runTracked(async () => {
      try {
        await this.withToken(login, async (token) => {
          if (!account.nodeId) {
            const viewer = await fetchViewer(token)
            this.db.upsertAccount({ login: viewer.login, nodeId: viewer.id, avatarUrl: viewer.avatarUrl, source: account.source })
          }
          const projects = await fetchViewerProjects(token)
          this.noteProjectChanges(login, projects)
          this.db.replaceAccountProjects(login, projects, true)
          if (includeRepos) this.db.replaceAccountRepos(login, await fetchViewerRepos(token, login))
          this.saveRefreshState()
        })
      } catch {
        this.recordSyncError(login)
      }
    })
  }

  async syncStartup(): Promise<void> {
    await this.flushOutbox()
    const cached = new Set(this.db.listProjects().map((project) => project.accountLogin))
    await Promise.all(this.db.listAccounts().filter((account) => account.enabled && !cached.has(account.login))
      .map((account) => this.syncAccountCatalog(account.login, true)))
  }

  syncScheduled(): Promise<void> {
    if (this.scheduledJob) return this.scheduledJob
    const job = this.runScheduled().finally(() => { this.scheduledJob = null })
    this.scheduledJob = job
    return job
  }

  private async runScheduled(): Promise<void> {
    this.consumeHints((hints) => {
      if (this.noteLocalCompletionHints(hints)) this.db.flush()
    })
    const history = this.claimHistoryWindow()
    if (!this.isOnline()) return
    await this.flushOutbox()

    const foreground = this.activeContext.activeNav === 'project' ? this.activeContext.projectId : null
    if (foreground && this.foregroundHints.has(foreground)) {
      const project = this.db.listProjects().find((entry) => entry.id === foreground)
      if (project && !this.projectsInFlight.has(foreground) && !this.rateGate.getWait(project.accountLogin)) {
        this.foregroundHints.delete(foreground)
        await this.syncProject(foreground, 'hint')
      }
    }

    const now = this.now()
    const lastProbe = this.refreshState.overviewProbeAt
    if (this.isOverview() && (lastProbe === undefined || now - lastProbe >= REFRESH_FRESHNESS_MS)) {
      await this.refreshOverview()
    }
    if (history && historyWindow(this.now())?.startsAt === history.startsAt) await this.refreshHistory(history.startsAt)
  }

  private claimHistoryWindow(): ReturnType<typeof historyWindow> {
    const window = historyWindow(this.now())
    if (!window || this.startedAt >= window.startsAt) return null
    const key = `projectRefreshHistory:${window.hour}`
    if (this.db.getSetting(key, '') >= window.day) return null
    this.db.setSetting(key, window.day)
    return window
  }

  private enabledProjects(): RailProject[] {
    const accounts = new Set(this.db.listAccounts().filter((account) => account.enabled).map((account) => account.login))
    return this.db.listProjects().filter((project) => accounts.has(project.accountLogin) && !this.rateGate.getWait(project.accountLogin))
  }

  private noteProjectChanges(login: string, changes: ProjectChangeHint[]): boolean {
    const projects = new Map(this.db.listProjects().filter((project) => project.accountLogin === login)
      .map((project) => [project.id, project]))
    let visibilityChanged = false
    for (const change of changes) {
      const project = projects.get(change.id)
      if (!project) continue
      const closedChanged = change.closed !== project.closed
      if (closedChanged) {
        this.db.setProjectClosed(login, project.id, change.closed)
        visibilityChanged = true
      }

      const state = this.projectState(project)
      const observedAt = Date.parse(change.updatedAt)
      const previousAt = Date.parse(state.remoteUpdatedAt) || 0
      if (Number.isFinite(observedAt) && observedAt > previousAt) {
        state.remoteUpdatedAt = change.updatedAt
        state.changeAt = Math.max(state.changeAt, observedAt)
      } else if (!closedChanged || change.closed) {
        continue
      }

      state.detectedAt = this.now()
      state.board.revision++
      for (const repo of this.projectRepos(project)) this.repoState(login, repo).revision++
    }
    return visibilityChanged
  }

  private async refreshOverview(): Promise<void> {
    const accounts = this.db.listAccounts().filter((account) => account.enabled && !this.rateGate.getWait(account.login))
    if (!accounts.length) return
    this.refreshState.overviewProbeAt = this.now()
    this.saveRefreshState()
    await Promise.all(accounts.map(async (account) => {
      try {
        const changes = await this.withToken(account.login, fetchProjectChangeHints)
        const visibilityChanged = this.noteProjectChanges(account.login, changes)
        this.saveRefreshState()
        if (visibilityChanged) this.emitSnapshot()
        const known = new Set(this.db.listProjects().map((project) => project.id))
        if (changes.some((change) => !known.has(change.id))) await this.syncAccountCatalog(account.login)
      } catch {
        this.recordSyncError(account.login)
      }
    }))

    const now = this.now()
    const projects = this.enabledProjects().filter((project) => {
      const state = this.projectState(project)
      return !project.closed && isRecentProject(state.openedAt, Math.max(state.changeAt, state.detectedAt ?? 0), now) && this.projectNeedsRefresh(project, now)
    }).sort((a, b) => {
      const first = this.projectState(a)
      const second = this.projectState(b)
      const firstPending = this.projectHasPendingWork(a)
      const secondPending = this.projectHasPendingWork(b)
      if (firstPending !== secondPending) return firstPending ? -1 : 1
      const retryOrder = firstPending ? this.overviewRetryAt(a) - this.overviewRetryAt(b) : 0
      return retryOrder || second.changeAt - first.changeAt || second.openedAt - first.openedAt || a.id.localeCompare(b.id)
    })
    for (const project of projects.slice(0, OVERVIEW_BATCH_SIZE)) {
      if (!this.isOverview() || !this.isOnline()) break
      if (!this.rateGate.getWait(project.accountLogin)) await this.syncProject(project.id, 'overview')
    }
  }

  private async refreshHistory(startsAt: number): Promise<void> {
    const now = this.now()
    const staleSince = (project: RailProject) => {
      const state = this.projectState(project)
      return Math.max(state.historyAttemptAt, this.projectFreshAt(project))
    }
    const projects = this.enabledProjects().filter((project) => {
      const state = this.projectState(project)
      return !project.closed && !this.isSelectedProject(project.id) &&
        !this.projectsInFlight.has(project.id) &&
        !isRecentProject(state.openedAt, Math.max(state.changeAt, state.detectedAt ?? 0), now) &&
        this.projectNeedsRefresh(project, now)
    }).sort((a, b) => staleSince(a) - staleSince(b) || a.id.localeCompare(b.id))
    for (const project of projects.slice(0, HISTORY_BATCH_SIZE)) {
      if (!this.isOnline() || historyWindow(this.now())?.startsAt !== startsAt) break
      if (this.rateGate.getWait(project.accountLogin) || this.isSelectedProject(project.id)) continue
      this.projectState(project).historyAttemptAt = now
      this.saveRefreshState()
      await this.syncProject(project.id, 'history')
    }
  }

  private projectRepos(project: RailProject): string[] {
    const repos = new Set<string>()
    if (project.defaultRepoNameWithOwner) repos.add(project.defaultRepoNameWithOwner.toLowerCase())
    for (const issue of this.db.listIssueRepoLinks()) {
      if (issue.projectId === project.id && issue.repoNameWithOwner) repos.add(issue.repoNameWithOwner.toLowerCase())
    }
    return [...repos]
  }

  private projectFreshAt(project: RailProject): number {
    return Math.min(this.projectState(project).board.updatedAt, ...this.projectRepos(project).map(
      (repo) => this.repoState(project.accountLogin, repo).updatedAt
    ))
  }

  private projectHasPendingWork(project: RailProject): boolean {
    const board = this.projectState(project).board
    return !board.updatedAt || needsRefresh(board) || this.projectRepos(project).some((repo) => {
      const state = this.repoState(project.accountLogin, repo)
      return !state.updatedAt || needsRefresh(state)
    })
  }

  private overviewRetryAt(project: RailProject): number {
    const board = this.projectState(project).board
    // An unread board gets its own turn even if another project attempted a shared repo.
    if (!board.updatedAt || needsRefresh(board)) return board.failed ? board.attemptedAt ?? 0 : 0

    return Math.max(0, ...this.projectRepos(project).map((repo) => {
      const part = this.repoState(project.accountLogin, repo)
      return part.failed ? part.attemptedAt ?? 0 : 0
    }))
  }

  private projectNeedsRefresh(project: RailProject, now: number): boolean {
    return this.projectHasPendingWork(project) || now - this.projectFreshAt(project) >= REFRESH_FRESHNESS_MS
  }

  noteLocalCompletionHints(hints: LocalCompletionHint[]): boolean {
    if (!hints.length) return false
    const issues = this.db.listIssueRepoLinks()
    const affected = new Set<string>()
    const boardUpdates = new Set<string>()
    const repoUpdates = new Map<string, { login: string; repo: string }>()
    for (const project of this.db.listProjects()) {
      const linked = issues.filter((issue) => issue.projectId === project.id)
      const repos = new Set(linked.map((issue) => issue.repoNameWithOwner.toLowerCase()))
      if (project.defaultRepoNameWithOwner) repos.add(project.defaultRepoNameWithOwner.toLowerCase())
      for (const hint of hints) {
        if (!repos.has(hint.repo)) continue
        if (hint.kind !== 'issue') {
          repoUpdates.set(this.repoKey(project.accountLogin, hint.repo), { login: project.accountLogin, repo: hint.repo })
          affected.add(project.id)
          if (hint.kind === 'pr-merge') boardUpdates.add(project.id)
        } else if (hint.number === null || linked.some((issue) =>
          issue.repoNameWithOwner.toLowerCase() === hint.repo && issue.number === hint.number
        )) {
          affected.add(project.id)
          boardUpdates.add(project.id)
        }
      }
      if (affected.has(project.id)) {
        const state = this.projectState(project)
        state.changeAt = this.now()
        if (boardUpdates.has(project.id)) state.board.revision++
        if (this.activeContext.activeNav === 'project' && this.activeContext.projectId === project.id) {
          this.foregroundHints.add(project.id)
        }
      }
    }
    for (const { login, repo } of repoUpdates.values()) this.repoState(login, repo).revision++
    if (affected.size) this.saveRefreshState()
    return affected.size > 0
  }

  syncSelectedProject(projectId: string): Promise<ProjectRefreshResult | null> {
    return this.isSelectedProject(projectId) ? this.syncProject(projectId) : Promise.resolve(null)
  }

  syncProject(projectId: string, priority: RefreshPriority = 'manual'): Promise<ProjectRefreshResult> {
    const existing = this.projectsInFlight.get(projectId)
    if (existing) return existing
    const last = this.lastProjectResult.get(projectId)
    if (priority === 'manual' && last && this.now() - last.at < MANUAL_REFRESH_COOLDOWN_MS) {
      return Promise.resolve(last.result)
    }
    const project = this.db.listProjects().find((entry) => entry.id === projectId)
    const account = this.db.listAccounts().find((entry) => entry.login === project?.accountLogin && entry.enabled)
    if (!project || !account) {
      return Promise.resolve({ board: 'failed', pullRequests: 'failed', retryAt: null, waitReason: null })
    }
    const job = Promise.resolve().then(() => this.runTracked(() => this.refreshProject(project, priority)))
      .then((result) => {
        this.lastProjectResult.set(projectId, { at: this.now(), result })
        return result
      }).finally(() => {
        this.projectsInFlight.delete(projectId)
        this.emitSnapshot()
      })
    this.projectsInFlight.set(projectId, job)
    return job
  }

  private async refreshProject(project: RailProject, priority: RefreshPriority): Promise<ProjectRefreshResult> {
    const login = project.accountLogin
    const boardState = this.projectState(project).board
    const beforeRepos = this.projectRepos(project)
    const incremental = priority === 'hint' || needsRefresh(boardState) ||
      beforeRepos.some((repo) => needsRefresh(this.repoState(login, repo)))
    const shouldRead = (part: RefreshPart): boolean =>
      needsRefresh(part) || (priority !== 'hint' && (!part.updatedAt || (!incremental &&
        (priority === 'manual' || priority === 'entry' || this.now() - part.updatedAt >= REFRESH_FRESHNESS_MS))))

    if (priority === 'manual' || priority === 'entry') await this.flushOutbox(login)
    let board: RefreshPartResult = 'cached'
    if (shouldRead(boardState)) {
      board = await this.refreshPart(login, boardState, async () => {
        const items = await this.withToken(login, (token) =>
          fetchProjectItems(token, login, project.id, project.statusFieldId, project.priorityFieldId))
        this.db.replaceProjectIssues(project.id, items)
        try { syncWorktreeLocksForIssues(this.db, items) } catch { /* Board data is already available. */ }
      })
    }
    const repoCandidates = this.projectRepos(project).filter((repo) => shouldRead(this.repoState(login, repo)))
    const background = priority === 'overview' || priority === 'history'
    const repos = background ? repoCandidates.sort((a, b) => {
      const first = this.repoState(login, a)
      const second = this.repoState(login, b)
      return (first.attemptedAt ?? 0) - (second.attemptedAt ?? 0) || a.localeCompare(b)
    }).slice(0, BACKGROUND_REPO_BATCH_SIZE) : repoCandidates
    const results: RefreshPartResult[] = []
    for (const repo of repos) results.push(await this.refreshRepo(login, repo))
    const pullRequests = results.includes('failed') ? 'failed'
      : results.includes('deferred') || repos.length < repoCandidates.length ? 'deferred'
      : results.includes('updated') ? 'updated' : 'cached'
    const wait = this.rateGate.getWait(login)
    if (board === 'updated' || pullRequests === 'updated') {
      if (board !== 'failed' && board !== 'deferred' && pullRequests !== 'failed' && pullRequests !== 'deferred' && !wait) {
        this.db.setAccountSyncState(login, new Date(this.now()).toISOString(), null)
      }
    }
    return {
      board, pullRequests, retryAt: wait?.until ?? null,
      waitReason: wait?.reason ?? (this.isOnline() ? null : 'offline')
    }
  }

  private async refreshPart(login: string, part: RefreshPart, load: () => Promise<void>): Promise<RefreshPartResult> {
    if (!this.isOnline() || this.rateGate.getWait(login)) {
      part.failed = true
      this.saveRefreshState()
      return 'deferred'
    }
    const revision = part.revision
    part.attemptedAt = this.now()
    try {
      await load()
      part.applied = revision
      part.updatedAt = this.now()
      part.failed = false
      return 'updated'
    } catch (error) {
      part.failed = true
      this.recordSyncError(login)
      return error instanceof GitHubRequestDeferred || this.rateGate.getWait(login) ? 'deferred' : 'failed'
    } finally {
      this.saveRefreshState()
    }
  }

  private refreshRepo(login: string, repo: string): Promise<RefreshPartResult> {
    const key = this.repoKey(login, repo)
    const existing = this.reposInFlight.get(key)
    if (existing) return existing
    const job = this.refreshPart(login, this.repoState(login, repo), async () => {
      const prs = await this.withToken(login, (token) => fetchRepoPullRequests(token, login, repo))
      this.db.replaceRepoPullRequests(login, repo, prs)
    }).finally(() => this.reposInFlight.delete(key))
    this.reposInFlight.set(key, job)
    return job
  }

  async loadIssueComments(accountLogin: string, issueId: string): Promise<IssueActivityPayload> {
    if (issueId.startsWith('temp-')) {
      return { comments: this.db.listIssueComments(issueId), events: [], linkedPrs: [] }
    }
    try {
      const details = await this.withToken(accountLogin, (token) =>
        fetchIssueDetails(token, issueId)
      )
      this.db.replaceIssueComments(issueId, details.comments, details.detectedSessions)
      this.emitSnapshot()
      return { comments: details.comments, events: details.events, linkedPrs: details.linkedPrs }
    } catch {
      return { comments: this.db.listIssueComments(issueId), events: [], linkedPrs: [] }
    }
  }

  private async refreshAfterPullRequest(input: MergePullRequestInput): Promise<void> {
    const cached = this.db.listPullRequests().find((pr) => pr.id === input.pullRequestId)
    const issue = this.db.listIssueRepoLinks().find((item) => item.issueId === input.issueId && item.accountLogin === input.accountLogin)
    const repo = cached?.repoNameWithOwner ?? issue?.repoNameWithOwner
    if (repo) {
      this.repoState(input.accountLogin, repo).revision++
      await this.refreshRepo(input.accountLogin, repo)
      this.emitSnapshot()
    }
  }

  async mergePullRequest(input: MergePullRequestInput): Promise<{
    activity: IssueActivityPayload | null
    affectedIssueIds: string[]
  }> {
    if (!isPullRequestHeadOid(input.expectedHeadOid)) {
      throw new Error('Review and confirm a GitHub commit before merging')
    }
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
      await this.refreshAfterPullRequest(input).catch(() => {})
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
      ? await this.loadIssueComments(input.accountLogin, input.issueId)
      : null

    void this.refreshAfterPullRequest(input).catch(() => {})

    return { activity, affectedIssueIds: Array.from(targetIssueIds) }
  }

  async checkProjectWorkflowSync(projectId: string): Promise<ProjectWorkflowSyncStatus> {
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
    return await this.withToken(project.accountLogin, (token) =>
      checkRepoWorkflowSync(
        token,
        project.defaultRepoNameWithOwner!,
        project.number,
        project.accountLogin
      )
    )
  }

  async setupProjectWorkflowSync(input: SetupWorkflowSyncInput): Promise<ProjectWorkflowSyncStatus> {
    const project = this.db.listProjects().find((p) => p.id === input.projectId)
    if (!project) {
      throw new Error('Project not found')
    }
    if (!project.defaultRepoNameWithOwner) {
      throw new Error('Bind a default repository before enabling auto-sync')
    }
    return await this.withToken(project.accountLogin, (token) =>
      setupRepoWorkflowSync({
        token,
        repoNameWithOwner: project.defaultRepoNameWithOwner!,
        projectNumber: project.number,
        projectOwner: project.accountLogin,
        customSecretToken: input.customSecretToken
      })
    )
  }

  async markPullRequestReady(
    input: MarkPullRequestReadyInput
  ): Promise<IssueActivityPayload | null> {
    await this.withToken(input.accountLogin, (token) =>
      markPullRequestReady(token, input.pullRequestId)
    )
    this.db.updatePullRequestState(input.pullRequestId, { isDraft: false })
    this.emitSnapshot()
    if (input.issueId) {
      return await this.loadIssueComments(input.accountLogin, input.issueId)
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
    this.db.enqueueOutbox(issue.accountLogin, 'update_status', {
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
    void this.flushOutbox().catch(() => {})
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
    this.db.enqueueOutbox(issue.accountLogin, 'update_priority', {
      issueId: issue.issueId,
      projectId: input.projectId,
      projectItemId: input.projectItemId,
      priorityFieldId: project?.priorityFieldId ?? null,
      priorityOptionId: input.priorityOptionId
    })

    this.emitSnapshot()
    void this.flushOutbox().catch(() => {})
  }

  updateIssueAssignees(input: UpdateIssueAssigneesInput): void {
    const issue = this.db
      .listIssues()
      .find((i) => i.issueId === input.issueId || i.projectItemId === input.projectItemId)
    if (!issue) return

    this.db.optimisticUpdateIssueAssignees(input.issueId, JSON.stringify(input.assignees))
    this.db.enqueueOutbox(issue.accountLogin, 'update_assignees', {
      issueId: input.issueId,
      logins: input.assignees.map((a) => a.login)
    })

    this.emitSnapshot()
    void this.flushOutbox().catch(() => {})
  }

  updateIssueContent(input: UpdateIssueContentInput): void {
    const issue = this.db.listIssues().find((i) => i.issueId === input.issueId)
    if (!issue) return

    this.db.optimisticUpdateIssueContent(input.issueId, input.title, input.body)
    this.db.enqueueOutbox(issue.accountLogin, 'update_issue_content', {
      issueId: input.issueId,
      title: input.title,
      body: input.body
    })

    this.emitSnapshot()
    void this.flushOutbox().catch(() => {})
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
    this.db.enqueueOutbox(input.accountLogin, 'create_issue', {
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
    void this.flushOutbox().catch(() => {})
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
    this.db.enqueueOutbox(accountLogin, 'add_comment', {
      tempId,
      issueId,
      body
    })

    this.emitSnapshot()
    void this.flushOutbox().catch(() => {})
    return comment
  }

  async createProjectReverse(input: CreateProjectInput): Promise<{ projectId: string; url: string }> {
    const account = this.db.listAccounts().find((a) => a.login === input.accountLogin)
    if (!account) {
      throw new Error(`Account "${input.accountLogin}" not found`)
    }

    let ownerId = account.nodeId
    return await this.withToken(input.accountLogin, async (token) => {
      if (!ownerId) {
        const viewer = await fetchViewer(token)
        ownerId = viewer.id
      }

      let defaultRepo: RepoSummary | null = null
      if (input.defaultRepoMode === 'create_private') {
        const repoName = (input.newRepoName || input.title)
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9._-]+/g, '-')
          .replace(/^-+|-+$/g, '')
        if (!repoName) {
          throw new Error('Invalid repository name')
        }
        defaultRepo = await createPrivateRepository(
          token,
          input.accountLogin,
          repoName,
          input.description
        )
        this.db.upsertRepo(defaultRepo)
      } else if (input.defaultRepoMode === 'existing' && input.existingRepoId) {
        defaultRepo = {
          id: input.existingRepoId,
          accountLogin: input.accountLogin,
          nameWithOwner: input.existingRepoName ?? '',
          isPrivate: false
        }
      }

      const templateId = input.useTemplate
        ? input.templateProjectId || account.templateProjectId
        : null

      const created = templateId
        ? await copyProjectFromTemplate(
            token,
            ownerId,
            templateId,
            input.title.trim(),
            input.description
          )
        : await createProject(token, ownerId, input.title.trim(), input.description)

      // Refresh projects for this account so fields & options are persisted cleanly
      const projects = await fetchViewerProjects(token)
      this.db.replaceAccountProjects(input.accountLogin, projects)

      if (defaultRepo) {
        this.db.setProjectDefaultRepo(created.id, defaultRepo.id, defaultRepo.nameWithOwner)
      }

      if (input.installSyncWorkflow && defaultRepo?.nameWithOwner) {
        const createdNumber = projects.find((p) => p.id === created.id)?.number
        if (createdNumber) {
          try {
            await setupRepoWorkflowSync({
              token,
              repoNameWithOwner: defaultRepo.nameWithOwner,
              projectNumber: createdNumber,
              projectOwner: input.accountLogin
            })
          } catch {
            // Non-fatal: user can inspect/retry setup directly in Project Properties
          }
        }
      }

      this.emitSnapshot()
      return { projectId: created.id, url: created.url }
    })
  }

  async flushOutbox(login?: string): Promise<void> {
    if (!this.isOnline()) return
    const accounts = new Set([
      ...this.db.listDueOutboxAccounts(this.now(), login),
      ...[...this.outboxInFlight.keys()].filter((account) => !login || account === login)
    ])
    await Promise.all([...accounts].map((account) => {
      const existing = this.outboxInFlight.get(account)
      if (existing) return existing
      if (this.rateGate.getWait(account)) return
      const job = this.flushAccountOutbox(account)
        .then((changed) => { if (changed) this.emitSnapshot() })
        .finally(() => this.outboxInFlight.delete(account))
      this.outboxInFlight.set(account, job)
      return job
    }))
  }

  private async flushAccountOutbox(login: string): Promise<boolean> {
    const itemIssues = () => new Map(this.db.listIssueRepoLinks().map((issue) => [issue.projectItemId, issue.issueId]))
    let targets = itemIssues()
    let rows = this.db.listOutbox(login)
    const blockedTargets = new Set<string>()
    let changed = false

    for (let index = 0; index < rows.length; index++) {
      if (!this.isOnline() || this.rateGate.getWait(login)) break
      const op = rows[index]
      let payload: Record<string, unknown>
      try {
        payload = parseOutboxPayload(op.payloadJson)
      } catch {
        if (op.deliveryState === 'queued') {
          this.db.setOutboxDelivery(op.id, 'needs_review', { error: 'Invalid queued operation' })
          changed = true
        }
        continue
      }
      const keys = outboxTargetKeys(op.opType, payload, targets)
      if (op.deliveryState === 'queued' && hasTemporaryTarget(op.opType, payload)) {
        this.db.setOutboxDelivery(op.id, 'waiting_dependency', { error: 'Waiting for a confirmed GitHub identifier' })
        changed = true
        keys.forEach((key) => blockedTargets.add(key))
        continue
      }
      if (op.deliveryState !== 'queued' || op.retryAt > this.now() ||
          keys.some((key) => blockedTargets.has(key))) {
        keys.forEach((key) => blockedTargets.add(key))
        continue
      }

      changed = true
      let mayHaveCommitted = false
      let protectFromReplay = false
      try {
        protectFromReplay = op.opType === 'create_issue' || op.opType === 'add_comment' ||
          (op.opType === 'update_status' && payload.nextState !== payload.prevState)
        await this.withToken(op.accountLogin, async (token) => {
          if (op.opType === 'update_status') {
            const statusFieldId = payload.statusFieldId as string | null
            const statusOptionId = payload.statusOptionId as string | null
            if (statusFieldId && statusOptionId) {
              await updateProjectItemSingleSelect(
                token,
                payload.projectId as string,
                payload.projectItemId as string,
                statusFieldId,
                statusOptionId
              )
            }
            const nextState = payload.nextState as 'OPEN' | 'CLOSED'
            const prevState = payload.prevState as 'OPEN' | 'CLOSED'
            if (nextState !== prevState) {
              await setIssueState(
                token,
                payload.issueId as string,
                nextState,
                (payload.nextStateReason as 'COMPLETED' | 'NOT_PLANNED' | null) ?? null
              )
            }
            this.db.markIssueSynced(payload.projectItemId as string)
          } else if (op.opType === 'update_priority') {
            const priorityFieldId = payload.priorityFieldId as string | null
            if (priorityFieldId) {
              await updateProjectItemSingleSelect(
                token,
                payload.projectId as string,
                payload.projectItemId as string,
                priorityFieldId,
                (payload.priorityOptionId as string | null) ?? null
              )
            }
            this.db.markIssueSynced(payload.projectItemId as string)
          } else if (op.opType === 'update_assignees') {
            const issueId = payload.issueId as string
            const logins = (payload.logins as string[]) ?? []
            const accounts = this.db.listAccounts()
            const resolvedIds: string[] = []
            for (const login of logins) {
              const localAcc = accounts.find(
                (a) => a.login.toLowerCase() === login.toLowerCase() && a.nodeId
              )
              if (localAcc?.nodeId) {
                resolvedIds.push(localAcc.nodeId)
              } else {
                const fetchedId = await fetchUserNodeId(token, login)
                if (fetchedId) resolvedIds.push(fetchedId)
              }
            }
            await updateIssueAssignees(token, issueId, resolvedIds)
            this.db.markIssueSyncedByIssueId(issueId)
          } else if (op.opType === 'update_issue_content') {
            await updateIssueContent(token, payload.issueId as string, {
              title: payload.title as string | undefined,
              body: payload.body as string | undefined
            })
            this.db.markIssueSyncedByIssueId(payload.issueId as string)
          } else if (op.opType === 'create_issue') {
            const parentIssueId = payload.parentIssueId as string | null
            const created = await createIssueInProject(token, {
              repositoryId: payload.repoId as string,
              projectId: payload.projectId as string,
              title: payload.title as string,
              body: (payload.body as string) ?? '',
              parentIssueId,
              statusFieldId: (payload.statusFieldId as string | null) ?? null,
              statusOptionId: (payload.statusOptionId as string | null) ?? null,
              priorityFieldId: (payload.priorityFieldId as string | null) ?? null,
              priorityOptionId: (payload.priorityOptionId as string | null) ?? null
            })
            const now = new Date().toISOString()
            const statusName = (payload.statusName as string) || 'Todo'
            const closed = isCompletedStatus(statusName)
            this.db.finalizeCreatedIssue({
              queueId: op.id,
              issueId: payload.tempIssueId as string | undefined,
              projectItemId: payload.tempProjectItemId as string
            }, {
              projectItemId: created.projectItemId,
              issueId: created.issueId,
              projectId: payload.projectId as string,
              accountLogin: op.accountLogin,
              repoId: payload.repoId as string,
              repoNameWithOwner: payload.repoNameWithOwner as string,
              number: created.number,
              title: payload.title as string,
              body: (payload.body as string) ?? '',
              url: created.url,
              state: closed ? 'CLOSED' : 'OPEN',
              stateReason:
                normalizeStatusKey(statusName) === 'canceled'
                  ? 'NOT_PLANNED'
                  : closed
                    ? 'COMPLETED'
                    : null,
              statusOptionId: (payload.statusOptionId as string | null) ?? null,
              statusName,
              priorityOptionId: (payload.priorityOptionId as string | null) ?? null,
              priorityName: (payload.priorityName as string | null) ?? null,
              parentIssueId,
              subIssuesTotal: 0,
              subIssuesCompleted: 0,
              commentsCount: 0,
              labelsJson: '[]',
              assigneesJson: '[]',
              agentSessionsJson: JSON.stringify(extractAgentSessions((payload.body as string) ?? '')),
              updatedAt: now,
              pendingSync: false
            })
          } else if (op.opType === 'add_comment') {
            const issueId = payload.issueId as string
            const real = await addIssueComment(token, issueId, payload.body as string)
            this.db.finalizeCreatedComment(payload.tempId as string, real)
          }
        }, protectFromReplay ? {
          beginMutation: () => {
            const earlierWrite = mayHaveCommitted
            if (!earlierWrite) {
              // Persist ownership of an unsafe send before I/O. A crash must
              // leave the row visible for review rather than replay it.
              this.db.setOutboxDelivery(op.id, 'sending')
              this.db.flush()
            }
            mayHaveCommitted = true
            return () => { mayHaveCommitted = earlierWrite }
          },
          mayHaveCommitted: () => mayHaveCommitted
        } : undefined)
        if (op.opType === 'create_issue') {
          // Finalization atomically updates dependent rows. Continue with their
          // current identifiers rather than the pre-create queue snapshot.
          rows = this.db.listOutbox(login).filter((row) => row.id > op.id)
          targets = itemIssues()
          index = -1
        } else {
          this.db.removeOutbox(op.id)
        }
      } catch (error) {
        keys.forEach((key) => blockedTargets.add(key))
        if (protectFromReplay && mayHaveCommitted) {
          this.db.setOutboxDelivery(op.id, 'needs_review', {
            error: 'Delivery may have reached GitHub. Verify it before sending again.',
            countFailure: true
          })
          continue
        }
        if (error instanceof GitHubRequestDeferred || this.rateGate.getWait(login)) {
          this.db.setOutboxDelivery(op.id, 'queued')
          break
        }
        const permanent = error instanceof SyntaxError ||
          (error instanceof GitHubGraphQLError && [200, 400, 403, 404, 422].includes(error.status))
        if (permanent) {
          this.db.setOutboxDelivery(op.id, 'needs_review', {
            error: 'GitHub rejected this queued change.',
            countFailure: true
          })
          continue
        }
        const delay = Math.min(OUTBOX_RETRY_MAX_MS, OUTBOX_RETRY_MS * 2 ** Math.min(op.attempts, 4))
        this.db.setOutboxDelivery(op.id, 'queued', {
          error: 'Could not send this queued change. Rail will retry.',
          retryAt: this.now() + delay,
          countFailure: true
        })
      }
    }
    return changed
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
  if (db.getAppSettings().autoCleanupWorktrees) {
    for (const targetIssueId of affectedIssueIds) {
      try {
        const result = cleanupCompletedWorktrees(db, { targetIssueId, homeDir })
        for (const number of result.removedNumbers) cleanedNumbers.add(number)
      } catch {
        // Cleanup errors cannot change the result of a confirmed merge.
      }
    }
  }
  return { activity, cleanedNumbers: [...cleanedNumbers] }
}
