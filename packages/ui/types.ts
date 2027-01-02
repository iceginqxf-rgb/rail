import type { CodexServiceTier } from '../core/server/service-tier.js';
import type { HostBrand, OrchestratorHost } from '../core/server/host-types.js';
import type { StatusOption, TaskStatus } from '../core/server/task-status.js';
export type { CodexServiceTier, StatusOption, TaskStatus };
export type WorkerProvider = 'codex' | 'droid' | 'pi' | 'claude' | 'antigravity';
export type AgentBrand = WorkerProvider | HostBrand;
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

export type DelegationMode = 'default' | 'balanced' | 'extreme';

export type TaskSource = 'native' | 'github_project';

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

export interface WorkerProfileSelection {
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  serviceTier?: CodexServiceTier;
}

/** Saved remote-sidebar identity, as referenced by task links and workspace repos. */
export interface WorkspaceRepo {
  id: string;
  name: string;
  /** Omitted for remote-only GitHub links that have no local checkout. */
  path?: string;
  github?: {
    owner: string;
    repo: string;
    remoteUrl?: string;
    accountLogin?: string;
    provider?: 'github';
  };
}

export interface ActiveWorkstreamInfo {
  id: string;
  name: string;
  description?: string;
}

export interface WorkstreamSummary extends ActiveWorkstreamInfo {
  createdAt: string;
  updatedAt: string;
  archived?: boolean;
  active: boolean;
  incompleteTasks: number;
  completedTasks: number;
  totalTasks: number;
  orchestratorHost?: OrchestratorHost | null;
  runningWorkers: number;
}

export interface TaskRecord {
  planPath?: string;
  id: string;
  title: string;
  notes: string;
  taskSource?: TaskSource;
  status: TaskStatus;
  githubStatusPending?: boolean;
  githubStatusOptionId?: string;
  stage: string | null;
  priority?: 'Urgent' | 'High' | 'Medium' | 'Low';
  parentTaskId?: string | null;
  fields?: Record<string, string | number | boolean | string[]>;
  links: Array<
    | { session_id: string }
    | { pr_url: string; repo?: string }
    | { issue: { owner: string; repo: string; number: number; url?: string; label?: string } }
    | { document: { path: string; label?: string } }
    | { url: { url: string; label?: string } }
    | { experiment: { path: string; label?: string } }
  >;
  linksCompacted?: boolean;
  githubIssue?: {
    owner: string;
    repo: string;
    number: number;
    url: string;
    nodeId?: string;
    projectItemId?: string;
    lastSyncedAt?: string;
  } | null;
  createdBySessionId?: string | null;
  createdAt?: string;
  updatedAt: string;
}

export interface WorkerRunMeta {
  workerId: string;
  taskId: string;
  title: string;
  role: WorkerRole;
  provider: WorkerProvider;
  model: string;
  reasoningEffort: ReasoningEffort;
  serviceTier?: CodexServiceTier;
  sessionId?: string | null;
  branchName?: string | null;
  status: 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'interrupted';
  failureReason?: string | null;
  latestActivity?: string | null;
  orchestratorNotified: boolean;
  archived?: boolean;
  createdAt: string;
  updatedAt?: string;
  /** 恢复后从本轮起点计算并发区间，首次启动和旧记录沿用 createdAt。 */
  turnStartedAt?: string;
  finishedAt?: string | null;
  autoRetryCount?: number;
}

export interface WorkspaceCapabilities {
  hasGitRepo: boolean;
  hasGitWorktree: boolean;
  defaultBranch: string | null;
  hasGitHubRemote: boolean;
  githubOrigin?: string;
}

export interface MergeAndVerifyResult {
  ok: boolean;
  /** Rejected before recording any answers. The card needs a fresh decision. */
  staleApproval?: boolean;
  mode?: 'pr' | 'local_merge' | 'accept';
  baseBranch?: string | null;
  mergedBranches?: string[];
  mergedPrs: number[];
  cleanedTaskIds: string[];
  headCommit?: string | null;
  verifyResults: Array<{ command: string; exitCode: number; summary: string }>;
  needsPluginReload?: boolean;
  error?: string | null;
}

export interface HandoffRecord {
  workerId: string;
  taskId: string;
  timestamp: string;
  successState: 'success' | 'partial' | 'failure';
  returnToOrchestrator: boolean;
  handoff: {
    whatWasImplemented: string;
    whatWasLeftUndone: string;
    verification: {
      commandsRun: Array<{ command: string; exitCode: number; observation: string }>;
    };
    discoveredIssues: Array<{
      severity: 'blocking' | 'non_blocking' | 'suggestion';
      description: string;
      suggestedFix?: string;
    }>;
    salientSummary: string;
  };
}

