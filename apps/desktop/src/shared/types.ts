export type AccountSource = 'gh' | 'pat'

export interface GitHubAccount {
  login: string
  nodeId: string
  avatarUrl: string
  source: AccountSource
  enabled: boolean
  lastSyncAt: string | null
  syncError: string | null
}



export interface IssueLabel {
  name: string
  color: string
}

export interface IssueAssignee {
  login: string
  avatarUrl: string
}

export type AgentProviderId =
  | 'amp'
  | 'claude'
  | 'codex'
  | 'cursor'
  | 'devin'
  | 'copilot'
  | 'antigravity'
  | 'gemini'
  | 'opencode'
  | 'windsurf'
  | 'cline'
  | 'roocode'
  | 'kiro'
  | 'trae'
  | 'goose'
  | 'manus'
  | 'hermes'
  | 'factory'
  | 'generic'

export type AgentSessionStatus = 'running' | 'idle' | 'review' | 'done'

export interface AgentSession {
  provider: AgentProviderId
  label: string
  url: string | null
  sessionId?: string | null
  space?: string | null
  status?: AgentSessionStatus | null
  source: 'structured' | 'url' | 'bot' | 'trailer'
}

export type DispatchAgentCliId =
  | 'claude'
  | 'codex'
  | 'droid'
  | 'hermes'
  | 'amp'
  | 'gemini'
  | 'opencode'
  | 'agy'
  | 'devin'

export type DispatchTerminalId = 'ghostty' | 'iterm2' | 'warp' | 'terminal'

export interface DispatchAgentCliInfo {
  id: DispatchAgentCliId
  label: string
  provider: AgentProviderId
  binary: string
  installed: boolean
  binaryPath: string | null
  installCommand: string
  docsUrl: string
}

export interface InstallAgentCliInput {
  agentCli: DispatchAgentCliId
  terminalApp: DispatchTerminalId
}

export interface InstallAgentCliResult {
  ok: boolean
  launcherPath: string
  command: string
  error?: string
}

export interface DispatchTerminalInfo {
  id: DispatchTerminalId
  label: string
  installed: boolean
  appPath: string | null
}

export interface DispatchEnvironment {
  supported: boolean
  worktreesRoot: string
  agents: DispatchAgentCliInfo[]
  terminals: DispatchTerminalInfo[]
}

export interface LocalRepoValidation {
  valid: boolean
  repoRoot: string | null
  remoteUrl: string | null
  defaultBranch: string | null
  remoteMatches: boolean | null
  error?: string
}

export interface IssueWorktreeRecord {
  repoNameWithOwner: string
  issueNumber: number
  issueId: string
  localRepoPath: string
  worktreePath: string
  branchName: string
  agentCli: DispatchAgentCliId
  terminalApp: DispatchTerminalId
  createdAt: string
  lastDispatchedAt: string
  locked?: boolean
  lockReason?: string | null
  blockerReason?: string | null
  nativeLockToken?: string | null
}

export interface WorktreeRuntimeStatus extends IssueWorktreeRecord {
  exists: boolean
  dirtyCount: number
  aheadCount: number | null
  behindCount: number
  baseRef: string | null
  currentBranch: string | null
  locked: boolean
  lockReason: string | null
  manualLocked: boolean
  nativeLocked: boolean
}

export interface WorktreeLockInput {
  repoNameWithOwner: string
  issueNumber: number
  locked: boolean
  reason?: string | null
}

export interface WorktreePreflightResult {
  exists: boolean
  branchName: string | null
  baseRef: string | null
  dirtyCount: number
  aheadCount: number | null
  behindCount: number
  locked: boolean
  nativeLocked: boolean
  lockReason: string | null
  runningSessionsCount: number
}

export interface DispatchIssueInput {
  repoNameWithOwner: string
  issueId: string
  issueNumber: number
  issueTitle: string
  issueUrl: string
  agentCli: DispatchAgentCliId
  terminalApp: DispatchTerminalId
  prompt: string
  baseBranch?: string | null
  confirmedBlockerIds?: string[]
}

export interface DispatchIssueResult {
  ok: boolean
  worktree: WorktreeRuntimeStatus
  reusedWorktree: boolean
  promptCopied: boolean
  launcherPath: string
  error?: string
}

