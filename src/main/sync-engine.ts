import { extractAgentSessions } from '../shared/agent-sessions'
import { isCompletedStatus, isPullRequestHeadOid, normalizeStatusKey } from '../shared/helpers'
import {
  computeRateLimitBackoffUntil,
  isRateLimitMessage,
  METADATA_PROBE_INTERVAL_MS,
  REPO_REFRESH_INTERVAL_MS,
  selectProjectsToRefreshAfterProbe,
  shouldRunFocusSync,
  shouldRunOnDemandProjectSync
} from '../shared/sync-policy'
import type {
  ActiveSyncContext,
  CreateIssueInput,
  CreateProjectInput,
  IssueActivityPayload,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  ProjectWorkflowSyncStatus,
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
  fetchProjectItems,
  fetchRepoPullRequests,
  fetchUserNodeId,
  fetchViewer,
  fetchViewerProjects,
  fetchViewerRepos,
  GitHubGraphQLError,
  markPullRequestReady,
  mergePullRequest,
  fetchIssuesClosedByMerge,
  setIssueState,
  updateIssueAssignees,
  updateIssueContent,
  updateProjectItemSingleSelect
} from './github-graphql'
import { checkRepoWorkflowSync, setupRepoWorkflowSync } from './workflow-sync'
import { cleanupCompletedWorktrees, syncWorktreeLocksForIssues } from './worktree-dispatch'

const REPO_PR_REFRESH_INTERVAL_MS = 10 * 60_000

export type SyncListener = (snapshot: RailSnapshot) => void

export class RailSyncEngine {
  private db: RailDatabase
  private getResolvedTheme: () => 'light' | 'dark'
  private tokenCache = new Map<string, string>()
  private activeSyncCount = 0
  private fullSyncInFlight: Promise<void> | null = null
  private inFlightProjectSyncs = new Map<string, Promise<void>>()
  private activeContext: ActiveSyncContext = { activeNav: 'project', projectId: null }
  private lastProjectSyncedAt = new Map<string, number>()
  private lastMetadataProbeAt = new Map<string, number>()
  private lastRepoSyncAt = new Map<string, number>()
  private lastRepoPrSyncedAt = new Map<string, number>()
  private lastScheduledSyncAt = 0
  private rateLimitBackoffUntil = new Map<string, number>()
  private dirtyProjectIds = new Set<string>()
  private listeners = new Set<SyncListener>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(db: RailDatabase, getResolvedTheme: () => 'light' | 'dark' = () => 'dark') {
    this.db = db
    this.getResolvedTheme = getResolvedTheme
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

  private isAccountBackedOff(login: string, nowMs = Date.now()): boolean {
    const until = this.rateLimitBackoffUntil.get(login)
    if (!until) return false
    if (nowMs >= until) {
      this.rateLimitBackoffUntil.delete(login)
      return false
    }
    return true
  }

  private recordSyncError(login: string, err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err)
    const isRateLimit =
      (err instanceof GitHubGraphQLError && err.isRateLimit) || isRateLimitMessage(msg)
    if (isRateLimit) {
      const resetEpochSec = err instanceof GitHubGraphQLError ? err.rateLimitResetAt : null
      this.rateLimitBackoffUntil.set(
        login,
        computeRateLimitBackoffUntil({ resetEpochSec, nowMs: Date.now() })
      )
    }
    this.db.setAccountSyncState(login, null, msg)
  }

  private getInProgressProjectIds(): Set<string> {
    const ids = new Set<string>()
    for (const issue of this.db.listIssues()) {
      if (issue.state === 'CLOSED') continue
      const k = normalizeStatusKey(issue.statusName)
      if (k === 'in_progress' || k === 'in_review') {
        ids.add(issue.projectId)
      }
    }
    return ids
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
    return this.db.getSnapshot(this.isSyncing, this.getResolvedTheme())
  }

