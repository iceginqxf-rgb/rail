export type AccountSource = 'gh' | 'pat'

export interface GitHubAccount {
  login: string
  nodeId: string
  avatarUrl: string
  source: AccountSource
  enabled: boolean
  templateProjectId: string | null
  lastSyncAt: string | null
  syncError: string | null
}

export interface ProjectFieldOption {
  id: string
  name: string
  color?: string | null
  description?: string | null
}

export interface ProjectField {
  id: string
  projectId: string
  name: string
  dataType: string
  options: ProjectFieldOption[]
}

export interface RailProject {
  id: string
  accountLogin: string
  number: number
  title: string
  shortDescription: string
  url: string
  closed: boolean
  defaultRepoId: string | null
  defaultRepoNameWithOwner: string | null
  statusFieldId: string | null
  priorityFieldId: string | null
  updatedAt: string
  itemCount: number
  /** When Rail last read this board successfully. */
  syncedAt: string | null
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
  preferredTerminal?: DispatchTerminalId | null
  autoCleanupWorktrees?: boolean
}

export interface GhShimStatus {
  supported: boolean
  installed: boolean
  upToDate: boolean
  shimPath: string
  realGhPath: string | null
  shellConfigured: boolean
  configuredFiles: string[]
  error?: string
}

export interface RailSkillTargetStatus {
  id: string
  label: string
  path: string
  linked: boolean
  managed: boolean
}

export interface RailSkillStatus {
  supported: boolean
  bundledAvailable: boolean
  installed: boolean
  upToDate: boolean
  canonicalPath: string
  targets: RailSkillTargetStatus[]
  error?: string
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
  projectId?: string | null
  issueId?: string | null
  pullRequestId: string
  mergeMethod: PullRequestMergeMethod
  expectedHeadOid: string
}

export interface MarkPullRequestReadyInput {
  accountLogin: string
  pullRequestId: string
  issueId?: string | null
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

export interface RepoSummary {
  id: string
  accountLogin: string
  nameWithOwner: string
  isPrivate: boolean
  updatedAt?: string
}

export interface LocalBoard {
  accountLogin?: string
  id: string
  number: number
  repo: string
  owner?: string
}

export interface ProjectDirectory {
  initialized: boolean
  description?: string
  binding?: LocalBoard
  root: string
  name: string
  repo: string | null
}

export interface ProjectChoice {
  id: string
  title: string
  number: number
  url: string
  field?: { id: string }
}

export interface RepositoryProjects {
  projectOwnerId: string | null
  repo: RepoSummary
  boards: ProjectChoice[]
}

export interface PathRecovery {
  bindingConflict?: boolean
  path: string
  name: string
  repo?: string
  board?: LocalBoard
  candidates: string[]
}

export interface CreateProjectInput {
  workspaceRoot: string
  accountLogin: string
  title: string
  description?: string
  repo: string
  newRepoName?: string
  boardId?: string
  useTemplate: boolean
  installSyncWorkflow: boolean
}

export interface ProjectResult {
  projectId: string
  url: string
  workflowFailed?: boolean
  setupFailed?: boolean
}

export interface ProjectWorkflowSyncStatus {
  repoNameWithOwner: string
  hasWorkflow: boolean
  workflowUpToDate: boolean
  hasSecret: boolean
  configuredProjectNumber: number | null
  configuredProjectOwner: string | null
  projectNumberMatches: boolean
  ready: boolean
  error?: string
}

export interface SetupWorkflowSyncInput {
  projectId: string
  customSecretToken?: string
}

export interface CreateIssueInput {
  projectId: string
  accountLogin: string
  repoId: string
  repoNameWithOwner: string
  title: string
  body?: string
  parentIssueId?: string | null
  statusOptionId?: string | null
  statusName?: string
  priorityOptionId?: string | null
  priorityName?: string | null
}

export interface UpdateIssueContentInput {
  issueId: string
  projectItemId: string
  title?: string
  body?: string
}

export interface UpdateIssueStatusInput {
  projectId: string
  projectItemId: string
  issueId: string
  statusOptionId: string | null
  statusName: string
}

export interface UpdateIssuePriorityInput {
  projectId: string
  projectItemId: string
  issueId: string
  priorityOptionId: string | null
  priorityName: string | null
}

export interface UpdateIssueAssigneesInput {
  projectId: string
  projectItemId: string
  issueId: string
  assignees: IssueAssignee[]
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
  /** Boards that changed but were left for later, because the quota is nearly used up. */
  boardsSkipped?: number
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
  pendingOutbox: number
  uncertainOutbox: number
  stuckWrites: StuckWrite[]
  accountErrors: Record<string, string>
  /** Accounts GitHub is currently rate limiting, earliest recovery first. */
  rateLimits: AccountRateLimit[]
  /** How freely the view on screen refreshes by itself, given what is left of the hourly quota. */
  budgetTier: BudgetTier
  accountSync: AccountSyncState[]
}

export interface RailSnapshot {
  accounts: GitHubAccount[]
  projects: RailProject[]
  fields: ProjectField[]
  issues: RailIssue[]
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
    favoriteProjectIds: string[]
    preferredAgentCli: DispatchAgentCliId | null
    preferredTerminal: DispatchTerminalId | null
    autoCleanupWorktrees: boolean
  }
}