export interface RemoveWorktreeInput {
  repoNameWithOwner: string
  issueNumber: number
  force?: boolean
  deleteBranch?: boolean
}

export interface RemoveWorktreeResult {
  removed: boolean
  needsForce?: boolean
  dirtyCount?: number
  aheadCount?: number
  isLocked?: boolean
  lockReason?: string | null
  deletedBranch?: boolean
  error?: string
}

export interface BatchCleanupWorktreesResult {
  removedCount: number
  skippedCount: number
  removedNumbers: number[]
  skippedReasons: Array<{ repoNameWithOwner: string; issueNumber: number; reason: string }>
}

export interface DispatchPreferencesInput {
  preferredAgentCli?: DispatchAgentCliId | null
}

export interface IssueBlockerRef {
  id: string
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  url: string
  repoNameWithOwner: string
}

export interface RailIssue {
  projectItemId: string
  issueId: string
  projectId: string
  accountLogin: string
  repoId: string
  repoNameWithOwner: string
  number: number
  title: string
  body: string
  url: string
  state: 'OPEN' | 'CLOSED'
  stateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
  statusOptionId: string | null
  statusName: string
  priorityOptionId: string | null
  priorityName: string | null
  parentIssueId: string | null
  subIssuesTotal: number
  subIssuesCompleted: number
  commentsCount: number
  labelsJson: string
  assigneesJson: string
  agentSessionsJson?: string
  blockedByJson?: string
  updatedAt: string
  pendingSync: boolean
  syncOutcome?: 'synced' | 'pending' | 'uncertain' | 'failed'
}

export interface RailComment {
  id: string
  issueId: string
  authorLogin: string
  authorAvatarUrl: string
  body: string
  url: string
  createdAt: string
  updatedAt: string
  agentSessions?: AgentSession[]
}

export interface RailTimelineEvent {
  id: string
  kind:
    | 'created'
    | 'labeled'
    | 'unlabeled'
    | 'assigned'
    | 'unassigned'
    | 'closed'
    | 'reopened'
    | 'cross_referenced'
    | 'referenced_commit'
    | 'renamed'
  actorLogin: string
  actorAvatarUrl: string
  summary: string
  targetLabel?: string
  targetColor?: string
  targetUrl?: string
  targetNumber?: number
  createdAt: string
  agentSessions?: AgentSession[]
}

export type PullRequestMergeMethod = 'MERGE' | 'SQUASH' | 'REBASE'

export interface RailLinkedPR {
  id: string
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
  mergeStateStatus: string | null
  headRefName: string
  headRefOid?: string | null
  baseRefName: string
  additions: number
  deletions: number
  changedFiles: number
  reviewDecision: string | null
  checksState: 'SUCCESS' | 'FAILURE' | 'ERROR' | 'PENDING' | 'EXPECTED' | null
  authorLogin: string
  authorAvatarUrl: string
  mergedAt: string | null
}

export interface PullRequestClosingIssueRef {
  id: string
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  url: string
  repoNameWithOwner: string
}

export interface RailPullRequest extends RailLinkedPR {
  accountLogin: string
  repoNameWithOwner: string
  body: string
  createdAt: string
  updatedAt: string
  closingIssues: PullRequestClosingIssueRef[]
  agentSessions?: AgentSession[]
}

export interface MergePullRequestInput {
  accountLogin: string
  pullRequestId: string
  mergeMethod: PullRequestMergeMethod
  expectedHeadOid: string
}

export interface MarkPullRequestReadyInput {
  accountLogin: string
  pullRequestId: string
}

export interface IssueActivityPayload {
  comments: RailComment[]
  events: RailTimelineEvent[]
  linkedPrs: RailLinkedPR[]
  /** Epoch milliseconds of the last read from GitHub in this session, or null when there was none. */
  readAt: number | null
  /** What became of the read; anything but `refreshed` means this is what Rail already had. */
  result: SyncRefreshResult
}

export interface LinkedIssueSummary {
  owner: string
  repo: string
  number: number
  url: string
  title: string
  state: 'open' | 'closed'
  nodeId?: string
}

export interface LinkedTaskIssueRef {
  owner: string
  repo: string
  number: number
  url: string
}

export interface TaskIssueRow {
  id: string
  title: string
  status: string
  updatedAt: string
  githubIssue?: LinkedTaskIssueRef | null
}

