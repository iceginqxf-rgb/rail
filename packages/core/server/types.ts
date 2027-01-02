import type { CodexServiceTier } from './service-tier.js';
import type { OrchestratorHost } from './host-types.js';
import type { StatusColumn, StatusOption, TaskStatus } from './task-status.js';
export type { CodexServiceTier, StatusOption, TaskStatus };

export type TaskPriority = 'Urgent' | 'High' | 'Medium' | 'Low';

/** Where tasks come from. Only one source is active; records of the other stay on disk, hidden. */
export type TaskSource = 'native' | 'github_project';

export type TaskLink =
  | { session_id: string }
  | { pr_url: string; repo?: string }
  | { issue: { owner: string; repo: string; number: number; url?: string; label?: string } }
  | { document: { path: string; label?: string } }
  | { url: { url: string; label?: string } }
  | { experiment: { path: string; label?: string } };

/** Link shapes older sidebars and adapters already know. */
export type LegacyTaskLink = Exclude<TaskLink, { issue: unknown }>;

/**
 * A repository linked to a workspace. Local repositories carry a checkout
 * `path` (relative to the workspace root or absolute); remote-only links omit
 * `path` and are identified by `github.owner` + `github.repo`.
 */
export interface WorkspaceRepo {
  id: string;
  name: string;
  path?: string;
  github?: {
    owner: string;
    repo: string;
    remoteUrl?: string;
    accountLogin?: string;
    provider?: 'github';
  };
}

/** Metadata for one workstream under `.workstream/streams/<id>/`. */
export interface WorkstreamMeta {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
}

/** Stored in `<workspaceRoot>/.workstream/workstreams.json`. */
export interface WorkspaceManifest {
  schemaVersion: 2;
  name?: string;
  icon?: string;
  color?: string;
  repos: WorkspaceRepo[];
  activeWorkstreamId: string;
  streams: WorkstreamMeta[];
}

export interface WorkstreamSummary extends WorkstreamMeta {
  active: boolean;
  incompleteTasks: number;
  completedTasks: number;
  totalTasks: number;
  orchestratorHost?: OrchestratorHost | null;
  runningWorkers: number;
}

export interface WorkstreamRegistry {
  workspaceRoot: string;
  activeWorkstreamId: string;
  repos: WorkspaceRepo[];
  streams: WorkstreamSummary[];
}

/** Lightweight identity of the active workstream in sidebar snapshots. */
export interface ActiveWorkstreamInfo {
  id: string;
  name: string;
  description?: string;
}

export interface GitHubIssueRef {
  owner: string;
  repo: string;
  number: number;
  url: string;
  nodeId?: string;
  projectItemId?: string;
  lastSyncedAt?: string;
}