export interface OutboxRecord {
  id: number
  accountLogin: string
  opType:
    | 'update_status'
    | 'update_priority'
    | 'update_assignees'
    | 'update_issue_content'
    | 'create_issue'
    | 'add_comment'
  payloadJson: string
  createdAt: string
  attempts: number
  lastError: string | null
  /** Epoch milliseconds of the last attempt that did not go through. */
  attemptedAt: number | null
  /**
   * `sending`: a creation is on its way. `uncertain`: GitHub never confirmed whether it was created. `failed`: rejected repeatedly.
   * Neither is sent again without being asked to.
   */
  state: 'pending' | 'sending' | 'uncertain' | 'failed'
}

export interface StuckWrite {
  id: number
  kind: OutboxRecord['opType']
  state: 'uncertain' | 'failed'
  issueNumber: number | null
  issueTitle: string
  error: string | null
}

export type SyncNavMode = 'inbox' | 'local' | 'pull_requests' | 'project'

export interface ActiveSyncContext {
  activeNav: SyncNavMode
  projectId: string | null
}

export interface LocalWorkstreamProject {
  workspaceRoot: string
  name: string
  addedAt: string
  lastOpenedAt: string
}

export type WorkstreamProject = (
  | (LocalWorkstreamProject & { source: 'local' })
  | { workspaceRoot: string; name: string; source: 'github' }
) & {
  known?: boolean
  native?: boolean
  hostBoard?: LocalBoard
  board?: LocalBoard & { path: string }
}

export type GlobalInboxItem = { boardId?: string; workspaceRoot: string; projectName: string } & (
  | ({ kind: 'question' } & import('@rail/core/types').PendingQuestionSet)
  | ({ kind: 'attention' } & import('@rail/core/types').AttentionItem)
)

export interface GlobalInbox {
  totalPending: number
  items: GlobalInboxItem[]
}

export interface WorkstreamUpdate {
  boardId?: string
  workspaceRoot: string
  scope: 'project' | 'global_inbox'
  changedAt: string
}

export interface WorkstreamApi {
  callTool(root: string, name: string, args: Record<string, unknown>, boardId?: string): Promise<import('@rail/ui/bridge/types').UiToolResult>
  getProjectBrief(root: string, boardId?: string): Promise<import('@rail/core/brief').WorkstreamBrief>
  getGlobalInbox(): Promise<GlobalInbox>
  inspectDirectory(path: string): Promise<ProjectDirectory>
  createPrivate(path: string, title: string, description?: string): Promise<WorkstreamProject>
  recoveries(): Promise<PathRecovery[]>
  repair(path: string, replacement: string, repo?: string): Promise<RailSnapshot>
  relocate(input: LocalRelocationInput): Promise<LocalRelocationResult>
  listLocalProjects(): Promise<WorkstreamProject[]>
  addLocalProject(root: string, name?: string): Promise<WorkstreamProject & { source: 'local' }>
  removeLocalProject(root: string): Promise<void>
  watchProject(root: string | null, boardId?: string): Promise<void>
  openLocalPath(root: string, path: string, boardId?: string): Promise<boolean>
  onUpdated(callback: (event: WorkstreamUpdate) => void): () => void
}

// M5.4 Views
export type ProjectViewMode = 'github' | 'private'

export interface LocalIdentity {
  username: string
  platform: string
}

export interface LocalCandidateScanInput {
  name?: string
  repo?: string | null
  currentPath?: string | null
  boardId?: string | null
  boardNumber?: number | null
  boardOwner?: string | null
}

export interface LocalRelocationInput {
  currentPath?: string | null
  replacement: string
  repo?: string | null
  title?: string | null
  board?: LocalBoard | null
}

export interface LocalRelocationResult {
  root: string
  snapshot: RailSnapshot
}