export interface TaskIssueLinkInput {
  workspaceRoot: string
  workstreamId?: string
  taskId: string
  reference: string
}

export interface TaskIssueListInput {
  workspaceRoot: string
  workstreamId?: string
}

export interface TaskIssueLookupInput {
  workspaceRoot: string
  workstreamId?: string
  taskId?: string
  reference: string
}

export interface TaskIssueUnlinkInput {
  workspaceRoot: string
  workstreamId?: string
  taskId: string
}

export interface TaskIssueLinkResult {
  task: TaskIssueRow
  issue: LinkedIssueSummary
}

export interface TaskIssueUnlinkResult {
  task: TaskIssueRow
}

export interface LocalWorkerProfile {
  provider: string | null
  model: string | null
  reasoningEffort: string | null
}

export interface LocalTaskRow {
  id: string
  title: string
  status: string
  priority: string | null
  parentTaskId: string | null
  fields: Record<string, string | number | boolean | string[]>
  notes: string
  stage: string | null
  links: import('@rail/core/types').TaskLink[]
  createdAt: string
  updatedAt: string
}

export interface LocalLedgerRecord {
  progressEstimate: number
  current: string
  history: Array<{ ts: string; text: string }>
  updatedAt: string
}

export interface LocalThreadPost {
  id: string
  threadId: string
  author: string
  text: string
  taskIds: string[]
  createdAt: string
}

export interface LocalProjectData {
  tasks: LocalTaskRow[]
  ledger: LocalLedgerRecord
  threads: LocalThreadPost[]
  profile: LocalWorkerProfile | null
}

export interface LocalProjectDataInput {
  workspaceRoot: string
  workstreamId?: string
}

export interface CreateLocalMilestoneInput {
  workspaceRoot: string
  workstreamId?: string
  title: string
  notes?: string
  targetDate?: string
  priority?: import('@rail/core/types').TaskPriority
}

export interface CreateLocalTaskInput {
  workspaceRoot: string
  workstreamId?: string
  title: string
  parentTaskId?: string | null
  notes?: string
  priority?: import('@rail/core/types').TaskPriority
  status?: import('@rail/core/types').TaskStatus
}

export interface UpdateLocalTaskInput {
  workspaceRoot: string
  workstreamId?: string
  taskId: string
  title?: string
  status?: import('@rail/core/types').TaskStatus
  priority?: import('@rail/core/types').TaskPriority
  notes?: string
  targetDate?: string | null
  milestone?: boolean
  parentTaskId?: string | null
}

export interface SetTaskParentInput {
  workspaceRoot: string
  workstreamId?: string
  taskId: string
  parentTaskId: string | null
}

export interface RepoSummary {
  id: string
  accountLogin: string
  nameWithOwner: string
  isPrivate: boolean
  updatedAt?: string
}










export type ThemePreference = 'system' | 'light' | 'dark'
export type FontSizePreference = 'sm' | 'md' | 'lg'

export type DockSide = 'left' | 'right'
export type DockTargetStatus = 'detached' | 'docked' | 'waiting_target' | 'target_hidden'

export interface RunningAppInfo {
  bundleId: string
  name: string
  pid: number
  hasVisibleWindow: boolean
  isActive: boolean
  iconDataUrl: string
}

export interface RunningAppsResponse {
  axTrusted: boolean
  apps: RunningAppInfo[]
}

export interface DockState {
  supported: boolean
  enabled: boolean
  axTrusted: boolean
  targetBundleId: string | null
  targetAppName: string | null
  side: DockSide
  autoFitTarget: boolean
  autoHideWithTarget: boolean
  dockWidth: number
  status: DockTargetStatus
}

export interface DockAttachInput {
  bundleId: string
  appName: string
  side?: DockSide
  autoFitTarget?: boolean
  autoHideWithTarget?: boolean
}

export interface DockOptionsInput {
  side?: DockSide
  autoFitTarget?: boolean
  autoHideWithTarget?: boolean
}

export interface SyncRefreshResult {
  status: 'refreshed' | 'cooldown' | 'rate_limited' | 'error'
  cooldownRemainingSec?: number
  retryAt?: number | null
  failedRepos?: string[]
}

