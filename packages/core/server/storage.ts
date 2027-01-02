import { lockFileSync } from './file-lock.js';
import { reconcileWorkers } from './workers/worker-owner.js';
import { hasWorkerResult } from './types.js';
import { z } from 'zod';
import { normalizeQuestionAnswers } from './question-answers.js';
import {
  DelegationModeSchema, RoleOverrideKeySchema, UiLanguagePreferenceSchema, WorkerProfileSelectionSchema,
} from './schemas.js';
import { isCurrentStatus, isStandardStatus, projectStatus, statusColumns, statusIndex } from './task-status.js';
import { withStateLock } from './state-lock.js';
import { issueTaskId, taskLabel } from './task-label.js';
import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getHostDescriptor } from './host-types.js';
import { DATA_DIR, HOST_DESCRIPTOR, isDisallowedWorkspaceRoot, isTemporaryWorkspacePath, pluginDataDir } from './data-dir.js';
import { defaultExternalProfile } from './workers/adapters.js';
import {
  DEFAULT_STREAM_ID,
  detectWorkspaceRepos,
  generateStreamId,
  matchStream,
  readWorkspaceManifest,
  requireStream,
  resolveStreamStatePath,
  streamDirFor,
  upgradeFlatLayoutToMultiStream,
  validateWorkstreamName,
  workspaceDataDir,
  writeWorkspaceManifest,
} from './workstreams.js';
import type {
  AttentionItem,
  GitHubIssueRef,
  AskQuestionItem,
  DelegationMode,
  GitHubProjectConfig,
  HandoffRecord,
  KnownProjectSummary,
  LedgerRecord,
  PendingQuestionSet,
  SharedFileEntry,
  TaskLink,
  TaskPriority,
  TaskRecord,
  TaskSource,
  TaskStatus,
  ThreadPost,
  UiLanguagePreference,
  WorkerProfileSelection,
  WorkerProfilesConfig,
  WorkerRole,
  WorkerRunMeta,
  WorkspaceManifest,
  WorkstreamMeta,
  WorkstreamRegistry,
  WorkstreamState,
  WorkstreamSummary,
} from './types.js';

export { isDisallowedWorkspaceRoot };

const statusOrder = new Map<TaskStatus, number>([
  ['in_progress', 0], ['in_review', 1], ['staging', 2], ['todo', 3], ['backlog', 4],
  ['done', 6], ['canceled', 7],
]);
const priorityOrder: Record<TaskPriority, number> = { Urgent: 0, High: 1, Medium: 2, Low: 3 };

/** Task IDs are directory names; case-insensitive filesystems can resolve mixed-case variants to one record. */
function sameTaskId(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase());
}

/** 仅用于总指挥的简报和分页，保留侧边栏及同步流程原有的创建顺序。 */
export function compareTasks(a: TaskRecord, b: TaskRecord) {
  return (statusOrder.get(a.status) ?? 5) - (statusOrder.get(b.status) ?? 5)
    || priorityOrder[a.priority ?? 'Medium'] - priorityOrder[b.priority ?? 'Medium']
    || b.updatedAt.localeCompare(a.updatedAt)
    || a.id.localeCompare(b.id);
}

const TERMINAL_WORKER_STATUSES = new Set<WorkerRunMeta['status']>(['completed', 'failed', 'interrupted']);

const activeDeliveries = new Map<string, number>();

/** Keep a legacy layout from moving files while a merge or acceptance is still reading them. */
export function beginWorkstreamDelivery(workspaceRoot: string): () => void {
  const key = path.resolve(workspaceRoot);
  activeDeliveries.set(key, (activeDeliveries.get(key) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const remaining = (activeDeliveries.get(key) ?? 1) - 1;
    if (remaining > 0) activeDeliveries.set(key, remaining);
    else activeDeliveries.delete(key);
  };
}

const heldStreamMutations = new Map<string, number>();

/** Serialize every mutation of one stream, including task ID migrations, across hosts. */
export function withStreamMutationLock<T>(workstreamDir: string, run: () => T): T {
  const key = path.resolve(workstreamDir);
  const depth = heldStreamMutations.get(key) ?? 0;
  if (depth > 0) {
    heldStreamMutations.set(key, depth + 1);
    try {
      return run();
    } finally {
      heldStreamMutations.set(key, depth);
    }
  }
  const unlock = lockFileSync(workstreamDir, 'stream-mutation');
  heldStreamMutations.set(key, 1);
  try {
    return run();
  } finally {
    heldStreamMutations.delete(key);
    unlock();
  }
}

/** Serialize all Inbox writers, including task ID migrations, across hosts. */
export function withInboxLock<T>(workstreamDir: string, run: () => T): T {
  const unlock = lockFileSync(workstreamDir, 'pending-questions');
  try {
    return withStreamMutationLock(workstreamDir, run);
  } finally {
    unlock();
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

// Only the original five states can be compared using legacy timestamps.
// A metadata edit may already have frozen the result before changing updatedAt.
const legacyStatuses = new Set<TaskStatus>(['todo', 'in_progress', 'in_review', 'done', 'canceled']);
export function legacyStatusPending(task: TaskRecord, remote?: TaskStatus): boolean {
  const syncedAt = task.githubIssue?.lastSyncedAt;
  if (remote !== undefined && (!syncedAt || !legacyStatuses.has(remote))) return false;
  if (!syncedAt) return !task.githubIssue?.projectItemId;
  return legacyStatuses.has(task.status) && (task.githubStatusPending ?? task.updatedAt > syncedAt);
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function linkKey(link: TaskLink): string {
  if ('session_id' in link) return `session:${link.session_id}`;
  if ('pr_url' in link) return `pr:${link.pr_url}`;
  if ('issue' in link) return `issue:${link.issue.owner}/${link.issue.repo}#${link.issue.number}`;
  if ('document' in link) return `doc:${link.document.path}`;
  if ('url' in link) return `url:${link.url.url}`;
  return `exp:${link.experiment.path}`;
}

export function defaultWorkerProfiles(): WorkerProfilesConfig {
  return {
    defaultProfile: HOST_DESCRIPTOR.nativeProvider ? {
      provider: HOST_DESCRIPTOR.nativeProvider,
      model: 'inherit',
      reasoningEffort: 'high',
    } : defaultExternalProfile(),
    roleOverrides: {},
    delegationMode: 'default',
    uiLanguage: 'auto',
    autoNotifyOrchestrator: true,
    updatedAt: nowIso(),
  };
}

export function defaultGitHubProjectConfig(): GitHubProjectConfig {
  return {
    enabled: false,
    autoSyncOnTaskUpdate: true,
    lastSyncedAt: null,
    lastError: null,
    lastErrorCode: null,
    lastErrorDetail: null,
    syncing: false,
  };
}

function isTaskSource(value: unknown): value is TaskSource {
  return value === 'native' || value === 'github_project';
}

/** Projects written before task sources existed follow their GitHub Project binding. */
export function inferStateTaskSource(state: {
  taskSource?: unknown;
  githubProject?: { enabled?: boolean } | null;
}): TaskSource {
  if (isTaskSource(state.taskSource)) return state.taskSource;
  return state.githubProject?.enabled ? 'github_project' : 'native';
}

/**
 * A record without a source predates the field. Every switch stamps such records first,
 * so `fallback` (the source they were written under) stays accurate.
 */
export function inferRecordTaskSource(record: { taskSource?: unknown }, fallback: TaskSource): TaskSource {
  return isTaskSource(record.taskSource) ? record.taskSource : fallback;
}

function taskSourceLabel(source: TaskSource): string {
  return source === 'native' ? 'native tasks' : 'the GitHub Project';
}

/** Legacy `state.rail` shape written before the GitHub Project decoupling. */
interface LegacyRailState {
  rail?: Partial<GitHubProjectConfig>;
}

/**
 * Normalize a raw parsed state.json into a WorkstreamState, migrating the
 * legacy `rail` binding to `githubProject` when present. Strips the legacy
 * `rail` key so it is never written back.
 */
function normalizeState(raw: unknown): WorkstreamState {
  const base = (raw && typeof raw === 'object' ? raw : {}) as Partial<WorkstreamState> & LegacyRailState;
  const legacyRail = base.rail && typeof base.rail === 'object' ? base.rail : undefined;
  const { rail: _rail, ...rest } = base as Record<string, unknown>;
  const githubProject: GitHubProjectConfig = {
    ...defaultGitHubProjectConfig(),
    ...(base.githubProject && typeof base.githubProject === 'object'
      ? (base.githubProject as Partial<GitHubProjectConfig>)
      : {}),
    // Legacy `rail` only fills in when `githubProject` does not already exist.
    ...(!base.githubProject && legacyRail ? legacyRail : {}),
  };
  return {
    ...rest,
    githubProject,
    taskSource: inferStateTaskSource({ taskSource: base.taskSource, githubProject }),
  } as WorkstreamState;
}

export function defaultLedger(): LedgerRecord {
  return {
    progressEstimate: 0,
    current: 'Workstream initialized. Waiting for first deliverable.',
    history: [],
    updatedAt: nowIso(),
  };
}

function writeJsonAtomicIfChanged(filePath: string, data: unknown): void {
  const serialized = JSON.stringify(data, null, 2) + '\n';
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === serialized) {
      return;
    }
  } catch {
    // Fall through to write
  }
  writeJsonAtomic(filePath, data);
}

export interface PickerBinding {
  workspaceRoot: string | null;
  bindingVersion: number;
  updatedAt: string;
}

export function readPickerBinding(dataDir: string): PickerBinding {
  const file = path.join(dataDir, 'picker-binding.json');
  if (!fs.existsSync(file)) return { workspaceRoot: null, bindingVersion: 0, updatedAt: '' };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writePickerBinding(dataDir: string, workspaceRoot: string | null, bindingVersion: number) {
  const binding: PickerBinding = { workspaceRoot, bindingVersion, updatedAt: nowIso() };
  writeJsonAtomic(path.join(dataDir, 'picker-binding.json'), binding);
  return binding;
}

// === Known Projects Registry (machine-global, under pluginDataDir) ===

interface KnownProjectRecord {
  workspaceRoot: string;
  title: string;
  lastOpenedAt: string;
  initializedAt?: string;
}

function projectsRegistryPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'projects.json');
}

function activeContextPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'active-context.json');
}

function conversationWorkspacesPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'conversation-workspaces.json');
}

function globalProfilesPath(pluginDataDir: string): string {
  return path.join(pluginDataDir, 'profiles.json');
}

function readProjectsRegistry(pluginDataDir: string): KnownProjectRecord[] {
  const raw = readJsonSafe<KnownProjectRecord[] | null>(projectsRegistryPath(pluginDataDir), null);
  return Array.isArray(raw) ? raw : [];
}

function writeProjectsRegistry(pluginDataDir: string, records: KnownProjectRecord[]): void {
  writeJsonAtomicIfChanged(projectsRegistryPath(pluginDataDir), records);
}

function projectTitleFor(workspaceRoot: string): string {
  return path.basename(workspaceRoot) || 'Workstream';
}

function activeStreamDir(workspaceRoot: string): string {
  const root = path.resolve(workspaceRoot);
  try {
    const manifest = readWorkspaceManifest(root);
    if (manifest && manifest.streams.some((stream) => stream.id === manifest.activeWorkstreamId)) {
      return streamDirFor(root, manifest.activeWorkstreamId);
    }
  } catch {
    // Fall back to the legacy flat directory.
  }
  return path.join(root, DATA_DIR);
}

function countTaskDirs(workspaceRoot: string): number {
  try {
    const dir = activeStreamDir(workspaceRoot);
    const active = inferStateTaskSource(
      readJsonSafe(path.join(dir, 'state.json'), {})
    );
    const tasksDir = path.join(dir, 'tasks');
    if (!fs.existsSync(tasksDir)) return 0;
    return fs.readdirSync(tasksDir).filter((entry) => {
      const p = path.join(tasksDir, entry);
      try {
        if (!fs.statSync(p).isDirectory()) return false;
        const task = readJsonSafe<Partial<TaskRecord>>(path.join(p, 'task.json'), {});
        return inferRecordTaskSource(task, active) === active;
      } catch {
        return false;
      }
    }).length;
  } catch {
    return 0;
  }
}