export interface TaskRecord {
  id: string; // e.g. TASK-1 or MILE-1
  taskSource: TaskSource;
  title: string;
  notes: string;
  status: TaskStatus;
  githubStatusPending?: boolean;
  /** 自动完成只记录来源，核实看板写入成功后再完成任务。 */
  githubAutoDone?: 'issue' | 'merge';
  /** Automatic same-board recovery may only fill an unset Status. */
  githubStatusRestore?: true;
  /** The legacy timestamp comparison still needs confirmation against the board. */
  githubStatusInferred?: true;
  /** Last confirmed or pending option ID. A same-name replacement cannot inherit it. */
  githubStatusOptionId?: string;
  stage: string | null;
  priority?: TaskPriority;
  parentTaskId?: string | null;
  fields: Record<string, string | number | boolean | string[]>;
  links: TaskLink[];
  linksCompacted?: boolean;
  githubIssue?: GitHubIssueRef | null;
  createdBySessionId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerHistoryEntry {
  ts: string;
  text: string;
}

export interface LedgerRecord {
  progressEstimate: number; // 0-100
  current: string;
  history: LedgerHistoryEntry[];
  updatedAt: string;
}

export interface HandoffCommandRun {
  command: string;
  exitCode: number;
  observation: string;
}

export interface HandoffInteractiveCheck {
  action: string;
  observed: string;
}

export interface HandoffDiscoveredIssue {
  severity: 'blocking' | 'non_blocking' | 'suggestion';
  description: string;
  suggestedFix?: string;
}

export interface HandoffDeviation {
  step: string;
  whatIDidInstead: string;
  why: string;
}

export interface HandoffPayload {
  whatWasImplemented: string;
  whatWasLeftUndone: string;
  verification: {
    commandsRun: HandoffCommandRun[];
    interactiveChecks?: HandoffInteractiveCheck[];
  };
  tests?: {
    added?: Array<{ file: string; cases: Array<{ name: string; verifies: string }> }>;
    updated?: string[];
    coverage?: string;
  };
  discoveredIssues: HandoffDiscoveredIssue[];
  skillFeedback?: {
    followedProcedure: boolean;
    deviations: HandoffDeviation[];
    suggestedChanges?: string;
  };
  salientSummary: string;
}

export interface HandoffRecord {
  workerId: string;
  taskId: string;
  timestamp: string;
  successState: 'success' | 'partial' | 'failure';
  returnToOrchestrator: boolean;
  commitId?: string;
  repoPath?: string;
  validatorsPassed?: boolean;
  handoff: HandoffPayload;
}

export type WorkerProvider = 'codex' | 'droid' | 'pi' | 'claude' | 'antigravity';

export type ReasoningEffort =
  | 'none'
  | 'off'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra'
  | 'persistent';

export type CliAuthStatus = 'authenticated' | 'unauthenticated' | 'unknown';

export type WorkerRole = 'default' | 'implementation' | 'review' | 'research' | 'verification';

export interface WorkerProfileSelection {
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  serviceTier?: CodexServiceTier;
}

export type UiLanguagePreference =
  | 'auto'
  | 'en'
  | 'zh-CN'
  | 'zh-TW'
  | 'ja'
  | 'ko'
  | 'de'
  | 'fr'
  | 'es'
  | 'pt-BR'
  | 'ru';

export type DelegationMode = 'default' | 'balanced' | 'extreme';

export interface WorkerProfilesConfig {
  defaultProfile: WorkerProfileSelection;
  roleOverrides: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection>>;
  autoNotifyOrchestrator: boolean;
  uiLanguage?: UiLanguagePreference;
  /** Absent means 'default'. */
  delegationMode?: DelegationMode;
  updatedAt: string;
}

export type WorkerRunStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'completed'
  | 'failed'
  | 'interrupted';

export type WorkerFailureReason =
  | 'worker_exited_without_handoff'
  | 'process_error'
  | 'cli_not_found'
  | 'interrupted'
  | 'process_exited_unexpectedly'
  | 'invalid_handoff';

export interface WorkerRunMeta {
  workerId: string;
  taskId: string;
  taskSource: TaskSource;
  title: string;
  role: WorkerRole;
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  serviceTier?: CodexServiceTier;
  sessionId?: string | null;
  status: WorkerRunStatus;
  failureReason?: WorkerFailureReason | null;
  pid?: number | null;
  /** Manifest repo id selected for this worker's worktree, or null for a direct workspace run. */
  targetRepo?: string | null;
  worktreePath?: string | null;
  branchName?: string | null;
  /** Commit the worker's branch was forked from. */
  baseCommit?: string | null;
  latestActivity?: string | null;
  exitCode?: number | null;
  handoffPath?: string | null;
  /** Identifies the validated MCP submission even if the CLI overwrites handoffPath. */
  submittedHandoffDigest?: string;
  orchestratorNotified: boolean;
  archived?: boolean;
  directUserTurn?: boolean;
  autoRetryCount?: number;
  nativeSubagentBrief?: string | null;
  createdAt: string;
  updatedAt: string;
  /** 恢复后从本轮起点计算并发区间，首次启动和旧记录沿用 createdAt。 */
  turnStartedAt?: string;
  finishedAt?: string | null;
  /** Runs as a subagent of the host that dispatched it, not as a CLI. */
  native?: boolean;
}

/** Before both hosts could run either way, the one native provider was antigravity. */
export const isNativeWorker = (meta: Pick<WorkerRunMeta, 'provider' | 'native'>): boolean =>
  meta.native ?? meta.provider === 'antigravity';

export const unexpectedInterruption = (w: { status: string; failureReason?: string | null }): boolean =>
  w.status === 'interrupted' && w.failureReason === 'process_exited_unexpectedly';

export const hasWorkerResult = (w: { status: string; failureReason?: string | null }): boolean =>
  w.status === 'completed' || w.status === 'failed' || unexpectedInterruption(w);

export interface AskQuestionItem {
  header: string;
  question: string;
  context: string;
  detailedContext?: string;
  /** Missing original text prevents automatic delivery. */
  compacted?: boolean;
  options: string[];
  multiSelect?: boolean;
  mergeAction?: { optionIndex: number; repo: string; prNumbers: number[] };
}

export type QuestionSetStatus = 'pending' | 'answered' | 'withdrawn' | 'dismissed';

export interface PendingQuestionSet {
  /** Task PR links captured when this card was queued. */
  prUrls?: string[];
  id: string;
  owner: string; // 'orchestrator' or workerId
  threadId?: string | null;
  taskId?: string | null;
  status: QuestionSetStatus;
  questions: AskQuestionItem[];
  answers?: Array<{ header: string; question: string; answer: string | string[]; custom?: boolean }>;
  createdAt: string;
  resolvedAt?: string | null;
}

export interface AttentionItem {
  id: string;
  truncated?: boolean;
  note: string;
  target: string; // document://<path>[#<slug>]
  resolvedPath: string;
  threadId?: string | null;
  taskId?: string | null;
  dismissed: boolean;
  createdAt: string;
}

export interface ThreadPost {
  id: string;
  threadId: string;
  author: 'orchestrator' | 'user' | 'system';
  text: string;
  taskIds: string[];
  attachments?: string[];
  createdAt: string;
}

export type GitHubErrorCode = 'network' | 'auth' | 'not_found' | 'unknown';

export interface GitHubProjectConfig {
  /** Project owner may differ from the repository owner. */
  projectOwner?: string;
  /** Preserve the checkout identity when unbinding without enabling remote sync. */
  previousRepo?: string;
  enabled: boolean;
  owner?: string;
  repo?: string;
  projectNumber?: number;
  projectId?: string;
  projectTitle?: string;
  statusFieldId?: string;
  statusOptions?: Record<string, string>;
  statusColumns?: StatusOption[];
  priorityFieldId?: string;
  priorityOptions?: Partial<Record<TaskPriority, string>>;
  autoSyncOnTaskUpdate: boolean;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  lastErrorCode?: GitHubErrorCode | null;
  lastErrorDetail?: string | null;
  /** True while a GitHub Project sync run is in flight. */
  syncing?: boolean;
}

export interface WorkstreamState {
  description?: string;
  /** Preserve an initialized private workspace even when it has no tasks at binding time. */
  hasNativeSource?: boolean;
  active: boolean;
  title: string;
  workspaceRoot: string;
  workstreamDir: string;
  orchestratorConversationId?: string | null;
  /** The host whose conversation plans and delegates. Unset until one does. */
  orchestratorHost?: OrchestratorHost | null;
  /** true when .workstream/state.json exists on disk; false when inspecting an uninitialized project. */
  initialized?: boolean;
  taskSource: TaskSource;
  githubProject: GitHubProjectConfig;
  createdAt: string;
  updatedAt: string;
}

export interface KnownProjectSummary {
  workspaceRoot: string;
  title: string;
  lastOpenedAt: string;
  taskCount: number;
  runningWorkerCount: number;
}

export type CliInstallState = 'idle' | 'installing' | 'installed' | 'error';

export interface DetectedCliInfo {
  provider: WorkerProvider;
  /** Subagents of the host itself: nothing to install or sign in to. */
  native?: boolean;
  label: string;
  binary: string | null;
  available: boolean;
  path: string | null;
  version?: string | null;
  installCommand?: string | null;
  docsUrl?: string | null;
  installState?: CliInstallState;
  installMessage?: string | null;
  suggestedModels: string[];
  modelOptions?: Array<{
    id: string;
    label: string;
    supportedReasoningEfforts?: string[];
    defaultReasoningEffort?: string;
  }>;
  supportsResume: boolean;
  supportsOutputSchema: boolean;
  notes?: string;
  authStatus?: CliAuthStatus;
  authDetail?: string | null;
  loginCommand?: string | null;
}

export interface SharedFileEntry {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  updatedAt: string;
}

export type TranscriptActionKind = 'create' | 'edit' | 'command' | 'read' | 'search' | 'other';

export interface TranscriptAction {
  id: string;
  kind: TranscriptActionKind;
  toolName: string;
  label: string;
  detail?: string;
  isError?: boolean;
  outputPreview?: string;
  ts?: string;
}

export type TranscriptEntry =
  | {
      type: 'orchestrator_brief';
      host?: OrchestratorHost;
      text: string;
      ts?: string;
    }
  | {
      type: 'user_followup';
      text: string;
      ts?: string;
    }
  | {
      type: 'action_group';
      summary: string;
      counts: {
        created: number;
        edited: number;
        commands: number;
        other: number;
      };
      actions: TranscriptAction[];
      ts?: string;
    }
  | {
      type: 'assistant_message';
      text: string;
      ts?: string;
    }
  | {
      type: 'error';
      text: string;
      ts?: string;
    };

export type TranscriptWorkStep =
  | { kind: 'thinking'; text: string; ts?: string }
  | { kind: 'action'; action: TranscriptAction; ts?: string };

/** One chronological piece of a Worker reply. */
export type TranscriptSegment =
  | { kind: 'activity'; steps: TranscriptWorkStep[]; ts?: string }
  | { kind: 'commentary'; text: string; ts?: string }
  | { kind: 'error'; text: string; ts?: string }
  | { kind: 'conclusion'; text: string; ts?: string };

export type TranscriptRoundStatus = 'completed' | 'failed' | 'interrupted';

export interface ProducedFileRef {
  name: string;
  relativePath: string;
  absPath: string;
  kind: 'created' | 'edited';
  ext: string;
}

export interface TranscriptRound {
  index: number; // 1-based
  prompt: {
    kind: 'orchestrator' | 'user' | 'auto_retry';
    host?: OrchestratorHost;
    /** Empty when the event stream never recorded the brief. */
    text: string;
    ts?: string;
    isSteer?: boolean;
    attempt?: number;
    limit?: number;
  };
  /** Absent on the last round when the events hold no end marker; the worker status decides then. */
  status?: TranscriptRoundStatus;
  endedAt?: string;
  durationMs?: number;
  segments: TranscriptSegment[];
  producedFiles: ProducedFileRef[];
}

export interface WorkerTranscript {
  workerId: string;
  entries: TranscriptEntry[];
  rounds: TranscriptRound[];
  producedFiles: ProducedFileRef[];
  metrics: {
    durationMs?: number;
    numTurns?: number;
    inputTokens?: number;
    outputTokens?: number;
  };
  eventCount: number;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  url: string;
  headRefName: string;
  headRefOid?: string;
  repo: string;
  additions: number;
  deletions: number;
  updatedAt: string;
  ciStatus: 'pass' | 'fail' | 'pending' | 'none';
}

export type WorkspaceBlockedReason = 'non_project_dir';

export interface WorkspaceCapabilities {
  hasGitRepo: boolean;
  /** True when worker worktrees can be created, i.e. a repository with at least one commit. */
  hasGitWorktree: boolean;
  defaultBranch: string | null;
  hasGitHubRemote: boolean;
  githubOrigin?: string;
}

export interface PickerState {
  selectedWorkspaceRoot: string | null;
  bindingVersion: number;
  locked: boolean;
  lockReason: string | null;
  busyCount: number;
  unreviewedCount: number;
  blockingSources: TaskSource[];
}

export type TaskBrief = Pick<TaskRecord, 'id' | 'title' | 'status' | 'priority' | 'parentTaskId' | 'stage' | 'updatedAt'>;

export interface WorkstreamBrief {
  state: Pick<WorkstreamState, 'active' | 'title' | 'workspaceRoot' | 'taskSource' | 'orchestratorHost' | 'orchestratorConversationId'> & {
    initialized: boolean;
    githubProject: Pick<GitHubProjectConfig, 'enabled' | 'owner' | 'repo' | 'projectNumber' | 'projectTitle' | 'syncing'>;
  };
  /** The stream this brief was opened for. */
  workstream?: Pick<WorkstreamMeta, 'id' | 'name' | 'description'> & { active?: boolean };
  /** Other streams in the same workspace, present only when there is more than one. */
  otherWorkstreams?: Array<Pick<WorkstreamMeta, 'id' | 'name' | 'description'>>;
  host: OrchestratorHost;
  workspaceBlockedReason?: WorkspaceBlockedReason;
  pickerState?: PickerState;
  ledger: Omit<LedgerRecord, 'history'> & { recentHistory: LedgerHistoryEntry[] };
  board: {
    countsByStatus: Record<string, number>;
    totalTasks: number;
    activeTasksTotal: number;
    doneTasksTotal: number;
    columns: StatusColumn[];
    columnsTruncated?: boolean;
  };
  activeTasks: TaskBrief[];
  activeTasksTruncated: boolean;
  workers: {
    running: number;
    pending: number;
    waiting: number;
    unreviewed: number;
    total: number;
    active: Pick<WorkerRunMeta, 'workerId' | 'taskId' | 'status' | 'role' | 'provider'>[];
    truncated?: boolean;
  };
  pendingQuestionsTotal: number;
  attentionItemsTotal: number;
  knownProjects?: Pick<KnownProjectSummary, 'workspaceRoot' | 'title'>[];
}

export interface WorkstreamSnapshot {
  /** The active workstream, for the sidebar header and switcher. */
  workstream?: ActiveWorkstreamInfo;
  /** All workstreams in the current workspace, with task and worker counts. */
  workstreams?: WorkstreamSummary[];
  /** Unified repository list of the workspace (0..N). */
  workspaceRepos?: WorkspaceRepo[];
  pickerState?: PickerState;
  /** The host this server runs in. */
  host?: OrchestratorHost;
  state: WorkstreamState;
  tasks: Array<Omit<TaskRecord, 'links'> & { links: LegacyTaskLink[]; planPath?: string }>;
  tasksTotal?: number;
  waitingTaskIds: string[];
  ledger: LedgerRecord;
  workers: WorkerRunMeta[];
  workersTotal?: number;
  handoffs: Record<string, HandoffRecord>;
  pendingQuestions: PendingQuestionSet[];
  /** Number of pending sets before snapshot compaction, excluding resolved sets. */
  pendingQuestionsTotal?: number;
  attentionItems: AttentionItem[];
  attentionItemsTotal?: number;
  threads: ThreadPost[];
  sharedFiles: SharedFileEntry[];
  profiles: WorkerProfilesConfig;
  detectedClis: DetectedCliInfo[];
  knownProjects?: KnownProjectSummary[];
  /** Absent when no project is bound. */
  capabilities?: WorkspaceCapabilities;
  /** Shared active-context discovery needs explicit confirmation before editing project settings. */
  requiresProjectConfirmation?: boolean;
  /** Set when the requested directory can never host a project; state.workspaceRoot is then ''. */
  workspaceBlockedReason?: WorkspaceBlockedReason;
  systemLocale?: string;
}