/** Syncing one account from the sidebar. */
export interface AccountSyncState {
  login: string
  syncing: boolean
  /** Epoch milliseconds before which another sync by hand would be turned down, if any. */
  readyAt: number | null
  budgetTier: BudgetTier
}

export interface AccountRateLimit {
  login: string
  /** Epoch milliseconds after which Rail resumes syncing this account. */
  retryAt: number
}

/** What made Rail call GitHub. */
export type ApiUsageSource =
  | 'startup'
  | 'focus'
  | 'nav_switch'
  | 'manual'
  | 'poll'
  | 'resume'
  | 'issue'
  | 'write'
  | 'merge'
  | 'account'
  | 'other'

export interface ApiUsageSourceTotal {
  source: ApiUsageSource
  requests: number
  points: number
}

/** What is left of the hourly quota: over half, 20 to 50 percent, or less. */
export type BudgetTier = 'normal' | 'saving' | 'critical'

/** The account's hourly GraphQL quota, shared by every tool signed in as that user. */
export interface AccountApiQuota {
  limit: number
  used: number
  remaining: number
  /** Epoch milliseconds. */
  resetAt: number
}

export interface AccountApiUsage {
  login: string
  /** Null until GitHub has reported the quota at least once in the current hourly window. */
  quota: AccountApiQuota | null
  /** Points Rail spent since the current window started (or in the last hour when it is unknown). */
  railPoints: number
  railRequests: number
  bySource: ApiUsageSourceTotal[]
}

export interface SyncStatus {
  syncing: boolean
  lastSyncAt: string | null
  accountErrors: Record<string, string>
  /** Accounts GitHub is currently rate limiting, earliest recovery first. */
  rateLimits: AccountRateLimit[]
  /** How freely the view on screen refreshes by itself, given what is left of the hourly quota. */
  budgetTier: BudgetTier
  accountSync: AccountSyncState[]
}

export interface RailSnapshot {
  accounts: GitHubAccount[]
  repos: RepoSummary[]
  repoLocalPaths: Record<string, string>
  worktrees: IssueWorktreeRecord[]
  pullRequests: RailPullRequest[]
  syncStatus: SyncStatus
  settings: {
    alwaysOnTop: boolean
    compactMode: boolean
    theme: ThemePreference
    resolvedTheme: 'light' | 'dark'
    fontSize: FontSizePreference
    preferredAgentCli: DispatchAgentCliId | null
  }
}


export type SyncNavMode = 'inbox' | 'pull_requests' | 'workspace'

export interface LocalWorkstreamProject {
  workspaceRoot: string
  name: string
  addedAt: string
  lastOpenedAt: string
}

export type GlobalInboxItem = { workstreamId?: string; workspaceRoot: string; projectName: string } & (
  | ({ kind: 'question' } & import('@rail/core/types').PendingQuestionSet)
  | ({ kind: 'attention' } & import('@rail/core/types').AttentionItem)
)

export interface GlobalInbox {
  totalPending: number
  items: GlobalInboxItem[]
}

export interface WorkstreamUpdate {
  workspaceRoot: string
  workstreamId?: string
  scope: 'project' | 'global_inbox'
  changedAt: string
}

export interface WorkspaceApi {
  list(): Promise<RailWorkspace[]>
  inspect(path: string): Promise<WorkspaceInspection>
  createOneStep(input: OneStepCreateWorkspaceInput): Promise<OneStepCreateWorkspaceResult>
  adoptWorkstreams(root: string, ids: string[]): Promise<RailWorkspace[]>
  removeWorkstream(root: string, workstreamId: string): Promise<RailWorkspace[]>
  renameWorkspace(root: string, name: string): Promise<RailWorkspace[]>
  renameWorkstream(root: string, workstreamId: string, name: string): Promise<RailWorkspace[]>
  setWorkspaceIdentity(root: string, patch: WorkspaceIdentityPatch): Promise<RailWorkspace[]>
  setWorkstreamIdentity(root: string, workstreamId: string, patch: WorkstreamIdentityPatch): Promise<RailWorkspace[]>
  addRepo(root: string, input: AddWorkspaceRepoInput): Promise<RailWorkspace[]>
  removeRepo(root: string, target: string): Promise<RailWorkspace[]>
  remove(root: string): Promise<RailWorkspace[]>
  relocate(root: string, replacement: string): Promise<WorkspaceRelocationResult>
  relocationCandidates(root: string): Promise<string[]>
}