function countRunningWorkersInDir(dir: string): number {
  try {
    const runsDir = path.join(dir, 'runs');
    if (!fs.existsSync(runsDir)) return 0;
    let count = 0;
    for (const entry of fs.readdirSync(runsDir)) {
      try {
        const meta = readJsonSafe<WorkerRunMeta | null>(path.join(runsDir, entry, 'meta.json'), null);
        if (meta && meta.status === 'running') count += 1;
      } catch {
        // Ignore malformed meta
      }
    }
    return count;
  } catch {
    return 0;
  }
}

function countRunningWorkers(workspaceRoot: string): number {
  return countRunningWorkersInDir(activeStreamDir(workspaceRoot));
}

/** The desktop suite runs its fixtures in an isolated OS temp folder with isolated host data. */
function skipsTemporaryProjects(): boolean {
  return process.env.WORKSTREAM_TEST_ALLOW_TEMPORARY_PROJECTS !== '1';
}

export function registerKnownProject(
  pluginDataDir: string,
  input: { workspaceRoot: string; title?: string }
): void {
  try {
    const workspaceRoot = path.resolve(input.workspaceRoot);
    if (isDisallowedWorkspaceRoot(workspaceRoot) ||
        (skipsTemporaryProjects() && isTemporaryWorkspacePath(workspaceRoot))) return;
    const records = readProjectsRegistry(pluginDataDir);
    const timestamp = nowIso();
    const existing = records.find((r) => r.workspaceRoot === workspaceRoot);
    if (existing) {
      existing.title = input.title || existing.title || projectTitleFor(workspaceRoot);
      existing.lastOpenedAt = timestamp;
    } else {
      records.push({
        workspaceRoot,
        title: input.title || projectTitleFor(workspaceRoot),
        lastOpenedAt: timestamp,
        initializedAt: timestamp,
      });
    }
    writeProjectsRegistry(pluginDataDir, records);
  } catch {
    // Non-fatal registry update
  }
}

/** Replace only an explicitly confirmed stale registration in its original host registry. */
export function relocateKnownProject(pluginDataDir: string, oldRoot: string, workspaceRoot: string, title: string): void {
  if (!fs.lstatSync(projectsRegistryPath(pluginDataDir), { throwIfNoEntry: false })?.isFile()) return;
  const records = readProjectsRegistry(pluginDataDir);
  const old = records.find(r => r?.workspaceRoot === oldRoot);
  if (!old) return;
  const next = records.filter(r => r?.workspaceRoot !== oldRoot);
  if (!next.some(r => r?.workspaceRoot === workspaceRoot)) {
    next.push({ ...old, workspaceRoot, title, lastOpenedAt: nowIso() });
  }
  writeProjectsRegistry(pluginDataDir, next);
}

export function listKnownProjects(pluginDataDir: string): KnownProjectSummary[] {
  const records = readProjectsRegistry(pluginDataDir);
  const out: KnownProjectSummary[] = [];
  for (const rec of records) {
    if (!rec || typeof rec.workspaceRoot !== 'string' || !rec.workspaceRoot) continue;
    const workspaceRoot = path.resolve(rec.workspaceRoot);
    if (!fs.existsSync(workspaceRoot)) continue;
    if (isDisallowedWorkspaceRoot(workspaceRoot) ||
        (skipsTemporaryProjects() && isTemporaryWorkspacePath(workspaceRoot))) continue;
    let stateFile: string;
    try {
      stateFile = resolveStreamStatePath(workspaceRoot);
    } catch {
      continue;
    }
    if (!fs.existsSync(stateFile)) continue;
    out.push({
      workspaceRoot,
      title: rec.title || projectTitleFor(workspaceRoot),
      lastOpenedAt: rec.lastOpenedAt || '',
      taskCount: countTaskDirs(workspaceRoot),
      runningWorkerCount: countRunningWorkers(workspaceRoot),
    });
  }
  out.sort((a, b) => (b.lastOpenedAt || '').localeCompare(a.lastOpenedAt || ''));
  return out;
}

export interface ActiveWorkspaceContext {
  workspaceRoot: string | null;
  conversationId?: string | null;
  updatedAt?: string;
}

export function readActiveWorkspaceContext(pluginDataDir: string): ActiveWorkspaceContext | null {
  const ctx = readJsonSafe<ActiveWorkspaceContext | null>(activeContextPath(pluginDataDir), null);
  if (!ctx || typeof ctx !== 'object') return null;
  return {
    workspaceRoot: typeof ctx.workspaceRoot === 'string' && ctx.workspaceRoot ? ctx.workspaceRoot : null,
    conversationId: typeof ctx.conversationId === 'string' ? ctx.conversationId : null,
    updatedAt: typeof ctx.updatedAt === 'string' ? ctx.updatedAt : undefined,
  };
}

export function writeActiveWorkspaceContext(
  pluginDataDir: string,
  input: { workspaceRoot: string | null; conversationId?: string | null }
): void {
  try {
    writeJsonAtomic(activeContextPath(pluginDataDir), {
      workspaceRoot: input.workspaceRoot ? path.resolve(input.workspaceRoot) : null,
      conversationId: input.conversationId ?? null,
      updatedAt: nowIso(),
    });
  } catch {
    // Non-fatal
  }
}

// === Workspace Resolution Helpers ===

/**
 * Compare two paths by their real filesystem identity (symlinks resolved).
 * Falls back to path.resolve when realpathSync fails.
 */
export function isSameRealPath(a: string, b: string): boolean {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return path.resolve(a) === path.resolve(b);
  }
}

/**
 * Returns true when `dir` is (or is inside) one of the given plugin install roots.
 * Used to avoid treating the plugin's own directory as a user workspace.
 */
export function isPluginInstallDir(dir: string, pluginRootCandidates: string[]): boolean {
  let realDir: string;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    realDir = path.resolve(dir);
  }
  for (const candidate of pluginRootCandidates) {
    if (!candidate) continue;
    let realCandidate: string;
    try {
      realCandidate = fs.realpathSync(candidate);
    } catch {
      realCandidate = path.resolve(candidate);
    }
    if (realDir === realCandidate) return true;
    const rel = path.relative(realCandidate, realDir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
  }
  return false;
}

const ACTIVE_CONTEXT_MAX_AGE_MS = 300_000;

/**
 * Returns true when the active workspace context was written recently enough
 * to be considered authoritative for the current host session.
 */
export function isActiveContextFresh(
  ctx: ActiveWorkspaceContext | null,
  nowMs?: number,
  maxAgeMs?: number
): boolean {
  if (!ctx || !ctx.updatedAt) return false;
  const ts = Date.parse(ctx.updatedAt);
  if (Number.isNaN(ts)) return false;
  const now = nowMs ?? Date.now();
  const maxAge = maxAgeMs ?? ACTIVE_CONTEXT_MAX_AGE_MS;
  return now - ts <= maxAge;
}

export type ActiveContextResolution =
  | { kind: 'bound'; workspaceRoot: string }
  | { kind: 'unbound' }
  | { kind: 'missing' };

/**
 * Resolve the workspace root from an active-context snapshot.
 *
 * Unlike {@link isActiveContextFresh}, this does NOT impose any age limit:
 * a context written hours or days ago still binds as long as the directory
 * still exists. This fixes the "disconnected after >5 minutes idle" bug
 * while preserving the explicit unbound gate for conversations with
 * `workspaceRoot: null` (never falls back to cwd).
 */
export function resolveWorkspaceFromActiveContext(
  ctx: ActiveWorkspaceContext | null,
  opts?: { exists?: (p: string) => boolean }
): ActiveContextResolution {
  if (!ctx) return { kind: 'missing' };
  if (ctx.workspaceRoot === null) return { kind: 'unbound' };
  if (typeof ctx.workspaceRoot === 'string' && ctx.workspaceRoot.trim().length > 0) {
    const resolved = path.resolve(ctx.workspaceRoot);
    const exists = opts?.exists ?? fs.existsSync;
    if (exists(resolved)) {
      return { kind: 'bound', workspaceRoot: resolved };
    }
  }
  return { kind: 'missing' };
}

export function recordConversationWorkspace(
  pluginDataDir: string,
  conversationId: string,
  workspaceRoot: string
): void {
  try {
    if (!conversationId) return;
    const mapPath = conversationWorkspacesPath(pluginDataDir);
    const map = readJsonSafe<Record<string, string>>(mapPath, {});
    map[conversationId] = path.resolve(workspaceRoot);
    writeJsonAtomic(mapPath, map);
  } catch {
    // Non-fatal
  }
}

interface ProfilePatch {
  defaultProfile?: WorkerProfileSelection;
  roleOverrides?: Partial<Record<Exclude<WorkerRole, 'default'>, WorkerProfileSelection | null>>;
  autoNotifyOrchestrator?: boolean;
  uiLanguage?: UiLanguagePreference;
  delegationMode?: DelegationMode;
}

const roleOverridesSchema = z.partialRecord(RoleOverrideKeySchema, WorkerProfileSelectionSchema);

// Select each field independently. An empty role table explicitly clears the template.
function projectFields(raw: Partial<WorkerProfilesConfig> | null, fallback: WorkerProfilesConfig) {
  return {
    defaultProfile: WorkerProfileSelectionSchema.safeParse(raw?.defaultProfile).data ?? fallback.defaultProfile,
    roleOverrides: roleOverridesSchema.safeParse(raw?.roleOverrides).data ?? fallback.roleOverrides,
    autoNotifyOrchestrator: typeof raw?.autoNotifyOrchestrator === 'boolean'
      ? raw.autoNotifyOrchestrator : fallback.autoNotifyOrchestrator,
    delegationMode: DelegationModeSchema.safeParse(raw?.delegationMode).data ?? fallback.delegationMode,
    updatedAt: typeof raw?.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))
      ? raw.updatedAt : fallback.updatedAt,
  };
}

export function readGlobalProfiles(pluginDataDir: string): WorkerProfilesConfig {
  const raw = readJsonSafe<Partial<WorkerProfilesConfig> | null>(globalProfilesPath(pluginDataDir), null);
  return {
    ...projectFields(raw, defaultWorkerProfiles()),
    uiLanguage: UiLanguagePreferenceSchema.safeParse(raw?.uiLanguage).data ?? 'auto',
  };
}

export function hasProjectFields(patch: ProfilePatch): boolean {
  return patch.defaultProfile !== undefined || patch.roleOverrides !== undefined ||
    patch.delegationMode !== undefined || patch.autoNotifyOrchestrator !== undefined;
}

function patchProjectFields(current: WorkerProfilesConfig, patch: ProfilePatch) {
  const roleOverrides = { ...current.roleOverrides };
  for (const [role, selection] of Object.entries(patch.roleOverrides ?? {})) {
    const key = role as Exclude<WorkerRole, 'default'>;
    if (selection === null) delete roleOverrides[key];
    else if (selection) roleOverrides[key] = WorkerProfileSelectionSchema.parse(selection);
  }
  return {
    defaultProfile: patch.defaultProfile ? WorkerProfileSelectionSchema.parse(patch.defaultProfile) : current.defaultProfile,
    roleOverrides,
    autoNotifyOrchestrator: patch.autoNotifyOrchestrator ?? current.autoNotifyOrchestrator,
    delegationMode: patch.delegationMode ?? current.delegationMode ?? 'default',
    updatedAt: nowIso(),
  };
}

// Settings only passes uiLanguage. Preserve the original template verbatim,
// including missing fields, and never overwrite an unreadable global file.
export function updateGlobalProfiles(pluginDataDir: string, patch: ProfilePatch): WorkerProfilesConfig {
  const file = globalProfilesPath(pluginDataDir);
  const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid global profiles.json');
  if (hasProjectFields(patch)) {
    Object.assign(raw, patchProjectFields(readGlobalProfiles(pluginDataDir), patch));
  }
  if (patch.uiLanguage !== undefined) {
    raw.uiLanguage = patch.uiLanguage;
    raw.updatedAt = nowIso();
  }
  if (hasProjectFields(patch) || patch.uiLanguage !== undefined) writeJsonAtomic(file, raw);
  return readGlobalProfiles(pluginDataDir);
}