export interface PendingQuestionSet {
  /** Task PR links captured when this card was queued. */
  prUrls?: string[];
  id: string;
  owner: string;
  threadId?: string | null;
  taskId?: string | null;
  status: 'pending' | 'answered' | 'withdrawn' | 'dismissed';
  questions: Array<{
    header: string;
    question: string;
    context: string;
    detailedContext?: string;
    /** Missing original text prevents automatic delivery. */
    compacted?: boolean;
    options: string[];
    multiSelect?: boolean;
    mergeAction?: { optionIndex: number; repo: string; prNumbers: number[] };
  }>;
  createdAt: string;
}

export interface AttentionItem {
  id: string;
  truncated?: boolean;
  note: string;
  target: string;
  resolvedPath: string;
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
  createdAt: string;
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
  | { type: 'orchestrator_brief'; host?: OrchestratorHost; text: string; ts?: string }
  | { type: 'user_followup'; text: string; ts?: string }
  | {
      type: 'action_group';
      summary: string;
      counts: { created: number; edited: number; commands: number; other: number };
      actions: TranscriptAction[];
      ts?: string;
    }
  | { type: 'assistant_message'; text: string; ts?: string }
  | { type: 'error'; text: string; ts?: string };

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

export type MergeMethodUi = 'squash' | 'merge' | 'rebase';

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

export type BuiltinTabKey = 'tasks' | 'agents' | 'prs' | 'files' | 'inbox' | 'settings';

export type DynamicTab =
  | { id: BuiltinTabKey; kind: 'builtin'; title: string }
  | { id: string; kind: 'agent_session'; workerId: string; title: string; workstreamId?: string };

export type CliInstallState = 'idle' | 'installing' | 'installed' | 'error';

export interface DetectedCliInfo {
  provider: WorkerProvider;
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

export interface KnownProjectSummary {
  workspaceRoot: string;
  title: string;
  lastOpenedAt: string;
  taskCount: number;
  runningWorkerCount: number;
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

export interface WorkstreamSnapshot {
  /** Active workstream identity for the sidebar header and switcher. */
  workstream?: ActiveWorkstreamInfo;
  /** All workstreams in the current workspace. */
  workstreams?: WorkstreamSummary[];
  /** Unified repository list of the workspace (0..N). */
  workspaceRepos?: WorkspaceRepo[];
  pickerState?: PickerState;
  /** Shared active-context discovery needs explicit confirmation before editing project settings. */
  requiresProjectConfirmation?: boolean;
  workspaceBlockedReason?: 'non_project_dir';
  /** The host this sidebar runs in. */
  host?: OrchestratorHost;
  /** The language of the machine, sent only to Claude Code, where the sidebar cannot read it. */
  systemLocale?: string;
  state: {
    active: boolean;
    title: string;
    workspaceRoot: string;
    workstreamDir: string;
    orchestratorConversationId?: string | null;
    orchestratorHost?: OrchestratorHost | null;
    initialized?: boolean;
    taskSource: TaskSource;
    githubProject: {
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
      priorityOptions?: Record<string, string>;
      autoSyncOnTaskUpdate: boolean;
      lastSyncedAt?: string | null;
      lastError?: string | null;
      lastErrorCode?: 'network' | 'auth' | 'not_found' | 'unknown' | null;
      lastErrorDetail?: string | null;
      syncing?: boolean;
    };
  };
  tasks: TaskRecord[];
  waitingTaskIds: string[];
  ledger: {
    progressEstimate: number;
    current: string;
    history: Array<{ ts: string; text: string }>;
    updatedAt: string;
  };
  workers: WorkerRunMeta[];
  handoffs: Record<string, HandoffRecord>;
  pendingQuestions: PendingQuestionSet[];
  attentionItems: AttentionItem[];
  attentionItemsTotal?: number;
  threads: ThreadPost[];
  sharedFiles: SharedFileEntry[];
  profiles: {
    defaultProfile: WorkerProfileSelection;
    roleOverrides: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection>>;
    autoNotifyOrchestrator: boolean;
    uiLanguage?: UiLanguagePreference;
    delegationMode?: DelegationMode;
    updatedAt: string;
  };
  detectedClis: DetectedCliInfo[];
  knownProjects?: KnownProjectSummary[];
  capabilities?: WorkspaceCapabilities;
}