export interface WorkstreamApi {
  callTool(root: string, name: string, args: Record<string, unknown>, workstreamId?: string): Promise<import('@rail/ui/bridge/types').UiToolResult>
  getProjectBrief(root: string, workstreamId?: string): Promise<import('@rail/core/brief').WorkstreamBrief>
  getLocalProject(root: string, workstreamId?: string): Promise<LocalProjectData>
  createLocalMilestone(input: CreateLocalMilestoneInput): Promise<LocalTaskRow>
  createLocalTask(input: CreateLocalTaskInput): Promise<LocalTaskRow>
  updateLocalTask(input: UpdateLocalTaskInput): Promise<LocalTaskRow>
  setTaskParent(input: SetTaskParentInput): Promise<LocalTaskRow>
  getGlobalInbox(): Promise<GlobalInbox>
  watchProject(root: string | null, workstreamId?: string): Promise<void>
  openLocalPath(root: string, path: string, workstreamId?: string): Promise<boolean>
  onUpdated(callback: (event: WorkstreamUpdate) => void): () => void
}

// M5.4 Views



// ---- Rail 2.0 workspace → workstream model ----

export interface WorkspaceRepoRef {
  id: string
  name: string
  /**
   * Path relative to the workspace root, or absolute for manually linked
   * repositories. Omitted for remote-only links identified by `github`.
   */
  path?: string
  github?: {
    owner: string
    repo: string
    remoteUrl?: string
    accountLogin?: string
    provider?: 'github'
  }
}

export interface WorkspaceWorkstream {
  id: string
  name: string
  description?: string
  /** Built-in icon kit id. */
  icon: string
  /** Built-in 9-color palette id. */
  color: string
  host: string | null
  active: boolean
  archived?: boolean
  totalTasks: number
  completedTasks: number
  incompleteTasks: number
  runningWorkers: number
  createdAt: string
  updatedAt: string
}

export interface RailWorkspace {
  root: string
  name: string
  icon: string
  color: string
  repos: WorkspaceRepoRef[]
  githubRepos: string[]
  workstreams: WorkspaceWorkstream[]
  activeWorkstreamId: string | null
  missing: boolean
  legacy: boolean
  initialized: boolean
  updatedAt: string
}

export interface FoundWorkstream {
  id: string
  name: string
  description?: string
  alreadyShown: boolean
  active: boolean
}

export interface WorkspaceInspection {
  root: string
  name: string
  repos: WorkspaceRepoRef[]
  repoCount: number
  repoDetection: 'none' | 'single' | 'multi'
  initialized: boolean
  legacy: boolean
  existingWorkstreams: FoundWorkstream[]
  suggestedWorkstreamName: string
  isShown: boolean
}

export interface OneStepCreateWorkspaceInput {
  root: string
  /** Optional workspace display name override. */
  name?: string
  /** Selected local repository IDs; omitted means keep all detected repositories. */
  repoIds?: string[]
  /** Remote GitHub repositories linked atomically while creating the workspace. */
  remoteRepos?: AddWorkspaceRepoInput[]
  /** Existing unshown workstreams adopted in one click. */
  adoptWorkstreamIds?: string[]
  /** Name of a new workstream created in this workspace. */
  workstreamName?: string
  workstreamDescription?: string
  activateWorkstreamId?: string
}

export interface OneStepCreateWorkspaceResult {
  workspace: RailWorkspace
  workstream: WorkspaceWorkstream
  workspaces: RailWorkspace[]
}

export interface WorkspaceIdentityPatch {
  icon?: string
  color?: string
}

export interface WorkstreamIdentityPatch {
  icon?: string
  color?: string
}

export interface AddWorkspaceRepoInput {
  path?: string
  name?: string
  id?: string
  github?: {
    owner: string
    repo: string
    remoteUrl?: string
    accountLogin?: string
    provider?: 'github'
  }
}

export interface WorkspaceRelocationResult {
  root: string
  workspaces: RailWorkspace[]
}

export interface PullRequestSyncScope {
  workspaceRoot?: string | null
  workstreamId?: string | null
  repos?: string[]
}