export class TaskLookupError extends Error {}
export class StaleApprovalError extends Error {}

/** The local ID can move. Never follow a different task into its old directory. */
export interface DeliveryIdentity {
  readonly id: string;
  readonly taskSource: TaskSource;
  readonly createdAt: string;
  readonly issue: string | null;
}

function deliveryIdentity(task: TaskRecord): DeliveryIdentity {
  const { id, taskSource, createdAt, githubIssue } = task;
  const issue = githubIssue ? `${githubIssue.owner}/${githubIssue.repo}#${githubIssue.number}`.toLowerCase() : null;
  return { id, taskSource, createdAt, issue };
}

interface QueueQuestionsInput {
  owner?: string;
  threadId?: string | null;
  taskId?: string | null;
  questions: AskQuestionItem[];
}

export interface CreateTaskInput {
  id?: string;
  title: string;
  notes?: string;
  status?: TaskStatus;
  stage?: string | null;
  priority?: TaskPriority;
  parentTaskId?: string | null;
  fields?: Record<string, string | number | boolean | string[]>;
  /** Native milestones get their own MILE-N sequence unless an explicit id is given. */
  milestone?: boolean;
  links?: TaskLink[];
  createdBySessionId?: string | null;
  importedIssue?: NonNullable<TaskRecord['githubIssue']>;
  /** Defaults to the active source; GitHub pulls name theirs explicitly. */
  taskSource?: TaskSource;
}

export interface UpdateTaskInput {
  /** Dispatch advances only a task that is still todo when the lock is acquired. */
  startIfTodo?: boolean;
  title?: string;
  notes?: string;
  status?: TaskStatus;
  stage?: string | null;
  priority?: TaskPriority;
  parentTaskId?: string | null;
  fields?: Record<string, string | number | boolean | string[] | null>;
  addLinks?: TaskLink[];
  removeLinks?: TaskLink[];
  githubIssue?: TaskRecord['githubIssue'];
  githubStatusPending?: boolean;
  githubAutoDone?: TaskRecord['githubAutoDone'];
  githubStatusRestore?: true;
  /** For sync bookkeeping writes, which must not reorder "recently updated" views. */
  preserveUpdatedAt?: boolean;
}

export const INBOX_FILES = ['pending-questions.json', 'attention-requests.json', 'attention.json'];

function attentionFile(dir: string) {
  const current = path.join(dir, 'attention-requests.json');
  const legacy = path.join(dir, 'attention.json');
  return !fs.existsSync(current) && fs.existsSync(legacy) ? legacy : current;
}

/** Inspect the binding without initializing a checkout or reconciling workers. */
export function readLocalBoardBinding(workspaceRoot: string) {
  let file: string;
  try {
    file = resolveStreamStatePath(workspaceRoot);
  } catch {
    return;
  }
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  const raw = readJsonSafe<WorkstreamState | null>(file, null);
  if (!raw || raw.initialized === false) return;
  const { taskSource, githubProject } = normalizeState(raw);
  if (taskSource !== 'github_project' || githubProject.enabled !== true) return;
  const { owner, repo, projectId: id, projectNumber: number } = githubProject;
  if (typeof id !== 'string' || !id.trim() || !number || !Number.isSafeInteger(number) || number < 1 ||
      typeof owner !== 'string' || !owner.trim() || typeof repo !== 'string' || !repo.trim()) return;
  return { id, number, repo: `${owner}/${repo}` };
}

/** Read only the two inbox queues. Opening a store can create layout or reconcile workers. */
export function readLocalInbox(workspaceRoot: string) {
  let dir = path.join(workspaceRoot, DATA_DIR);
  try {
    const manifest = readWorkspaceManifest(workspaceRoot);
    if (manifest && manifest.streams.some((stream) => stream.id === manifest.activeWorkstreamId)) {
      dir = streamDirFor(workspaceRoot, manifest.activeWorkstreamId);
    }
  } catch {
    // Keep the legacy flat directory.
  }
  function read<T>(file: string): T[] {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
    const items = readJsonSafe<T[]>(file, []);
    return Array.isArray(items) ? items : [];
  }
  return {
    pendingQuestions: read<PendingQuestionSet>(path.join(dir, 'pending-questions.json')).filter(q => q?.status === 'pending'),
    attentionItems: read<AttentionItem>(attentionFile(dir)).filter(a => a && !a.dismissed),
  };
}

export interface WorkspaceWorkerRecord {
  worker: WorkerRunMeta;
  workstreamId: string;
  runDir: string;
}

export class WorkstreamStore {
  readonly workspaceRoot: string;
  workstreamDir: string;
  /** Stream id when `.workstream/workstreams.json` is present. */
  workstreamId: string | undefined;
  readonly pluginDataDir: string;
  readonly createIfMissing: boolean;
  readonly followProjectHost: boolean;
  private readonly profilesBaseDir: string;
  private readonly worktreesBaseDir: string;
  private readonly sourceView?: TaskSource;

  constructor(options: {
    workspaceRoot?: string;
    pluginDataDir?: string;
    createIfMissing?: boolean;
    /** Which stream of a multi-stream workspace to bind. Defaults to activeWorkstreamId. */
    workstreamId?: string;
    /** A standalone control panel follows the project owner without claiming it. */
    followProjectHost?: boolean;
    /** Desktop tabs can inspect either source without changing the orchestrator's selection. */
    sourceView?: TaskSource;
  }) {
    this.pluginDataDir = options.pluginDataDir || pluginDataDir();
    this.createIfMissing = options.createIfMissing !== false;
    this.followProjectHost = options.followProjectHost === true;
    this.sourceView = options.sourceView;

    if (options.workspaceRoot) {
      this.workspaceRoot = path.resolve(options.workspaceRoot);
      const dataRoot = workspaceDataDir(this.workspaceRoot);
      const manifest = readWorkspaceManifest(this.workspaceRoot);
      if (manifest) {
        const streamId = options.workstreamId ?? manifest.activeWorkstreamId;
        requireStream(manifest, streamId, this.workspaceRoot);
        this.workstreamId = streamId;
        this.workstreamDir = streamDirFor(this.workspaceRoot, streamId);
      } else {
        if (options.workstreamId && options.workstreamId !== DEFAULT_STREAM_ID) {
          throw new Error(
            `Workstream "${options.workstreamId}" not found in ${this.workspaceRoot}. This workspace uses the legacy flat layout.`
          );
        }
        this.workstreamDir = dataRoot;
      }
      this.profilesBaseDir = dataRoot;
      this.worktreesBaseDir = path.join(dataRoot, 'worktrees');
    } else {
      const cwd = process.cwd();
      const cwdState = path.join(cwd, DATA_DIR, 'state.json');
      const cwdManifest = readWorkspaceManifest(cwd);
      if (cwdManifest) {
        const streamId = options.workstreamId ?? cwdManifest.activeWorkstreamId;
        requireStream(cwdManifest, streamId, cwd);
        this.workspaceRoot = cwd;
        this.workstreamId = streamId;
        this.workstreamDir = streamDirFor(cwd, streamId);
        this.profilesBaseDir = workspaceDataDir(cwd);
        this.worktreesBaseDir = path.join(workspaceDataDir(cwd), 'worktrees');
      } else if (fs.existsSync(cwdState)) {
        if (options.workstreamId && options.workstreamId !== DEFAULT_STREAM_ID) {
          throw new Error(`Workstream "${options.workstreamId}" not found in ${cwd}.`);
        }
        this.workspaceRoot = cwd;
        this.workstreamDir = path.join(cwd, DATA_DIR);
        this.profilesBaseDir = path.join(cwd, DATA_DIR);
        this.worktreesBaseDir = path.join(cwd, DATA_DIR, 'worktrees');
      } else {
        const hash = crypto.createHash('sha1').update(cwd).digest('hex').slice(0, 12);
        this.workspaceRoot = cwd;
        const fallback = path.join(this.pluginDataDir, 'workstreams', hash);
        this.workstreamDir = fallback;
        this.profilesBaseDir = fallback;
        this.worktreesBaseDir = path.join(fallback, 'worktrees');
      }
    }
    if (this.createIfMissing || this.isInitialized()) {
      this.ensureLayout();
    }
  }

  isInitialized(): boolean {
    return fs.existsSync(this.statePath);
  }

  initializeProject(title?: string): WorkstreamState {
    this.ensureLayout();
    const next = this.saveState({ active: true, initialized: true, ...(title && { title }) });
    this.excludeWorkstreamDirFromGit();
    return next;
  }

  private bindStream(manifest: WorkspaceManifest, streamId: string): void {
    requireStream(manifest, streamId, this.workspaceRoot);
    this.workstreamId = streamId;
    this.workstreamDir = streamDirFor(this.workspaceRoot, streamId);
  }

  /** A second store pinned to the same stream, independent of later switches on this instance. */
  pin(workstreamId = this.workstreamId): WorkstreamStore {
    return new WorkstreamStore({
      workspaceRoot: this.workspaceRoot,
      pluginDataDir: this.pluginDataDir,
      createIfMissing: this.createIfMissing,
      workstreamId,
      followProjectHost: this.followProjectHost,
      sourceView: this.sourceView,
    });
  }

  /** Rebinds this instance without changing the workspace manifest. */
  bindWorkstream(streamId: string): void {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (manifest) {
      this.bindStream(manifest, streamId);
      return;
    }
    if (streamId !== DEFAULT_STREAM_ID) {
      throw new Error(`Workstream "${streamId}" not found in ${this.workspaceRoot}.`);
    }
    this.workstreamId = undefined;
    this.workstreamDir = workspaceDataDir(this.workspaceRoot);
  }

  /** The stream this store is bound to, resolving the legacy flat layout to its default id. */
  getWorkstreamId(): string {
    return this.workstreamId ?? DEFAULT_STREAM_ID;
  }

  /** Current stream metadata, synthesizing the legacy single stream for flat projects. */
  getWorkstreamMeta(): WorkstreamMeta {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (manifest) {
      const id = this.workstreamId ?? manifest.activeWorkstreamId;
      const stream = manifest.streams.find((candidate) => candidate.id === id) ?? manifest.streams[0];
      if (stream) return stream;
    }
    const state = this.storedState();
    return {
      id: DEFAULT_STREAM_ID,
      name: state.title || path.basename(this.workspaceRoot) || 'Workstream',
      ...(state.description && { description: state.description }),
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
    };
  }

  /** Stream metadata without task counts, for cheap brief rendering. */
  listWorkstreamMetas(): WorkstreamMeta[] {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (manifest) return manifest.streams;
    return [this.getWorkstreamMeta()];
  }

  private streamSummary(meta: WorkstreamMeta, activeId: string, store: WorkstreamStore): WorkstreamSummary {
    const tasks = store.listAllTasks().tasks;
    const completedTasks = tasks.filter((task) => task.status === 'done').length;
    const incompleteTasks = tasks.filter((task) => task.status !== 'done' && task.status !== 'canceled').length;
    return {
      ...meta,
      active: meta.id === activeId,
      incompleteTasks,
      completedTasks,
      totalTasks: tasks.length,
      orchestratorHost: store.getState().orchestratorHost ?? null,
      runningWorkers: countRunningWorkersInDir(store.runsDir),
    };
  }

  listWorkstreams(): WorkstreamRegistry {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (!manifest) {
      const meta = this.getWorkstreamMeta();
      return {
        workspaceRoot: this.workspaceRoot,
        activeWorkstreamId: DEFAULT_STREAM_ID,
        repos: detectWorkspaceRepos(this.workspaceRoot),
        streams: [this.streamSummary(meta, DEFAULT_STREAM_ID, this)],
      };
    }
    const activeId = manifest.activeWorkstreamId;
    const streams = manifest.streams.map((meta) => {
      if (meta.id === this.workstreamId) return this.streamSummary(meta, activeId, this);
      const store = new WorkstreamStore({
        workspaceRoot: this.workspaceRoot,
        pluginDataDir: this.pluginDataDir,
        workstreamId: meta.id,
        createIfMissing: false,
      });
      return this.streamSummary(meta, activeId, store);
    });
    return {
      workspaceRoot: this.workspaceRoot,
      activeWorkstreamId: activeId,
      repos: manifest.repos,
      streams,
    };
  }