  startBackgroundSync(): void {
    this.stopBackgroundSync()
    const intervalSec = Math.max(10, this.db.getAppSettings().syncIntervalSec)
    this.timer = setInterval(() => {
      void this.syncScheduled({ reason: 'timer' })
    }, intervalSec * 1000)
  }

  stopBackgroundSync(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  setSyncIntervalSec(sec: number): void {
    const clamped = Math.max(10, Math.min(300, Math.round(sec)))
    this.db.setSetting('syncIntervalSec', String(clamped))
    this.startBackgroundSync()
    this.emitSnapshot()
  }

  setActiveContext(
    context: ActiveSyncContext,
    opts?: { triggerImmediateSync?: boolean }
  ): void {
    const prev = this.activeContext
    this.activeContext = context

    if (!opts?.triggerImmediateSync) return

    if (context.activeNav === 'project' && context.projectId) {
      if (shouldRunOnDemandProjectSync(this.lastProjectSyncedAt.get(context.projectId), Date.now())) {
        void this.syncProject(context.projectId)
      }
    } else if (context.activeNav === 'pull_requests' && prev.activeNav !== 'pull_requests') {
      void this.syncPullRequests(null)
    } else if (context.activeNav !== 'project' && prev.activeNav !== context.activeNav) {
      void this.syncScheduled({ reason: 'nav_switch' })
    }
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

  private async withToken<T>(login: string, fn: (token: string) => Promise<T>): Promise<T> {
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

  async initAccounts(): Promise<void> {
    const ghAccounts = await discoverGhAccounts()
    for (const acc of ghAccounts) {
      this.db.upsertAccount({
        login: acc.login,
        source: 'gh'
      })
    }

    const allAccounts = this.db.listAccounts()
    await Promise.all(
      allAccounts.map(async (acc) => {
        if (!acc.enabled) return
        try {
          const viewer = await this.withToken(acc.login, (token) => fetchViewer(token))
          this.db.upsertAccount({
            login: viewer.login,
            nodeId: viewer.id,
            avatarUrl: viewer.avatarUrl,
            source: acc.source
          })
          this.db.setAccountSyncState(acc.login, null, null)
        } catch (err) {
          this.recordSyncError(acc.login, err)
        }
      })
    )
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
    await this.syncAll()
  }

  async syncAll(): Promise<void> {
    if (this.fullSyncInFlight) return this.fullSyncInFlight
    this.rateLimitBackoffUntil.clear()
    this.lastScheduledSyncAt = Date.now()

    this.fullSyncInFlight = this.runTracked(async () => {
      await this.flushOutbox()
      const accounts = this.db.listAccounts().filter((a) => a.enabled)
      await Promise.all(
        accounts.map((acc) =>
          this.probeAccountMetadata(acc.login, acc.nodeId, {
            forceAll: true,
            forceRepos: true
          })
        )
      )
    }).finally(() => {
      this.fullSyncInFlight = null
    })

    return this.fullSyncInFlight
  }

  async syncStartup(): Promise<void> {
    this.lastScheduledSyncAt = Date.now()
    await this.runTracked(async () => {
      await this.flushOutbox()
      const accounts = this.db.listAccounts().filter((a) => a.enabled)
      await Promise.all(
        accounts.map((acc) =>
          this.probeAccountMetadata(acc.login, acc.nodeId, {
            includeUncached: true,
            forceRepos: true
          })
        )
      )
    })
  }

  async syncScheduled(opts?: { reason?: 'timer' | 'focus' | 'nav_switch' }): Promise<void> {
    const reason = opts?.reason ?? 'timer'
    const now = Date.now()
    if (reason === 'focus' && !shouldRunFocusSync(this.lastScheduledSyncAt, now)) {
      return
    }
    this.lastScheduledSyncAt = now

    await this.runTracked(async () => {
      await this.flushOutbox()
      const accounts = this.db.listAccounts().filter((a) => a.enabled)

      if (this.activeContext.activeNav === 'project' && this.activeContext.projectId) {
        const activeProjectId = this.activeContext.projectId
        await this.syncProjectInternal(activeProjectId, { skipFlush: true })

        await Promise.all(
          accounts.map(async (acc) => {
            if (this.isAccountBackedOff(acc.login)) return
            const lastProbe = this.lastMetadataProbeAt.get(acc.login) ?? 0
            if (Date.now() - lastProbe >= METADATA_PROBE_INTERVAL_MS) {
              await this.probeAccountMetadata(acc.login, acc.nodeId, {
                skipActiveProjectId: activeProjectId
              })
            }
          })
        )
        return
      }

      const inProgressIds = this.getInProgressProjectIds()
      const cachedProjects = this.db.listProjects()

      await Promise.all(
        accounts.map(async (acc) => {
          if (this.isAccountBackedOff(acc.login)) return
          const lastProbe = this.lastMetadataProbeAt.get(acc.login) ?? 0
          if (reason === 'nav_switch' || Date.now() - lastProbe >= 30_000) {
            await this.probeAccountMetadata(acc.login, acc.nodeId, {})
          } else {
            const activeForAccount = cachedProjects
              .filter(
                (p) => p.accountLogin === acc.login && !p.closed && inProgressIds.has(p.id)
              )
              .map((p) => p.id)
            for (const pid of activeForAccount) {
              if (this.isAccountBackedOff(acc.login)) break
              await this.syncProjectInternal(pid, { skipFlush: true })
            }
          }
        })
      )
    })
  }

  private async probeAccountMetadata(
    login: string,
    existingNodeId: string,
    opts: {
      forceAll?: boolean
      includeUncached?: boolean
      forceRepos?: boolean
      skipActiveProjectId?: string | null
    }
  ): Promise<void> {
    if (!opts.forceAll && this.isAccountBackedOff(login)) return

    const cachedProjectsById = new Map(
      this.db
        .listProjects()
        .filter((p) => p.accountLogin === login)
        .map((p) => [p.id, { updatedAt: p.updatedAt, itemCount: p.itemCount }])
    )

    try {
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

        const projects = await fetchViewerProjects(token)
        const now = Date.now()
        if (
          opts.forceRepos ||
          now - (this.lastRepoSyncAt.get(login) ?? 0) >= REPO_REFRESH_INTERVAL_MS
        ) {
          const repos = await fetchViewerRepos(token, login)
          this.db.replaceAccountRepos(login, repos)
          this.lastRepoSyncAt.set(login, Date.now())
        }

        this.db.replaceAccountProjects(login, projects)
        this.lastMetadataProbeAt.set(login, Date.now())

        const selectedIds = selectProjectsToRefreshAfterProbe({
          incomingProjects: projects,
          cachedProjectsById,
          activeContext: this.activeContext,
          inProgressProjectIds: this.getInProgressProjectIds(),
          forceAll: opts.forceAll,
          includeUncached: opts.includeUncached
        })

        const selectedSet = new Set(selectedIds)
        const extraDirtyIds: string[] = []
        for (const p of projects) {
          if (this.dirtyProjectIds.has(p.id) && !selectedSet.has(p.id)) {
            selectedSet.add(p.id)
            extraDirtyIds.push(p.id)
          }
        }
        const projectOrder = new Map(projects.map((p) => [p.id, p]))
        const targetIds = [...selectedIds, ...extraDirtyIds].sort((a, b) => {
          const aActive = this.activeContext.projectId === a ? 0 : 1
          const bActive = this.activeContext.projectId === b ? 0 : 1
          if (aActive !== bActive) return aActive - bActive
          const aClosed = projectOrder.get(a)?.closed ? 1 : 0
          const bClosed = projectOrder.get(b)?.closed ? 1 : 0
          return aClosed - bClosed
        })

        let anyFailed = false
        for (const pid of targetIds) {
          if (opts.skipActiveProjectId && pid === opts.skipActiveProjectId) continue
          if (!opts.forceAll && this.isAccountBackedOff(login)) break
          const ok = await this.syncProjectInternal(pid, {
            skipFlush: true,
            force: opts.forceAll
          })
          if (!ok) anyFailed = true
        }

        if (!anyFailed && !this.isAccountBackedOff(login)) {
          this.db.setAccountSyncState(login, new Date().toISOString(), null)
        }
      })
    } catch (err) {
      this.recordSyncError(login, err)
    }
  }

  async syncProject(
    projectId: string,
    opts?: { skipFlush?: boolean; force?: boolean }
  ): Promise<void> {
    await this.syncProjectInternal(projectId, opts)
  }

  private async syncProjectInternal(
    projectId: string,
    opts?: { skipFlush?: boolean; force?: boolean }
  ): Promise<boolean> {
    const existing = this.inFlightProjectSyncs.get(projectId)
    if (existing) {
      await existing
      return !this.isAccountBackedOff(
        this.db.listProjects().find((p) => p.id === projectId)?.accountLogin ?? ''
      )
    }

    const project = this.db.listProjects().find((p) => p.id === projectId)
    if (!project) return true

    const account = this.db.listAccounts().find((a) => a.login === project.accountLogin)
    if (account && !account.enabled) return true

    if (!opts?.force && this.isAccountBackedOff(project.accountLogin)) {
      return false
    }

    let succeeded = false
    const promise = this.runTracked(async () => {
      try {
        if (!opts?.skipFlush) {
          await this.flushOutbox()
        }
        await this.withToken(project.accountLogin, async (token) => {
          const items = await fetchProjectItems(
            token,
            project.accountLogin,
            project.id,
            project.statusFieldId,
            project.priorityFieldId
          )
          this.db.replaceProjectIssues(project.id, items)
          try {
            syncWorktreeLocksForIssues(this.db, items)
          } catch {
            // non-fatal: local git worktree lock sync must not fail project sync
          }

          const repoNames = new Set<string>()
          if (project.defaultRepoNameWithOwner) {
            repoNames.add(project.defaultRepoNameWithOwner)
          }
          for (const item of items) {
            if (item.repoNameWithOwner) {
              repoNames.add(item.repoNameWithOwner)
            }
          }
          const reposToRefresh = Array.from(repoNames).slice(0, 4)
          for (const repoName of reposToRefresh) {
            const cacheKey = `${project.accountLogin}:${repoName.toLowerCase()}`
            const lastPrAt = this.lastRepoPrSyncedAt.get(cacheKey) ?? 0
            if (!opts?.force && Date.now() - lastPrAt < REPO_PR_REFRESH_INTERVAL_MS) {
              continue
            }
            try {
              const prs = await fetchRepoPullRequests(token, project.accountLogin, repoName)
              this.db.replaceRepoPullRequests(project.accountLogin, repoName, prs)
              this.lastRepoPrSyncedAt.set(cacheKey, Date.now())
            } catch {
              // non-fatal: PR listing failure must not abort project sync
            }
          }
        })
        this.dirtyProjectIds.delete(projectId)
        this.lastProjectSyncedAt.set(project.id, Date.now())
        this.db.setAccountSyncState(project.accountLogin, new Date().toISOString(), null)
        succeeded = true
      } catch (err) {
        this.dirtyProjectIds.add(projectId)
        this.recordSyncError(project.accountLogin, err)
        succeeded = false
      }
    }).finally(() => {
      this.inFlightProjectSyncs.delete(projectId)
    })

    this.inFlightProjectSyncs.set(projectId, promise)
    await promise
    return succeeded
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

  async syncPullRequests(projectId?: string | null): Promise<void> {
    await this.runTracked(async () => {
      const targetRepos = new Map<string, { accountLogin: string; repoName: string }>()
      const projects = this.db.listProjects().filter((p) => !p.closed)
      const scopedProjects = projectId ? projects.filter((p) => p.id === projectId) : projects
      const issues = this.db.listIssues()

      for (const proj of scopedProjects) {
        if (proj.defaultRepoNameWithOwner) {
          const key = `${proj.accountLogin}:${proj.defaultRepoNameWithOwner.toLowerCase()}`
          targetRepos.set(key, {
            accountLogin: proj.accountLogin,
            repoName: proj.defaultRepoNameWithOwner
          })
        }
      }
      for (const issue of issues) {
        if (projectId && issue.projectId !== projectId) continue
        if (!issue.repoNameWithOwner) continue
        const key = `${issue.accountLogin}:${issue.repoNameWithOwner.toLowerCase()}`
        if (!targetRepos.has(key)) {
          targetRepos.set(key, {
            accountLogin: issue.accountLogin,
            repoName: issue.repoNameWithOwner
          })
        }
      }

      for (const [cacheKey, entry] of targetRepos.entries()) {
        if (this.isAccountBackedOff(entry.accountLogin)) continue
        try {
          await this.withToken(entry.accountLogin, async (token) => {
            const prs = await fetchRepoPullRequests(token, entry.accountLogin, entry.repoName)
            this.db.replaceRepoPullRequests(entry.accountLogin, entry.repoName, prs)
            this.lastRepoPrSyncedAt.set(cacheKey, Date.now())
          })
        } catch (err) {
          this.recordSyncError(entry.accountLogin, err)
        }
      }
    })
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
      await this.syncPullRequests(input.projectId).catch(() => {})
      throw error
    }

    this.db.updatePullRequestState(input.pullRequestId, {
      state: 'MERGED',
      isDraft: false,
      mergedAt: mergeRes.mergedAt
    })

    const cachedPr = this.db.listPullRequests().find((p) => p.id === input.pullRequestId)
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

    if (cachedPr?.repoNameWithOwner) {
      const cacheKey = `${input.accountLogin}:${cachedPr.repoNameWithOwner.toLowerCase()}`
      void this.withToken(input.accountLogin, async (token) => {
        const prs = await fetchRepoPullRequests(token, input.accountLogin, cachedPr.repoNameWithOwner)
        this.db.replaceRepoPullRequests(input.accountLogin, cachedPr.repoNameWithOwner, prs)
        this.lastRepoPrSyncedAt.set(cacheKey, Date.now())
        this.emitSnapshot()
      }).catch(() => {})
    }
    if (input.projectId) {
      void this.syncProject(input.projectId)
    }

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
    this.db.enqueueOutbox(issue.accountLogin, 'update_priority', {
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
    this.db.enqueueOutbox(issue.accountLogin, 'update_assignees', {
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
    this.db.enqueueOutbox(issue.accountLogin, 'update_issue_content', {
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
    this.db.enqueueOutbox(accountLogin, 'add_comment', {
      tempId,
      issueId,
      body
    })

    this.emitSnapshot()
    void this.flushOutboxAndEmit()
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

  private async flushOutboxAndEmit(): Promise<void> {
    await this.flushOutbox()
    this.emitSnapshot()
  }

  async flushOutbox(): Promise<void> {
    const items = this.db.listOutbox()
    for (const op of items) {
      try {
        const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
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
            if (issueId.startsWith('temp-')) {
              throw new Error('Waiting for issue creation to sync')
            }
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
            if (parentIssueId && parentIssueId.startsWith('temp-')) {
              throw new Error('Waiting for parent issue creation to sync')
            }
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
            this.db.finalizeCreatedIssue(payload.tempProjectItemId as string, {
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
            if (issueId.startsWith('temp-')) {
              throw new Error('Waiting for issue creation to sync')
            }
            const real = await addIssueComment(token, issueId, payload.body as string)
            this.db.finalizeCreatedComment(payload.tempId as string, real)
          }
        })
        this.db.removeOutbox(op.id)
      } catch (err) {
        this.db.markOutboxFailed(op.id, err instanceof Error ? err.message : String(err))
      }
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
  if (db.getAppSettings().autoCleanupWorktrees) {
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
  }
  return { activity, cleanedNumbers: [...cleanedNumbers] }
}