  private assertStreamIdleForSwitch(manifest: WorkspaceManifest, streamId: string): void {
    const store = streamId === this.workstreamId
      ? this
      : new WorkstreamStore({
          workspaceRoot: this.workspaceRoot,
          pluginDataDir: this.pluginDataDir,
          workstreamId: streamId,
          createIfMissing: false,
        });
    if (!fs.existsSync(store.runsDir)) return;
    const busy: string[] = [];
    for (const entry of fs.readdirSync(store.runsDir)) {
      const meta = readJsonSafe<WorkerRunMeta | null>(path.join(store.runsDir, entry, 'meta.json'), null);
      if (meta && (meta.status === 'running' || meta.status === 'pending')) {
        busy.push(`${meta.workerId} (${meta.taskId}, ${meta.status})`);
      }
    }
    if (busy.length === 0) return;
    const name = manifest.streams.find((stream) => stream.id === streamId)?.name ?? streamId;
    throw new Error(
      `Cannot switch workstreams while "${name}" has running or pending workers: ${busy.join(', ')}. ` +
        'Wait for them to finish or stop them with interrupt_worker, then retry.'
    );
  }

  createWorkstream(input: { name: string; description?: string; activate?: boolean }): {
    stream: WorkstreamMeta;
    manifest: WorkspaceManifest;
    activeWorkstreamId: string;
    created: boolean;
  } {
    const root = this.workspaceRoot;
    let manifest = readWorkspaceManifest(root);
    if (!manifest) {
      if (this.isInitialized()) {
        if ((activeDeliveries.get(path.resolve(root)) ?? 0) > 0) {
          throw new Error(
            'Cannot create a second workstream while a merge or acceptance is still in progress. ' +
              'Wait for the current merge or acceptance to finish, then retry.'
          );
        }
        const legacy = this.getWorkstreamMeta();
        validateWorkstreamName(input.name, [legacy]);
        upgradeFlatLayoutToMultiStream(root);
        manifest = readWorkspaceManifest(root);
        if (!manifest) throw new Error('Failed to upgrade workspace layout to multi-stream.');
        this.bindStream(manifest, manifest.activeWorkstreamId);
        this.excludeWorkstreamDirFromGit();
      } else {
        const name = validateWorkstreamName(input.name, []);
        const timestamp = nowIso();
        const description = input.description?.trim() || undefined;
        const stream: WorkstreamMeta = {
          id: DEFAULT_STREAM_ID,
          name,
          ...(description && { description }),
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        manifest = {
          schemaVersion: 2,
          ...(path.basename(root) && { name: path.basename(root) }),
          repos: detectWorkspaceRepos(root),
          activeWorkstreamId: stream.id,
          streams: [stream],
        };
        ensureDir(workspaceDataDir(root));
        writeWorkspaceManifest(root, manifest);
        this.bindStream(manifest, stream.id);
        this.ensureLayout();
        this.saveState({
          active: true,
          initialized: true,
          title: name,
          ...(description && { description }),
          createdAt: timestamp,
        });
        this.excludeWorkstreamDirFromGit();
        return { stream, manifest, activeWorkstreamId: stream.id, created: true };
      }
    }
    const existing = manifest.streams;
    const name = validateWorkstreamName(input.name, existing);
    if (input.activate && manifest.activeWorkstreamId) {
      this.assertStreamIdleForSwitch(manifest, manifest.activeWorkstreamId);
    }
    const id = generateStreamId(existing);
    const timestamp = nowIso();
    const description = input.description?.trim() || undefined;
    const stream: WorkstreamMeta = {
      id,
      name,
      ...(description && { description }),
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    manifest.streams.push(stream);
    if (input.activate) manifest.activeWorkstreamId = id;
    writeWorkspaceManifest(root, manifest);

    ensureDir(streamDirFor(root, id));
    const createdStore = new WorkstreamStore({
      workspaceRoot: root,
      pluginDataDir: this.pluginDataDir,
      workstreamId: id,
      createIfMissing: true,
    });
    createdStore.saveState({
      active: true,
      initialized: true,
      title: name,
      ...(description && { description }),
      createdAt: timestamp,
    });
    this.excludeWorkstreamDirFromGit();
    if (input.activate) this.bindStream(manifest, id);
    return { stream, manifest, activeWorkstreamId: manifest.activeWorkstreamId, created: true };
  }

  switchWorkstream(target: string, options?: { force?: boolean }): {
    previousActiveWorkstreamId: string;
    activeWorkstreamId: string;
    stream: WorkstreamMeta;
    switched: boolean;
    manifest: WorkspaceManifest;
  } {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (!manifest) {
      const state = this.storedState();
      const needle = target.trim().toLowerCase();
      if (needle === DEFAULT_STREAM_ID || needle === (state.title || '').trim().toLowerCase()) {
        return {
          previousActiveWorkstreamId: DEFAULT_STREAM_ID,
          activeWorkstreamId: DEFAULT_STREAM_ID,
          stream: this.getWorkstreamMeta(),
          switched: false,
          manifest: {
            schemaVersion: 2,
            repos: detectWorkspaceRepos(this.workspaceRoot),
            activeWorkstreamId: DEFAULT_STREAM_ID,
            streams: [this.getWorkstreamMeta()],
          },
        };
      }
      throw new Error(`Workstream "${target}" not found in ${this.workspaceRoot}.`);
    }
    const stream = matchStream(manifest, target);
    if (!stream) {
      const available = manifest.streams.map((candidate) => `${candidate.name} (${candidate.id})`).join(', ') || '(none)';
      throw new Error(`Workstream "${target}" not found in ${this.workspaceRoot}. Available workstreams: ${available}`);
    }
    const previousActiveWorkstreamId = manifest.activeWorkstreamId;
    if (stream.id === previousActiveWorkstreamId) {
      this.bindStream(manifest, stream.id);
      return { previousActiveWorkstreamId, activeWorkstreamId: stream.id, stream, switched: false, manifest };
    }
    if (!options?.force) this.assertStreamIdleForSwitch(manifest, previousActiveWorkstreamId);
    manifest.activeWorkstreamId = stream.id;
    writeWorkspaceManifest(this.workspaceRoot, manifest);
    this.bindStream(manifest, stream.id);
    return { previousActiveWorkstreamId, activeWorkstreamId: stream.id, stream, switched: true, manifest };
  }

  renameWorkstream(streamIdOrName: string, nextName: string): WorkstreamMeta {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (!manifest) {
      throw new Error('This workspace uses the legacy single stream and cannot rename it before migration.');
    }
    const stream = manifest.streams.find((candidate) => candidate.id === streamIdOrName) ??
      matchStream(manifest, streamIdOrName);
    if (!stream) throw new Error(`Workstream "${streamIdOrName}" not found in ${this.workspaceRoot}.`);
    const name = validateWorkstreamName(nextName, manifest.streams, stream.id);
    stream.name = name;
    stream.updatedAt = nowIso();
    writeWorkspaceManifest(this.workspaceRoot, manifest);
    const stateFile = path.join(streamDirFor(this.workspaceRoot, stream.id), 'state.json');
    const state = readJsonSafe<WorkstreamState | null>(stateFile, null);
    if (state) {
      writeJsonAtomic(stateFile, { ...state, title: name, updatedAt: nowIso() });
    }
    return stream;
  }

  private excludeWorkstreamDirFromGit(): void {
    try {
      const dotGit = path.join(this.workspaceRoot, '.git');
      let gitDir = dotGit;
      if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
        const match = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!match) return;
        gitDir = path.resolve(this.workspaceRoot, match[1].trim());
      }
      const infoDir = path.join(gitDir, 'info');
      if (!fs.existsSync(infoDir)) return;
      const excludePath = path.join(infoDir, 'exclude');
      const gitignorePath = path.join(this.workspaceRoot, '.gitignore');
      const existing = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, 'utf8') : '';
      const gitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
      const covered = `${existing}\n${gitignore}`.split('\n').some((line) => line.trim().replace(/\/$/, '') === DATA_DIR);
      if (covered) return;
      const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
      const suffix = existing.length > 0 && !existing.endsWith('\n\n') && existing.length > 0 ? '\n' : '';
      fs.appendFileSync(excludePath, `${prefix}${suffix}${DATA_DIR}/\n`, 'utf8');
    } catch {
      // Non-fatal git exclude update
    }
  }

  ensureLayout(): void {
    ensureDir(this.workstreamDir);
    ensureDir(this.tasksDir);
    ensureDir(this.ledgerDir);
    ensureDir(this.sharedDir);
    ensureDir(this.handoffsDir);
    ensureDir(this.runsDir);
    ensureDir(this.worktreesDir);
  }

  get statePath(): string { return path.join(this.workstreamDir, 'state.json'); }
  get tasksDir(): string { return path.join(this.workstreamDir, 'tasks'); }
  get ledgerDir(): string { return path.join(this.workstreamDir, 'ledger'); }
  get ledgerPath(): string { return path.join(this.ledgerDir, 'progress.json'); }
  get sharedDir(): string { return path.join(this.workstreamDir, 'shared'); }
  get handoffsDir(): string { return path.join(this.workstreamDir, 'handoffs'); }
  get runsDir(): string { return path.join(this.workstreamDir, 'runs'); }
  get worktreesDir(): string { return this.worktreesBaseDir; }
  get threadsPath(): string { return path.join(this.workstreamDir, 'threads.jsonl'); }
  get questionsPath(): string { return path.join(this.workstreamDir, 'pending-questions.json'); }
  get attentionPath(): string { return attentionFile(this.workstreamDir); }
  get hostDescriptor() {
    const owner = this.followProjectHost && this.getState().orchestratorHost;
    return owner ? getHostDescriptor(owner) : HOST_DESCRIPTOR;
  }
  get profilesPath(): string { return path.join(this.profilesBaseDir, this.hostDescriptor.profilesFile); }

  getState(): WorkstreamState {
    const state = this.storedState();
    if (!this.sourceView || state.taskSource === this.sourceView) return state;
    return {
      ...state,
      taskSource: this.sourceView,
      // A historical view can edit its local records but must never resume remote sync.
      githubProject: { ...state.githubProject, enabled: false, syncing: false },
    };
  }

  private storedState(): WorkstreamState {
    const existing = readJsonSafe<WorkstreamState | null>(this.statePath, null);
    if (existing) return normalizeState(existing);
    return {
      active: false,
      title: path.basename(this.workspaceRoot) || 'Workstream',
      workspaceRoot: this.workspaceRoot,
      workstreamDir: this.workstreamDir,
      orchestratorConversationId: null,
      taskSource: 'native',
      githubProject: defaultGitHubProjectConfig(),
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
  }

  /** Both desktop and host bindings must reset item IDs when switching boards. */
  bindGitHubProject(config: GitHubProjectConfig, title?: string): void {
    if (this.sourceView) throw new Error('Binding requires the workspace store');
    const initialize = !this.isInitialized();
    if (initialize) this.ensureLayout();
    let previousProjectId: string | undefined;
    this.updateState(current => {
      this.assertTaskSourceSwitchable();
      previousProjectId = current.githubProject.projectId;
      return {
        ...(initialize && title ? { title } : {}),
        active: true, initialized: true, taskSource: 'github_project', githubProject: config,
      };
    });
    if (initialize) this.excludeWorkstreamDirFromGit();
    if (!previousProjectId || previousProjectId === config.projectId) return;
    for (const task of this.listAllTasks().tasks) {
      if (task.taskSource !== 'github_project') continue;
      const githubIssue = task.githubIssue ? {
        ...task.githubIssue, projectItemId: undefined, lastSyncedAt: undefined,
      } : null;
      this.updateTask(task.id, { githubIssue, githubStatusPending: false, preserveUpdatedAt: true });
    }
  }

  saveState(partial: Partial<WorkstreamState>): WorkstreamState {
    return this.updateState(() => partial);
  }

  /** Decide and commit against one locked snapshot. Returning null leaves it untouched. */
  updateState(change: (current: Readonly<WorkstreamState>) => Partial<WorkstreamState> | null): WorkstreamState {
    ensureDir(this.workstreamDir);
    return withStateLock(this.statePath, () => {
      const current = this.sourceView ? this.storedState() : this.getState();
      const partial = change(current);
      if (this.sourceView && current.taskSource !== this.sourceView && partial) {
        throw new Error('Cannot change the shared binding from an inactive source');
      }
      return partial ? this.writeState(current, partial) : current;
    });
  }

  private writeState(current: WorkstreamState, partial: Partial<WorkstreamState>): WorkstreamState {
    const githubProject = partial.githubProject
      ? { ...current.githubProject, ...partial.githubProject }
      : current.githubProject;
    // Toggling the binding is a source switch even when the caller does not name one.
    let taskSource = partial.taskSource ?? current.taskSource;
    if (!partial.taskSource && githubProject.enabled !== current.githubProject.enabled) {
      taskSource = githubProject.enabled ? 'github_project' : 'native';
    }
    if (taskSource !== current.taskSource) {
      this.assertTaskSourceSwitchable();
      this.stampTaskSources();
    }
    if (partial.githubProject?.statusColumns && githubProject.projectId &&
        githubProject.projectId === current.githubProject.projectId) {
      this.pinPreviousStatusOptions(current.githubProject, githubProject);
    }
    const next: WorkstreamState = {
      ...current,
      ...partial,
      ...(taskSource === 'github_project' && current.taskSource === 'native' && this.isInitialized()
        ? { hasNativeSource: true } : {}),
      taskSource,
      githubProject,
      workspaceRoot: this.workspaceRoot,
      workstreamDir: this.workstreamDir,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.statePath, next);
    if (this.isInitialized()) {
      try {
        registerKnownProject(this.pluginDataDir, {
          workspaceRoot: this.workspaceRoot,
          title: next.title,
        });
      } catch {
        // Non-fatal registry update
      }
    }
    if (next.orchestratorConversationId) {
      this.registerOrchestratorConversation(next.orchestratorConversationId);
      try {
        recordConversationWorkspace(
          this.pluginDataDir,
          next.orchestratorConversationId,
          this.workspaceRoot
        );
      } catch {
        // Non-fatal workspace binding update
      }
    }
    return next;
  }

  getTaskSource(): TaskSource {
    return this.getState().taskSource;
  }

  /** Workers of both sources count: none may be in flight while the source changes. */
  assertTaskSourceSwitchable(): void {
    const busy = this.listAllWorkers().filter((w) => w.status === 'running' || w.status === 'pending');
    if (busy.length === 0) return;
    const names = busy.map((w) => `${w.workerId} (${this.taskLabel(w.taskId)}, ${w.status})`).join(', ');
    throw new Error(
      `Cannot bind or unbind the task source while workers are running or pending: ${names}. ` +
        'Wait for them to finish or stop them with interrupt_worker, then retry.'
    );
  }

  // Older records discarded option IDs after a successful sync. Before replacing
  // the catalog, preserve IDs that can no longer be recovered from the new one.
  private pinPreviousStatusOptions(previous: GitHubProjectConfig, next: GitHubProjectConfig): void {
    const before = statusIndex(previous).byKey;
    const after = statusIndex(next).byKey;
    const changed = new Map<TaskStatus, string>();
    for (const [key, { optionId }] of before) {
      if (optionId && optionId !== after.get(key)?.optionId) changed.set(key, optionId);
    }
    if (!changed.size) return;
    for (const task of this.listAllTasks().tasks) {
      if (task.taskSource !== 'github_project' || task.githubStatusOptionId) continue;
      // Legacy tasks awaiting an Issue or item still target the old catalog.
      // A board switch explicitly sets pending to false, including unlinked tasks.
      if (task.githubStatusPending === false && !task.githubIssue?.projectItemId && !task.githubIssue?.lastSyncedAt) continue;
      const oldId = changed.get(task.status);
      if (oldId) writeJsonAtomic(this.taskJsonPath(task.id), { ...task, githubStatusOptionId: oldId });
    }
  }

  /** Writes the inferred source into older records, before the inference fallback changes. */
  private stampTaskSources(): void {
    for (const task of this.listAllTasks().tasks) {
      writeJsonAtomicIfChanged(this.taskJsonPath(task.id), task);
    }
    for (const meta of this.listAllWorkers()) {
      writeJsonAtomicIfChanged(path.join(this.workerRunDir(meta.workerId), 'meta.json'), meta);
    }
  }

  private registerOrchestratorConversation(conversationId: string): void {
    try {
      const regPath = path.join(this.pluginDataDir, 'active-orchestrators.json');
      const reg = readJsonSafe<Record<string, string>>(regPath, {});
      reg[conversationId] = this.workstreamDir;
      writeJsonAtomic(regPath, reg);
    } catch {
      // Non-fatal registry update
    }
  }

  taskDir(taskId: string): string {
    return path.join(this.tasksDir, taskId);
  }

  taskJsonPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'task.json');
  }

  taskPlanPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'plan.md');
  }

  /** What people and agents call the task: its Issue number on a GitHub board. */
  taskLabel(ref: string | TaskRecord, project = this.getState().githubProject): string {
    if (typeof ref !== 'string') return taskLabel(ref, project);
    const task = this.readTask(ref);
    return task ? taskLabel(task, project) : ref;
  }

  /** Public tools round-trip list_tasks labels. Sidebars send the IDs in their snapshots. */
  resolveTaskId(ref: string, { preferInternalId = false } = {}): string {
    if (!ref.includes('#')) {
      const { githubProject } = this.getState();
      // While renumbering waits, one task's label can be another task's ID.
      const { tasks } = this.listTasks();
      if (preferInternalId && tasks.some((task) => task.id === ref)) return ref;
      const labeled = tasks.find((task) => taskLabel(task, githubProject) === ref);
      if (labeled) return labeled.id;
      return fs.existsSync(this.taskJsonPath(ref)) ? ref : this.formerDrafts().get(ref) ?? ref;
    }
    const name = this.issueReference(ref);
    const task = this.listTasks().tasks.find(({ githubIssue: issue }) =>
      issue && `${issue.owner}/${issue.repo}#${issue.number}`.toLowerCase() === name);
    if (!task) throw new TaskLookupError(`No task for Issue ${ref} in the active task source. Sync the board with github_sync_tasks, then retry.`);
    return task.id;
  }

  private issueReference(ref: string): string {
    if (!ref.startsWith('#')) return ref.toLowerCase();
    const { owner, repo } = this.getState().githubProject;
    return `${owner}/${repo}${ref}`.toLowerCase();
  }

  /** What became of the drafts that got an Issue. */
  private formerDrafts(): Map<string, string> {
    const drafts = new Map<string, string>();
    const dir = path.join(this.workstreamDir, 'renumbered');
    if (!fs.existsSync(dir)) return drafts;
    for (const entry of fs.readdirSync(dir).sort()) {
      const ids = readJsonSafe<Record<string, string>>(path.join(dir, entry, 'ids.json'), {});
      for (const [from, to] of Object.entries(ids)) if (from.startsWith('DRAFT-')) drafts.set(from, to);
    }
    return drafts;
  }

  /** The ID of a board task until its Issue is open. Never one that another task had. */
  nextDraftId(taken: ReadonlySet<string> = new Set()): string {
    const used = [...taken, ...this.formerDrafts().keys(), ...(fs.existsSync(this.tasksDir) ? fs.readdirSync(this.tasksDir) : [])];
    return `DRAFT-${Math.max(0, ...used.map((id) => Number(/^DRAFT-(\d+)$/.exec(id)?.[1] ?? 0))) + 1}`;
  }

  /** High-water counters keep deleted or migrated IDs from being reused. */
  private idSequencePath(): string {
    return path.join(this.workstreamDir, 'id-sequence.json');
  }

  private readIdHighWater(): { task: number; milestone: number } {
    const raw = readJsonSafe<Record<string, unknown> | null>(this.idSequencePath(), null);
    const read = (value: unknown) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
    return { task: read(raw?.task), milestone: read(raw?.milestone) };
  }

  private recordIdHighWater(kind: 'task' | 'milestone', value: number): void {
    if (!Number.isSafeInteger(value) || value <= 0) return;
    const current = this.readIdHighWater();
    if (current[kind] >= value) return;
    writeJsonAtomic(this.idSequencePath(), { ...current, [kind]: value });
  }

  private scanRenumberedIds(prefix: 'TASK' | 'MILE'): number {
    const dir = path.join(this.workstreamDir, 'renumbered');
    if (!fs.existsSync(dir)) return 0;
    const pattern = new RegExp(`^${prefix}-(\\d+)$`, 'i');
    let maxNum = 0;
    for (const entry of fs.readdirSync(dir)) {
      const ids = readJsonSafe<Record<string, string>>(path.join(dir, entry, 'ids.json'), {});
      for (const [from, to] of Object.entries(ids)) {
        for (const id of [from, to]) {
          const match = pattern.exec(id);
          if (match) maxNum = Math.max(maxNum, Number(match[1]));
        }
      }
    }
    return maxNum;
  }

  nextTaskId(taken: ReadonlySet<string> = new Set()): string {
    let maxNum = Math.max(this.readIdHighWater().task, this.scanRenumberedIds('TASK'));
    const scan = (id: string) => {
      const match = /^TASK-(\d+)$/i.exec(id);
      if (match) maxNum = Math.max(maxNum, Number(match[1]));
    };
    for (const id of taken) scan(id);
    if (fs.existsSync(this.tasksDir)) {
      for (const entry of fs.readdirSync(this.tasksDir)) scan(entry);
    }
    return `TASK-${maxNum + 1}`;
  }

  nextMilestoneId(taken: ReadonlySet<string> = new Set()): string {
    let maxNum = Math.max(this.readIdHighWater().milestone, this.scanRenumberedIds('MILE'));
    const scan = (id: string) => {
      const match = /^MILE-(\d+)$/i.exec(id);
      if (match) maxNum = Math.max(maxNum, Number(match[1]));
    };
    for (const id of taken) scan(id);
    if (fs.existsSync(this.tasksDir)) {
      for (const entry of fs.readdirSync(this.tasksDir)) scan(entry);
    }
    return `MILE-${maxNum + 1}`;
  }

  private newTaskId(source: TaskSource, issue?: GitHubIssueRef | null, milestone = false): string {
    if (source === 'native') {
      if (milestone && !issue) return this.nextMilestoneId();
      return this.nextTaskId();
    }
    if (!issue) return this.nextDraftId();
    // Another task may hold the number until adoptIssueIds sorts it out.
    const wanted = issueTaskId(issue, this.getState().githubProject);
    return fs.existsSync(this.taskDir(wanted)) ? `GH-${issue.number}` : wanted;
  }

  getStatusColumns(tasks?: TaskRecord[]) {
    const { taskSource, githubProject } = this.getState();
    return taskSource === 'native' ? statusColumns(null, []) :
      statusColumns(githubProject.enabled ? githubProject : {}, tasks ?? this.listTasks().tasks);
  }

  // MCP writes require a current destination. Internal lifecycle transitions
  // may retain a missing standard status locally until the board supports it.
  assertWritableStatus(status?: TaskStatus): void {
    if (status === undefined) return;
    const { taskSource, githubProject } = this.getState();
    if (taskSource === 'native' ? isStandardStatus(status) :
      githubProject.enabled && statusIndex(githubProject).byKey.get(status)?.writable) return;
    throw new Error(`Status "${status}" is unavailable or read-only for this task source. Check list_tasks.`);
  }

  private statusChange(source: TaskSource, status: TaskStatus, pending: boolean) {
    if (source === 'native') {
      if (!isStandardStatus(status)) throw new Error('Invalid native task status');
      return {};
    }
    const { githubProject: gh } = this.getState();
    const target = statusIndex(gh).byKey.get(status);
    const unset = !pending && gh.projectId && status === projectStatus(gh.projectId);
    if (!isStandardStatus(status) && (!gh.enabled || (!target?.writable && !unset))) {
      throw new Error('Invalid GitHub Project status');
    }
    return { githubStatusPending: pending, githubStatusOptionId: target?.optionId };
  }

  requestTaskReview(taskId: string): void {
    const task = this.readTask(taskId);
    if (task && !task.githubAutoDone && (task.status === 'todo' || task.status === 'in_progress')) {
      this.updateTask(taskId, { status: 'in_review' });
    }
  }

  createTask(input: CreateTaskInput): TaskRecord {
    return this.withHierarchyLock(() => this.createTaskLocked(input));
  }

  private createTaskLocked(input: CreateTaskInput): TaskRecord {
    const taskSource = input.taskSource ?? this.getTaskSource();
    if (this.sourceView && taskSource !== this.sourceView) throw new Error('Task belongs to another source');
    const milestone = input.milestone === true || input.fields?.milestone === true;
    const nextFields = input.fields ? { ...input.fields } : {};
    if (milestone) nextFields.milestone = true;
    const id = input.id || this.newTaskId(taskSource, input.importedIssue, milestone);
    const tDir = this.taskDir(id);
    if (fs.existsSync(this.taskJsonPath(id)) || this.readTask(id)) {
      throw new Error(`Task ${id} already exists`);
    }
    const status = input.status ?? 'todo';
    const change = this.statusChange(taskSource, status, !input.importedIssue);
    const nextParentTaskId = input.parentTaskId
      ? this.assertParentAssignment(id, input.parentTaskId, taskSource, nextFields.milestone === true)
      : null;
    ensureDir(tDir);
    const planFile = this.taskPlanPath(id);
    if (!fs.existsSync(planFile)) {
      const planContent = [
        `# ${id}: ${input.title}`,
        '',
        '## Goal',
        input.notes || '_Describe the deliverable and user outcome here._',
        '',
        '## Approach',
        '_Outline the implementation strategy before spawning a worker._',
        '',
        '## Choices I made',
        '- _Record autonomous decisions made for the user._',
        '',
        '## Verification',
        '- _Exact tests/commands required to accept this deliverable._',
        '',
        '## Links & Results',
        '- _Attach PRs, handoffs, or shared docs here._',
        '',
      ].join('\n');
      fs.writeFileSync(planFile, planContent, 'utf8');
    }
    const planRel = path.relative(this.workstreamDir, planFile);
    const initialLinks = [...(input.links || [])];
    const hasPlanLink = initialLinks.some((l) => 'document' in l && l.document.path === planRel);
    if (!hasPlanLink) {
      initialLinks.push({ document: { path: planRel, label: 'plan.md' } });
    }
    const timestamp = nowIso();
    const task: TaskRecord = {
      id,
      taskSource,
      title: input.title,
      notes: input.notes || '',
      status,
      ...change,
      stage: input.stage ?? null,
      priority: input.priority || 'Medium',
      parentTaskId: nextParentTaskId,
      fields: nextFields,
      links: this.dedupeLinks(initialLinks),
      githubIssue: input.importedIssue ?? null,
      createdBySessionId: input.createdBySessionId ?? null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    // The default Todo may fill an empty item, but is not a user selection.
    if (taskSource === 'github_project' && !input.importedIssue && input.status === undefined) {
      task.githubStatusRestore = true;
    }
    writeJsonAtomic(this.taskJsonPath(id), task);
    const taskMatch = /^TASK-(\d+)$/i.exec(id);
    if (taskMatch) this.recordIdHighWater('task', Number(taskMatch[1]));
    const milestoneMatch = /^MILE-(\d+)$/i.exec(id);
    if (milestoneMatch) this.recordIdHighWater('milestone', Number(milestoneMatch[1]));
    return task;
  }

  /** Reads a task of either source; use `requireActiveTask` for user and orchestrator actions. */
  readTask(taskId: string): TaskRecord | null {
    const file = this.taskJsonPath(taskId);
    if (fs.existsSync(file)) {
      const task = readJsonSafe<TaskRecord | null>(file, null);
      if (!task) return null;
      return { ...task, taskSource: inferRecordTaskSource(task, this.storedState().taskSource) };
    }
    // Mixed-case references resolve to the existing record on case-insensitive hosts.
    const matches = this.listAllTasks().tasks.filter((task) => sameTaskId(task.id, taskId));
    return matches.length === 1 ? matches[0] : null;
  }

  requireActiveTask(taskId: string): TaskRecord {
    const task = this.readTask(taskId);
    if (!task) throw new TaskLookupError(`Task ${taskId} not found`);
    const active = this.getTaskSource();
    if (task.taskSource !== active) {
      throw new TaskLookupError(
        `Task ${taskId} belongs to ${taskSourceLabel(task.taskSource)}, but the active task source is ${taskSourceLabel(active)}.`
      );
    }
    return task;
  }

  /** Validates a parent reference and returns the parent's canonical stored ID. */
  private assertParentAssignment(
    taskId: string,
    parentTaskId: string | null | undefined,
    source: TaskSource,
    isMilestone: boolean
  ): string {
    if (!parentTaskId) return '';
    if (sameTaskId(parentTaskId, taskId)) {
      throw new Error(`Task ${taskId} cannot be its own parent.`);
    }
    const parent = this.readTask(parentTaskId);
    if (!parent) {
      throw new Error(`Parent task ${parentTaskId} not found.`);
    }
    const parentId = parent.id;
    if (sameTaskId(parentId, taskId)) {
      throw new Error(`Task ${taskId} cannot be its own parent.`);
    }
    const seen = new Set<string>();
    let cursor: string | null | undefined = parentId;
    while (cursor) {
      if (sameTaskId(cursor, taskId)) {
        throw new Error(`Assigning ${taskId} to ${parentId} would create a parent cycle.`);
      }
      const key = cursor.toLowerCase();
      if (seen.has(key)) {
        throw new Error(`The parent chain of ${parentId} contains a cycle.`);
      }
      seen.add(key);
      const record: TaskRecord | null = sameTaskId(cursor, parentId) ? parent : this.readTask(cursor);
      cursor = record?.parentTaskId ?? null;
    }
    if (parent.taskSource !== source) {
      throw new Error(
        `Parent task ${parentId} belongs to ${taskSourceLabel(parent.taskSource)}; a task and its parent must share one task source.`
      );
    }
    if (isMilestone) {
      throw new Error(
        `Milestones cannot be nested: task ${taskId} is a milestone and cannot belong to parent task ${parentId}.`
      );
    }
    // Only GitHub Project imports may carry nested sub-issue hierarchies.
    // Native tasks stay one level deep even when they link a GitHub Issue.
    const current = this.readTask(taskId);
    const importedHierarchy =
      source === 'github_project' && (Boolean(parent.githubIssue) || Boolean(current?.githubIssue));
    if (importedHierarchy) return parentId;
    if (parent.parentTaskId) {
      throw new Error(
        `Milestones cannot be nested: parent task ${parentId} already belongs to ${parent.parentTaskId}.`
      );
    }
    const hasChildren = this.listAllTasks().tasks.some(
      (task) =>
        !sameTaskId(task.id, taskId) &&
        task.taskSource === source &&
        sameTaskId(task.parentTaskId, taskId)
    );
    if (hasChildren) {
      throw new Error(`Task ${taskId} has child tasks and cannot belong to parent task ${parentId}.`);
    }
    return parentId;
  }

  /** Tasks of the active source only. */
  listTasks(statuses?: TaskStatus[]): { tasks: TaskRecord[]; unreadable: Array<{ id: string; reason: string }> } {
    const active = this.getTaskSource();
    const all = this.listAllTasks(statuses);
    return { tasks: all.tasks.filter((t) => t.taskSource === active), unreadable: all.unreadable };
  }

  listAllTasks(statuses?: TaskStatus[]): { tasks: TaskRecord[]; unreadable: Array<{ id: string; reason: string }> } {
    const active = this.storedState().taskSource;
    const tasks: TaskRecord[] = [];
    const unreadable: Array<{ id: string; reason: string }> = [];
    if (!fs.existsSync(this.tasksDir)) return { tasks, unreadable };
    for (const entry of fs.readdirSync(this.tasksDir)) {
      const fullDir = path.join(this.tasksDir, entry);
      if (!fs.statSync(fullDir).isDirectory()) continue;
      const jsonFile = path.join(fullDir, 'task.json');
      if (!fs.existsSync(jsonFile)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as TaskRecord;
        if (!statuses || statuses.length === 0 || statuses.includes(parsed.status)) {
          tasks.push({ ...parsed, taskSource: inferRecordTaskSource(parsed, active) });
        }
      } catch (err) {
        unreadable.push({
          id: entry,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }
    tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return { tasks, unreadable };
  }

  updateTask(taskId: string, input: UpdateTaskInput): TaskRecord {
    return withStreamMutationLock(this.workstreamDir, () => {
      const lockId = this.readTask(taskId)?.id ?? taskId;
      const run = (): TaskRecord => this.withTaskLock(lockId, () => this.updateTaskLocked(taskId, input));
      const hierarchyChanged = input.parentTaskId !== undefined ||
        Boolean(input.fields && Object.prototype.hasOwnProperty.call(input.fields, 'milestone'));
      return hierarchyChanged ? this.withHierarchyLock(run) : run();
    });
  }

  private withHierarchyLock<T>(run: () => T): T {
    return withStreamMutationLock(this.workstreamDir, () => {
      const unlock = lockFileSync(this.workstreamDir, 'tasks-hierarchy');
      try {
        return run();
      } finally {
        unlock();
      }
    });
  }

  private withTaskLock<T>(taskId: string, run: () => T): T {
    const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(taskId) ? taskId : crypto.createHash('sha256').update(taskId).digest('hex');
    const unlock = lockFileSync(this.workstreamDir, 'task-' + safeId);
    try {
      return run();
    } finally {
      unlock();
    }
  }

  private updateTaskLocked(taskId: string, input: UpdateTaskInput): TaskRecord {
    const existing = this.sourceView ? this.requireActiveTask(taskId) : this.readTask(taskId);
    if (!existing) throw new Error(`Task ${taskId} not found`);

    const nextFields = { ...existing.fields };
    if (input.fields) {
      for (const [k, v] of Object.entries(input.fields)) {
        if (v === null) {
          delete nextFields[k];
        } else {
          nextFields[k] = v;
        }
      }
      if (Object.keys(nextFields).length > 24) {
        throw new Error('Task fields map cannot exceed 24 keys');
      }
    }
    let nextParentTaskId =
      input.parentTaskId !== undefined ? input.parentTaskId : existing.parentTaskId ?? null;
    const parentInputChanged = input.parentTaskId !== undefined;
    const milestoneInputChanged = Boolean(
      input.fields && Object.prototype.hasOwnProperty.call(input.fields, 'milestone')
    );

    let links = [...existing.links];
    if (input.removeLinks && input.removeLinks.length > 0) {
      const removeKeys = new Set(input.removeLinks.map(linkKey));
      links = links.filter((l) => !removeKeys.has(linkKey(l)));
    }
    if (input.addLinks && input.addLinks.length > 0) {
      links = this.dedupeLinks([...links, ...input.addLinks]);
    }

    if (nextParentTaskId && (parentInputChanged || milestoneInputChanged)) {
      nextParentTaskId = this.assertParentAssignment(
        existing.id,
        nextParentTaskId,
        existing.taskSource,
        nextFields.milestone === true
      );
    } else if (nextParentTaskId) {
      const parent = this.readTask(nextParentTaskId);
      if (parent) nextParentTaskId = parent.id;
    }

    if (input.startIfTodo && existing.status === 'todo' && input.status === undefined) {
      input = { ...input, status: 'in_progress' };
    }
    const status = input.status ?? existing.status;
    // Only an explicit selection can replace a pinned ID for the same key.
    const reselect = existing.taskSource === 'github_project' && input.status === existing.status &&
      input.githubStatusPending === undefined && !input.preserveUpdatedAt;
    const column = reselect ? statusIndex(this.getState().githubProject).byKey.get(status) : undefined;
    const retry = column?.writable && (existing.githubStatusPending || !isCurrentStatus(existing, column));
    const issue = input.githubIssue !== undefined ? input.githubIssue : existing.githubIssue;
    let change: Pick<TaskRecord, 'githubStatusPending' | 'githubStatusOptionId' | 'githubStatusInferred'> = {};
    if (input.githubStatusPending === false && !issue?.projectItemId) {
      // Rebinding detaches the old board's identity.
      change = { githubStatusPending: false, githubStatusOptionId: undefined };
    } else if (input.githubAutoDone && input.status === undefined) {
      // 自动完成只排队复查远端卡片，不能将本地列当成显式写入目标。
      change = { githubStatusPending: true };
    } else if (input.githubStatusPending === true && status === existing.status && existing.githubStatusOptionId) {
      // Migrating a timestamp-based pending write is not a new selection. The
      // current catalog may already contain a different option with this name.
      change = { githubStatusPending: true };
    } else if (status !== existing.status || input.githubStatusPending !== undefined || retry) {
      change = this.statusChange(existing.taskSource, status, input.githubStatusPending ?? true);
    } else if (existing.taskSource === 'github_project' && existing.githubStatusPending === undefined && !input.preserveUpdatedAt) {
      // Freeze the old comparison before a notes/title edit advances updatedAt.
      const pending = legacyStatusPending(existing);
      change.githubStatusPending = pending;
      // An Issue-only link needs a pull even when the task was clean. Unlike a
      // board switch, it may need to initialize a genuinely missing item.
      if (pending || !existing.githubIssue?.projectItemId) {
        change.githubStatusInferred = true;
        change.githubStatusOptionId = existing.githubStatusOptionId ??
          statusIndex(this.getState().githubProject).byKey.get(status)?.optionId;
      }
    }
    if (existing.githubStatusInferred && change.githubStatusPending !== undefined) {
      change.githubStatusInferred = undefined;
    }
    const updated: TaskRecord = {
      ...existing,
      ...change,
      title: input.title !== undefined ? input.title : existing.title,
      notes: input.notes !== undefined ? input.notes : existing.notes,
      status,
      stage: input.stage !== undefined ? input.stage : existing.stage,
      priority: input.priority !== undefined ? input.priority : existing.priority,
      parentTaskId: nextParentTaskId,
      githubIssue: issue,
      fields: nextFields,
      links,
      updatedAt: input.preserveUpdatedAt ? existing.updatedAt : nowIso(),
    };
    // Preserve recovery across metadata edits and option renames. An explicit
    // selection supersedes it, even when reselecting the same status key.
    if (input.githubAutoDone) {
      updated.githubAutoDone = input.githubAutoDone;
      delete updated.githubStatusRestore;
    }
    if (input.githubStatusRestore) updated.githubStatusRestore = true;
    if (!updated.githubStatusPending || (input.status !== undefined && input.githubStatusPending === undefined)) {
      delete updated.githubStatusRestore;
      delete updated.githubAutoDone;
    }
    writeJsonAtomic(this.taskJsonPath(existing.id), updated);
    return updated;
  }

  deleteTask(taskId: string): { deleted: boolean; files: string[] } {
    return this.withHierarchyLock(() => {
      const lockId = this.readTask(taskId)?.id ?? taskId;
      return this.withTaskLock(lockId, () => this.deleteTaskLocked(lockId));
    });
  }

  private deleteTaskLocked(taskId: string): { deleted: boolean; files: string[] } {
    const tDir = this.taskDir(taskId);
    if (!fs.existsSync(tDir)) return { deleted: false, files: [] };
    for (const task of this.listAllTasks().tasks) {
      if (sameTaskId(task.id, taskId) || !sameTaskId(task.parentTaskId, taskId)) continue;
      if (this.sourceView && task.taskSource !== this.sourceView) continue;
      this.withTaskLock(task.id, () => {
        this.updateTaskLocked(task.id, { parentTaskId: null });
      });
    }
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (fs.statSync(full).isDirectory()) walk(full);
        else files.push(path.relative(this.workstreamDir, full));
      }
    };
    walk(tDir);
    fs.rmSync(tDir, { recursive: true, force: true });
    return { deleted: true, files };
  }

  private dedupeLinks(links: TaskLink[]): TaskLink[] {
    const seen = new Set<string>();
    const out: TaskLink[] = [];
    for (const link of links) {
      const k = linkKey(link);
      if (!seen.has(k)) {
        seen.add(k);
        out.push(link);
      }
    }
    return out;
  }

  getLedger(): LedgerRecord {
    return readJsonSafe<LedgerRecord>(this.ledgerPath, defaultLedger());
  }

  updateLedger(input: {
    progressEstimate?: number;
    current?: string;
    historyEntry?: string;
  }): LedgerRecord {
    const ledger = this.getLedger();
    const next: LedgerRecord = {
      progressEstimate:
        input.progressEstimate !== undefined
          ? Math.max(0, Math.min(100, Math.round(input.progressEstimate)))
          : ledger.progressEstimate,
      current: input.current !== undefined ? input.current : ledger.current,
      history: input.historyEntry
        ? [...ledger.history, { ts: nowIso(), text: input.historyEntry }].slice(-100)
        : ledger.history,
      updatedAt: nowIso(),
    };
    writeJsonAtomic(this.ledgerPath, next);
    return next;
  }

  saveHandoff(record: HandoffRecord): string {
    const file = path.join(this.handoffsDir, `${record.workerId}.json`);
    writeJsonAtomic(file, record);
    return file;
  }

  readHandoff(workerId: string): HandoffRecord | null {
    const file = path.join(this.handoffsDir, `${workerId}.json`);
    return readJsonSafe<HandoffRecord | null>(file, null);
  }

  listHandoffs(): Record<string, HandoffRecord> {
    const result: Record<string, HandoffRecord> = {};
    if (!fs.existsSync(this.handoffsDir)) return result;
    for (const entry of fs.readdirSync(this.handoffsDir)) {
      if (!entry.endsWith('.json')) continue;
      const rec = readJsonSafe<HandoffRecord | null>(path.join(this.handoffsDir, entry), null);
      if (rec) result[rec.workerId] = rec;
    }
    return result;
  }

  workerRunDir(workerId: string): string {
    return path.join(this.runsDir, workerId);
  }

  saveWorkerMeta(meta: WorkerRunMeta, options?: { preserveUpdatedAt?: boolean }): void {
    withStreamMutationLock(this.workstreamDir, () => {
      const next = options?.preserveUpdatedAt ? meta : { ...meta, updatedAt: nowIso() };
      writeJsonAtomic(path.join(this.workerRunDir(meta.workerId), 'meta.json'), next);
    });
  }

  // Acknowledgement is not worker activity. Advancing updatedAt here would
  // let an older run displace the active run for the same task in Wave.
  ackTerminalWorker(workerId: string, finishedAt?: string | null): WorkerRunMeta {
    const meta = this.requireActiveWorker(workerId);
    if (
      hasWorkerResult(meta) &&
      !meta.orchestratorNotified &&
      (finishedAt === undefined || (meta.finishedAt ?? null) === finishedAt)
    ) {
      meta.orchestratorNotified = true;
      this.saveWorkerMeta(meta, { preserveUpdatedAt: true });
    }
    return meta;
  }

  /** Reads a worker of either source; use `requireActiveWorker` for user and orchestrator actions. */
  readWorkerMeta(workerId: string): WorkerRunMeta | null {
    const meta = readJsonSafe<WorkerRunMeta | null>(
      path.join(this.workerRunDir(workerId), 'meta.json'),
      null
    );
    return meta ? this.withTaskSource(meta, this.storedState().taskSource) : null;
  }

  private withTaskSource(meta: WorkerRunMeta, active: TaskSource): WorkerRunMeta {
    if (isTaskSource(meta.taskSource)) return meta;
    return { ...meta, taskSource: this.readTask(meta.taskId)?.taskSource ?? active };
  }

  requireActiveWorker(workerId: string): WorkerRunMeta {
    const meta = this.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    const active = this.getTaskSource();
    if (meta.taskSource !== active) {
      throw new Error(
        `Worker ${workerId} belongs to ${taskSourceLabel(meta.taskSource)}, but the active task source is ${taskSourceLabel(active)}.`
      );
    }
    return meta;
  }

  /** Workers of the active source only. */
  listWorkers(): WorkerRunMeta[] {
    const active = this.getTaskSource();
    return this.listAllWorkers().filter((w) => w.taskSource === active);
  }

  private readWorkerRecords(active: TaskSource): WorkerRunMeta[] {
    const workers: WorkerRunMeta[] = [];
    if (!fs.existsSync(this.runsDir)) return workers;
    for (const entry of fs.readdirSync(this.runsDir)) {
      const meta = readJsonSafe<WorkerRunMeta | null>(
        path.join(this.runsDir, entry, 'meta.json'),
        null
      );
      if (meta && meta.workerId === entry) workers.push(this.withTaskSource(meta, active));
    }
    return workers;
  }

  listAllWorkers(): WorkerRunMeta[] {
    const active = this.getTaskSource();
    const workers = this.readWorkerRecords(this.sourceView ? this.storedState().taskSource : active);
    reconcileWorkers(this, workers.filter(w => w.taskSource === active && w.status === 'running'));
    workers.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return workers;
  }

  private streamStores(): Array<{ workstreamId: string; store: WorkstreamStore }> {
    const manifest = readWorkspaceManifest(this.workspaceRoot);
    if (!manifest) {
      return [{ workstreamId: this.workstreamId ?? DEFAULT_STREAM_ID, store: this }];
    }
    return manifest.streams.map((stream) => ({
      workstreamId: stream.id,
      store: stream.id === this.workstreamId
        ? this
        : new WorkstreamStore({
            workspaceRoot: this.workspaceRoot,
            pluginDataDir: this.pluginDataDir,
            workstreamId: stream.id,
            createIfMissing: false,
          }),
    }));
  }

  /** Every stream's workers, across both task sources. */
  listWorkspaceWorkerRecords(): WorkspaceWorkerRecord[] {
    return this.streamStores().flatMap(({ workstreamId, store }) =>
      store.listAllWorkers().map((worker) => ({
        worker,
        workstreamId,
        runDir: store.workerRunDir(worker.workerId),
      })));
  }

  /** State of every stream in this workspace, in manifest order. */
  listWorkspaceStreamStates(): Array<{ workstreamId: string; state: WorkstreamState }> {
    return this.streamStores().map(({ workstreamId, store }) => ({
      workstreamId,
      state: store.getState(),
    }));
  }

  // A terminal task may still have active workers. Respect explicit unarchives too.
  archiveTerminalWorkersForTask(taskId: string): number {
    return this.archiveTerminalWorkers(taskId, this.listWorkers());
  }

  private archiveTerminalWorkers(taskId: string, workers: WorkerRunMeta[]): number {
    let archived = 0;
    for (const meta of workers) {
      if (meta.taskId !== taskId) continue;
      if (!TERMINAL_WORKER_STATUSES.has(meta.status)) continue;
      if (meta.archived === true || meta.archived === false) continue;
      meta.archived = true;
      meta.orchestratorNotified = true;
      this.saveWorkerMeta(meta);
      archived += 1;
    }
    return archived;
  }

  workerEventsPath(workerId: string): string {
    return path.join(this.workerRunDir(workerId), 'events.jsonl');
  }

  appendWorkerEvent(workerId: string, event: Record<string, unknown>): void {
    const file = this.workerEventsPath(workerId);
    ensureDir(path.dirname(file));
    fs.appendFileSync(file, JSON.stringify({ ts: nowIso(), ...event }) + '\n', 'utf8');
  }

  readWorkerLogs(workerId: string, tail = 80): string[] {
    const file = this.workerEventsPath(workerId);
    if (!fs.existsSync(file)) return [];
    const lines = fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    return lines.slice(-Math.max(1, Math.min(500, tail)));
  }

  getProfiles(): WorkerProfilesConfig {
    const template = readGlobalProfiles(this.pluginDataDir);
    if (!this.isInitialized()) return template;
    const project = readJsonSafe<Partial<WorkerProfilesConfig> | null>(this.profilesPath, null);
    return { ...projectFields(project, template), uiLanguage: template.uiLanguage };
  }

  updateProfiles(patch: ProfilePatch): WorkerProfilesConfig {
    const projectChange = hasProjectFields(patch);
    if (projectChange && !this.isInitialized()) throw new Error('Initialize the project before saving profiles.');
    if (patch.uiLanguage !== undefined) {
      updateGlobalProfiles(this.pluginDataDir, { uiLanguage: patch.uiLanguage });
    }
    if (projectChange) {
      writeJsonAtomic(this.profilesPath, patchProjectFields(this.getProfiles(), patch));
    }
    return this.getProfiles();
  }

  resolveProfileForRole(role: WorkerRole): WorkerProfileSelection {
    const profiles = this.getProfiles();
    if (role !== 'default' && profiles.roleOverrides[role]) {
      return profiles.roleOverrides[role]!;
    }
    return profiles.defaultProfile;
  }

  listQuestionSets(): PendingQuestionSet[] {
    return readJsonSafe<PendingQuestionSet[]>(this.questionsPath, []);
  }

  private questionsForWrite(): PendingQuestionSet[] {
    // A failed read must not turn the next enqueue into a replacement of the whole Inbox.
    const sets = fs.existsSync(this.questionsPath) ? JSON.parse(fs.readFileSync(this.questionsPath, 'utf8')) : [];
    if (!Array.isArray(sets)) throw new Error('Invalid pending question list');
    return sets;
  }

  /** Keep resolution, review edits and optional enqueue together while task IDs cannot move. */
  withQuestionQueue<T>(run: (enqueue: (input: QueueQuestionsInput) => PendingQuestionSet) => T): T {
    return withInboxLock(this.workstreamDir, () => run(input => this.queueQuestionsLocked(input)));
  }

  queueQuestions(input: QueueQuestionsInput & { rawTaskRef?: string }): PendingQuestionSet {
    return this.withQuestionQueue(enqueue => {
      // Public references name Issues. Internal callers already have a local ID.
      if (!input.rawTaskRef) return enqueue(input);
      const taskId = this.resolveTaskId(input.rawTaskRef);
      if (this.readTask(taskId)) this.requireActiveTask(taskId);
      const set = enqueue({ ...input, taskId });
      this.requestTaskReview(taskId);
      return set;
    });
  }

  private queueQuestionsLocked(input: QueueQuestionsInput): PendingQuestionSet {
    const sets = this.questionsForWrite();
    const task = input.taskId ? this.readTask(input.taskId) : null;
    const created: PendingQuestionSet = {
      prUrls: task?.links.flatMap(link => 'pr_url' in link ? [link.pr_url] : []) ?? [],
      id: `q_${crypto.randomBytes(4).toString('hex')}`,
      owner: input.owner || 'orchestrator',
      threadId: input.threadId ?? null,
      taskId: input.taskId ?? null,
      status: 'pending',
      questions: input.questions,
      createdAt: nowIso(),
      resolvedAt: null,
    };
    sets.push(created);
    writeJsonAtomic(this.questionsPath, sets);
    return created;
  }

  answerQuestionSet(
    questionSetId: string,
    answers: NonNullable<PendingQuestionSet['answers']>,
    { requirePending = false } = {}
  ): PendingQuestionSet {
    return withInboxLock(this.workstreamDir, () => this.answerQuestionSetLocked(questionSetId, answers, requirePending));
  }

  private answerQuestionSetLocked(
    questionSetId: string, answers: NonNullable<PendingQuestionSet['answers']>, requirePending: boolean, expectedTaskId?: string
  ): PendingQuestionSet {
    const sets = this.questionsForWrite();
    const target = sets.find(s => s.id === questionSetId);
    if (!target) throw new Error(`Question set ${questionSetId} not found`);
    if (this.sourceView) {
      if (target.taskId && this.readTask(target.taskId)) this.requireActiveTask(target.taskId);
      if (target.owner && /^[\w-]+$/.test(target.owner) && this.readWorkerMeta(target.owner)) {
        this.requireActiveWorker(target.owner);
      }
    }
    if (target.status !== 'pending' && target.status !== 'answered') {
      throw new Error(`Question set ${questionSetId} is ${target.status}`);
    }
    const normalized = normalizeQuestionAnswers(target, answers);
    if (!normalized) throw new Error('Answers do not match the stored questions or allowed selections.');
    if (target.status === 'answered') {
      if (requirePending) throw new Error(`Question set ${questionSetId} already consumed`);
      if (isDeepStrictEqual(target.answers, normalized)) return target;
      throw new Error(`Question set ${questionSetId} already answered differently`);
    }
    if (expectedTaskId && target.taskId !== expectedTaskId) {
      throw new StaleApprovalError('Task ID changed. Approval is still pending. Refresh before delivery.');
    }
    target.status = 'answered';
    target.answers = normalized;
    target.resolvedAt = nowIso();
    writeJsonAtomic(this.questionsPath, sets);
    return target;
  }

  // Always acquire Inbox before a task. Only synchronous disk work runs under these locks.
  private withDeliveryTask<T>(ref: string | DeliveryIdentity, run: (task: TaskRecord, identity: DeliveryIdentity) => T): T {
    return withInboxLock(this.workstreamDir, () => {
      const target = typeof ref === 'string' ? ref : ref.issue ?? ref.id;
      const lookup = target.includes('#') ? this.issueReference(target) : target;
      const id = this.resolveTaskId(lookup, { preferInternalId: true });
      return this.withTaskLock(id, () => {
        const task = this.requireActiveTask(id);
        const current = deliveryIdentity(task);
        const changed = typeof ref === 'string'
          ? lookup.includes('#') && current.issue !== lookup
          : current.createdAt !== ref.createdAt || current.taskSource !== ref.taskSource ||
            current.issue !== ref.issue || (!ref.issue && current.id !== ref.id);
        if (!current.createdAt || current.id !== id || changed) {
          throw new StaleApprovalError('Task identity changed. Refresh before delivery.');
        }
        if (task.links.some(link => 'pr_url' in link)) {
          throw new StaleApprovalError(`Task ${id} has a linked pull request. Review the PR before delivery.`);
        }
        return run(task, current);
      });
    });
  }

  claimTaskDelivery(ref: string, approval?: { id: string; answers: NonNullable<PendingQuestionSet['answers']> }): DeliveryIdentity {
    return this.withDeliveryTask(ref, (task, identity) => {
      if (approval) this.answerQuestionSetLocked(approval.id, approval.answers, true, task.id);
      return identity;
    });
  }

  readDeliveryTask(identity: DeliveryIdentity): TaskRecord {
    return this.withDeliveryTask(identity, task => task);
  }

  completeDeliveryTask(identity: DeliveryIdentity): TaskRecord {
    return this.withDeliveryTask(identity, task => {
      const done = task.status === 'done' ? task : this.updateTaskLocked(task.id, { status: 'done' });
      // Keep archive IDs stable without probing running processes under the locks.
      const workers = this.readWorkerRecords(task.taskSource).filter(w => w.taskSource === task.taskSource);
      this.archiveTerminalWorkers(task.id, workers);
      return done;
    });
  }

  withdrawQuestionSet(questionSetId: string): PendingQuestionSet {
    return withInboxLock(this.workstreamDir, () => {
      const sets = this.questionsForWrite();
      const target = sets.find(s => s.id === questionSetId);
      if (!target) throw new Error(`Question set ${questionSetId} not found`);
      if (target.status === 'withdrawn') return target;
      if (target.status !== 'pending') throw new Error(`Question set ${questionSetId} is ${target.status}`);
      target.status = 'withdrawn';
      target.resolvedAt = nowIso();
      writeJsonAtomic(this.questionsPath, sets);
      return target;
    });
  }

  listAttentionItems(): AttentionItem[] {
    return readJsonSafe<AttentionItem[]>(this.attentionPath, []);
  }

  addAttentionItem(input: {
    note: string;
    target: string;
    threadId?: string | null;
    taskId?: string | null;
  }): AttentionItem {
    const relTarget = input.target.replace(/^document:\/\//, '').split('#')[0];
    const candidates = [
      path.join(this.workstreamDir, relTarget),
      path.join(this.sharedDir, relTarget),
      path.join(this.workspaceRoot, relTarget),
    ];
    const resolvedPath = candidates.find((p) => fs.existsSync(p)) || candidates[0];
    const items = this.listAttentionItems();
    const item: AttentionItem = {
      id: `att_${crypto.randomBytes(4).toString('hex')}`,
      note: input.note,
      target: input.target,
      resolvedPath,
      threadId: input.threadId ?? null,
      taskId: input.taskId ?? null,
      dismissed: false,
      createdAt: nowIso(),
    };
    items.unshift(item);
    writeJsonAtomic(this.attentionPath, items);
    return item;
  }

  dismissAttentionItem(id: string): AttentionItem {
    const items = this.listAttentionItems();
    const item = items.find((i) => i.id === id);
    if (!item) throw new Error(`Attention item ${id} not found`);
    if (this.sourceView && item.taskId && this.readTask(item.taskId)) this.requireActiveTask(item.taskId);
    item.dismissed = true;
    writeJsonAtomic(this.attentionPath, items);
    return item;
  }

  postThreadUpdate(input: {
    text: string;
    threadId?: string | null;
    author?: ThreadPost['author'];
    attachments?: string[];
  }): ThreadPost {
    const id = `msg_${crypto.randomBytes(4).toString('hex')}`;
    const matches = [...input.text.matchAll(/`((?:TASK|MILE)-[1-9][0-9]*)`/g)].map((m) => m[1]);
    const post: ThreadPost = {
      id,
      threadId: input.threadId || id,
      author: input.author || 'orchestrator',
      text: input.text,
      taskIds: [...new Set(matches)],
      attachments: input.attachments,
      createdAt: nowIso(),
    };
    ensureDir(path.dirname(this.threadsPath));
    fs.appendFileSync(this.threadsPath, JSON.stringify(post) + '\n', 'utf8');
    return post;
  }

  listThreadPosts(limit = 200): ThreadPost[] {
    if (!fs.existsSync(this.threadsPath)) return [];
    const lines = fs
      .readFileSync(this.threadsPath, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    const out: ThreadPost[] = [];
    for (const line of lines.slice(-limit)) {
      try {
        out.push(JSON.parse(line) as ThreadPost);
      } catch {
        // Ignore malformed line
      }
    }
    return out;
  }

  listSharedFiles(): SharedFileEntry[] {
    const files: SharedFileEntry[] = [];
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir)) {
        const full = path.join(dir, entry);
        const st = fs.lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (this.sourceView && dir === this.sharedDir && st.isDirectory()) {
          const task = this.readTask(entry);
          if (task && task.taskSource !== this.sourceView) continue;
        }
        if (st.isDirectory()) walk(full);
        else {
          files.push({
            relativePath: path.relative(this.sharedDir, full),
            absolutePath: full,
            sizeBytes: st.size,
            updatedAt: st.mtime.toISOString(),
          });
        }
      }
    };
    walk(this.sharedDir);
    files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return files;
  }

  /**
   * Snapshot lists scoped to the active task source. Entries that name no task
   * (or a deleted one) are kept.
   */
  readActiveSourceView(allWorkers = this.listAllWorkers(), { brief = false } = {}) {
    const active = this.getTaskSource();
    const allTasks = this.listAllTasks().tasks;
    const hiddenTasks = new Set(allTasks.filter((t) => t.taskSource !== active).map((t) => t.id));
    const hiddenWorkers = new Set(allWorkers.filter((w) => w.taskSource !== active).map((w) => w.workerId));
    const shows = (taskId?: string | null) => !taskId || !hiddenTasks.has(taskId);
    return {
      tasks: allTasks.filter((t) => !hiddenTasks.has(t.id)),
      workers: allWorkers.filter((w) => !hiddenWorkers.has(w.workerId)),
      handoffs: brief ? {} : Object.fromEntries(
        Object.entries(this.listHandoffs()).filter(
          ([workerId, record]) => !hiddenWorkers.has(workerId) && shows(record.taskId)
        )
      ),
      pendingQuestions: this.listQuestionSets().filter((q) => shows(q.taskId) && !hiddenWorkers.has(q.owner)),
      attentionItems: this.listAttentionItems().filter((a) => shows(a.taskId)),
      // A post about both sources stays visible.
      threads: brief ? [] : this.listThreadPosts(200).filter((p) => !p.taskIds?.length || p.taskIds.some(shows)),
    };
  }

  computeWaitingTaskIds(workers: WorkerRunMeta[], questions: PendingQuestionSet[]): string[] {
    const ids = new Set<string>();
    for (const w of workers) {
      if (w.status === 'waiting') ids.add(w.taskId);
    }
    for (const q of questions) {
      if (q.status === 'pending' && q.taskId) ids.add(q.taskId);
    }
    return [...ids];
  }
}
