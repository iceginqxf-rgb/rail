#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, HOST, HOST_DESCRIPTOR, isPluginCacheDir, pluginDataDir } from './data-dir.js';
import { getHostDescriptor } from './host-types.js';
import { claimOnOpen, otherOrchestrator, requireOrchestrator, takeOver } from './orchestrator.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  BRIEF_BYTES, briefLedger, briefState, fitTaskPage, taskBrief, workerBrief,
  boundedList, compactSnapshot, compactTranscript, FrameLimitedTransport, handoffSummary,
  jsonBytes, KiB, logTail, preview, taskSummary, workerPriority, workerSummary,
} from './mcp-frame.js';
import { jsonResult, nativeDispatchResult } from './mcp-result.js';
import { z } from 'zod';
import { taskLabels } from './task-label.js';
import { isTerminalStatus, statusColumns } from './task-status.js';
import { approvalRepository, hasMergeAction } from './github/pr-approval.js';
import { GitHubProjectSync } from './github/github-sync.js';
import { ProjectPicker, SELECT_PROJECT_HINT } from './picker.js';
import { projectRoot } from './project-root.js';
import {
  AskQuestionItemSchema,
  CodexServiceTierSchema,
  DelegationModeSchema,
  FieldValueSchema,
  HandoffSubmissionSchema,
  IntegerSchema,
  NonEmptyStringSchema,
  QuestionsSchema,
  ReasoningEffortSchema,
  RoleOverridePatchSchema,
  SkillNameSchema,
  StageSchema,
  TaskRefSchema,
  TaskLinkSchema,
  TaskPrioritySchema,
  TaskStatusSchema,
  toolInputError,
  toolObject,
  UiLanguagePreferenceSchema,
  UrlSchema,
  WorkerProfileSelectionSchema,
  WorkerPromptSchema,
  WorkerProviderSchema,
  WorkerRoleSchema,
  WorkerSkillsSchema,
} from './schemas.js';
import {
  compareTasks,
  defaultGitHubProjectConfig,
  defaultLedger,
  hasProjectFields,
  isDisallowedWorkspaceRoot,
  isPluginInstallDir,
  listKnownProjects,
  readActiveWorkspaceContext,
  readGlobalProfiles,
  resolveWorkspaceFromActiveContext,
  updateGlobalProfiles,
  writeActiveWorkspaceContext,
  WorkstreamStore,
} from './storage.js';
import { hasWorkerResult, isNativeWorker } from './types.js';
import type { HandoffRecord, TaskRecord, WorkerRole, WorkerRunMeta, WorkstreamBrief, WorkstreamSnapshot } from './types.js';
import {
  detectAllClis,
  invalidateCliCache,
  loadAntigravityModels,
  pickBestAvailableProfile,
  startCliInstall,
} from './workers/adapters.js';
import { detectWorkspaceCapabilities, resolveBaseRef } from './workers/capabilities.js';
import { SkillApprovals } from './workers/skill-approvals.js';
import { createDefaultMergePipelineDeps, runMergeAndVerifyPipeline } from './workers/merge-pipeline.js';
import {
  buildValidatorPrompt,
  selectWorkersForListing,
  type WorkerRunner,
} from './workers/runner.js';
import { HostedWorkerRunner } from './workers/hosted-runner.js';
import { parseWorkerTranscript } from './workers/transcript.js';

// The SDK formats validation issues directly into MCP tool errors. Keep this
// configuration in the stdio entry point, out of UI and library consumers.
z.config({ customError: toolInputError });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_URI = 'ui://workstream/app.html';
const bundledUi = path.resolve(__dirname, '..', 'ui', 'index.html');
const DEFAULT_UI_HTML = fs.existsSync(bundledUi)
  ? bundledUi
  : path.resolve(__dirname, '..', '..', 'ui', 'dist', 'index.html');

const webApp = HOST_DESCRIPTOR.uiTier === 'shared-web' ? {
  antigravity: {
    tool: { 'com.google.antigravity/ui': {
      entrypoints: [{ type: 'aux_pane', title: 'Workstream', hideFloatingComposer: true }],
    } },
    resource: undefined,
  },
  'grok-bot': undefined,
  codex: {
    tool: { 'openai/ui': { entrypoints: [{ type: 'thread' }] } },
    resource: { 'openai/widgetShowCodexWidgetInline': true },
  },
}[HOST_DESCRIPTOR.id] : undefined;
const PANE_META = webApp && { ui: { resourceUri: APP_URI }, ...webApp.tool };
const RESOURCE_META = { ui: { prefersBorder: false }, ...webApp?.resource };

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

// === Per-Project Runtime Cache ===

const picker = HOST_DESCRIPTOR.workspaceMode === 'picker' ? new ProjectPicker(pluginDataDir()) : null;
const exposeAppTools = process.env.WORKSTREAM_EXPOSE_APP_TOOLS === undefined
  ? !picker : process.env.WORKSTREAM_EXPOSE_APP_TOOLS === '1';

function withBinding<T>(run: () => Promise<T>) {
  return picker ? picker.serialize(run) : run();
}

interface WorkstreamRuntime {
  store: WorkstreamStore;
  runner: WorkerRunner;
  github: GitHubProjectSync;
}

async function syncLocalChange({ store, github }: WorkstreamRuntime, task: TaskRecord, parentChanged = false) {
  const config = store.getState().githubProject;
  if (!config.enabled || !config.autoSyncOnTaskUpdate) return { task };
  try {
    return { task: await github.syncTask(task, parentChanged) };
  } catch (error) {
    // Issue creation may have succeeded before the project edit failed.
    return { task: store.readTask(task.id) ?? task, syncError: String(error) };
  }
}

const runtimes = new Map<string, WorkstreamRuntime>();

function createRuntime(store: WorkstreamStore): WorkstreamRuntime {
  return {
    store,
    // Both stdio servers can disappear while the CLI still needs a reader for its pipes.
    runner: new HostedWorkerRunner(store),
    github: new GitHubProjectSync(store),
  };
}

function getOrCreateRuntime(
  workspaceRoot: string,
  opts?: { createIfMissing?: boolean }
): WorkstreamRuntime {
  const resolved = path.resolve(workspaceRoot);
  const dataDir = pluginDataDir();
  if (opts?.createIfMissing === false) {
    const stateFile = path.join(resolved, DATA_DIR, 'state.json');
    if (!fs.existsSync(stateFile)) {
      // Ephemeral read-only runtime: never create directories on disk.
      return createRuntime(
        new WorkstreamStore({ workspaceRoot: resolved, pluginDataDir: dataDir, createIfMissing: false })
      );
    }
  }
  const cached = runtimes.get(resolved);
  if (cached) return cached;
  const runtime = createRuntime(
    new WorkstreamStore({ workspaceRoot: resolved, pluginDataDir: dataDir })
  );
  runtimes.set(resolved, runtime);
  scheduleWorktreeRelease(runtime);
  return runtime;
}

const RELEASE_DELAY_MS = 30 * 1000;
const RELEASE_INTERVAL_MS = 10 * 60 * 1000;

// What to release follows from the records on disk, so a restart needs no queue
// to pick up where the last server stopped. The first pass is that catch-up.
function scheduleWorktreeRelease({ runner }: WorkstreamRuntime): void {
  const release = async () => {
    try {
      for (const { workerId, status, reason } of await runner.releaseAbandonedWorktrees()) {
        if (status === 'failed') console.error(`Worktree of ${workerId} not released: ${reason}`);
      }
    } catch (err) {
      console.error('Worktree release failed:', err);
    }
  };
  setTimeout(release, RELEASE_DELAY_MS).unref();
  setInterval(release, RELEASE_INTERVAL_MS).unref();
}

// === Workspace Resolution ===

// Claude Code runs one server per session and names its directory. That names the
// project for good: the roots can point at a session worktree, whose .workstream
// would be lost, and active-context.json may belong to a session in another project.
const sessionDir = HOST_DESCRIPTOR.workspaceMode === 'host-bound' ? process.env.WORKSTREAM_PROJECT_DIR : undefined;
const sessionProject = sessionDir && path.isAbsolute(sessionDir) ? explicitRoot(sessionDir) : null;

/** An explicit workspaceRoot. Claude may name the worktree it works in. */
function explicitRoot(workspaceRoot: string): string {
  return sessionDir === undefined || isPluginCacheDir(workspaceRoot)
    ? path.resolve(workspaceRoot) : projectRoot(workspaceRoot);
}

/** The project that this session opened by name, for a session whose own folder is gone. */
let openedProject: string | null = null;

function sessionWorkspace(): string | null {
  return [sessionProject, openedProject].find((root) => root && fs.existsSync(root)) ?? null;
}

let cachedHostRoot: string | null | undefined;
const HOST_ROOT_CACHE_TTL_MS = 350;
let hostRootCacheAt = 0;

function onRootsChanged(): void {
  cachedHostRoot = undefined;
  hostRootCacheAt = 0;
}

function registerRootsListener(): void {
  try {
    const inner = server.server as unknown as {
      onnotification?: (method: string, listener: () => void) => void;
      _transport?: { onmessage?: unknown };
    };
    if (typeof inner.onnotification === 'function') {
      inner.onnotification('notifications/roots/list_changed', () => onRootsChanged());
      return;
    }
    // SDK Protocol stores handlers keyed by method; setNotificationHandler is
    // the public path but requires a schema. Fall back to the raw handler map.
    const proto = server.server as unknown as {
      setNotificationHandler?: (schema: unknown, handler: () => void) => void;
      _requestHandlers?: Map<string, unknown>;
      _notificationHandlers?: Map<string, unknown>;
    };
    if (proto._notificationHandlers instanceof Map) {
      proto._notificationHandlers.set('notifications/roots/list_changed', () => onRootsChanged());
    }
  } catch {
    // Notification subscription is best-effort.
  }
}

async function resolveHostRootWorkspace(opts?: { forceFresh?: boolean }): Promise<string | null> {
  const now = Date.now();
  if (!opts?.forceFresh && cachedHostRoot !== undefined && now - hostRootCacheAt < HOST_ROOT_CACHE_TTL_MS) {
    return cachedHostRoot;
  }
  try {
    const caps = server.server.getClientCapabilities?.();
    const rootsCap = caps && 'roots' in caps ? caps.roots : undefined;
    if (!rootsCap) {
      cachedHostRoot = null;
      hostRootCacheAt = now;
      return null;
    }
    const result = await Promise.race([
      server.server.listRoots(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 350)),
    ]);
    if (!result || !Array.isArray(result.roots)) {
      cachedHostRoot = null;
      hostRootCacheAt = now;
      return null;
    }
    for (const root of result.roots) {
      const uri = root?.uri;
      if (typeof uri === 'string' && uri.startsWith('file://')) {
        const p = fileURLToPath(uri);
        cachedHostRoot = p;
        hostRootCacheAt = now;
        return p;
      }
    }
    cachedHostRoot = null;
    hostRootCacheAt = now;
    return null;
  } catch {
    cachedHostRoot = null;
    hostRootCacheAt = now;
    return null;
  }
}

const pluginRoots = [
  process.env.PLUGIN_ROOT,
  path.resolve(__dirname, '..', '..'),
].filter(Boolean) as string[];

/**
 * Workspace for the sidebar entry points: the explicit path or the host's MCP
 * roots. Only a host without the roots capability falls back to
 * active-context.json, its sole way to learn the project, and callers opt into
 * that fallback with `acceptActiveContextAfter`: the context only binds when
 * its updatedAt is a valid timestamp not earlier than the caller's gate, so a
 * panel never hijacks a project left over from a previous conversation. A
 * roots-capable host that reports none stays unbound, and cwd is never used
 * because the server process outlives conversations. Callers apply
 * isDisallowedWorkspaceRoot.
 */
function activeContextMeetsGate(updatedAt: string | undefined, acceptAfter: string): boolean {
  const gate = Date.parse(acceptAfter);
  if (Number.isNaN(gate) || !updatedAt) return false;
  const ts = Date.parse(updatedAt);
  if (Number.isNaN(ts)) return false;
  return ts >= gate;
}

async function resolveSidebarWorkspace(
  explicitWorkspaceRoot?: string,
  opts?: { acceptActiveContextAfter?: string }
): Promise<string | null> {
  if (picker) return picker.resolve(explicitWorkspaceRoot);
  if (explicitWorkspaceRoot) {
    const resolved = explicitRoot(explicitWorkspaceRoot);
    return fs.existsSync(resolved) ? resolved : null;
  }
  if (sessionDir !== undefined) return sessionWorkspace();
  if (!server.server.getClientCapabilities()?.roots) {
    if (!opts?.acceptActiveContextAfter) return null;
    const ctx = readActiveWorkspaceContext(pluginDataDir());
    if (!activeContextMeetsGate(ctx?.updatedAt, opts.acceptActiveContextAfter)) return null;
    const resolution = resolveWorkspaceFromActiveContext(ctx);
    return resolution.kind === 'bound' ? resolution.workspaceRoot : null;
  }
  const hostRoot = await resolveHostRootWorkspace({ forceFresh: true });
  return hostRoot ? path.resolve(hostRoot) : null;
}

/** Workspace for model-side tools, which may fall back when no root is given. */
async function resolveTargetWorkspace(explicitWorkspaceRoot?: string): Promise<string | null> {
  if (picker) return picker.resolve(explicitWorkspaceRoot);
  // 1. Explicit workspaceRoot always wins, then the session's project in Claude Code.
  if (explicitWorkspaceRoot || sessionDir !== undefined) return resolveSidebarWorkspace(explicitWorkspaceRoot);

  // 2. Host roots BEFORE active-context.json.
  const hostRoot = await resolveHostRootWorkspace();
  if (hostRoot) return path.resolve(hostRoot);

  // 3. Active workspace context (written by track-workspace hook).
  //    No freshness gate: a stale updatedAt still binds as long as the
  //    directory exists, so >5min idle stays connected.
  const resolution = resolveWorkspaceFromActiveContext(readActiveWorkspaceContext(pluginDataDir()));
  if (resolution.kind === 'bound') return resolution.workspaceRoot;
  if (resolution.kind === 'unbound') return null;

  // 4. cwd fallback: only when cwd is NOT the plugin install dir AND has .workstream/state.json.
  const cwd = process.cwd();
  if (!isPluginInstallDir(cwd, pluginRoots) && fs.existsSync(path.join(cwd, DATA_DIR, 'state.json'))) {
    return cwd;
  }

  return null;
}

function nonProjectMessage(dir: string): string {
  if (isPluginCacheDir(dir)) return `“${dir}”是插件缓存目录，请将真实仓库路径作为 workspaceRoot 传入。`;
  return `"${dir}" is a home, root, temp or system directory, not a project folder. Nothing was created. Pass the workspaceRoot of a specific project folder.`;
}

async function requireWorkspaceRoot(explicitWorkspaceRoot?: string): Promise<string> {
  const resolved = await resolveTargetWorkspace(explicitWorkspaceRoot);
  if (!resolved) {
    if (picker) throw new Error(SELECT_PROJECT_HINT);
    throw new Error(
      'No workstream project resolved. Pass workspaceRoot or open the sidebar from a workspace folder.'
    );
  }
  if (isDisallowedWorkspaceRoot(resolved)) throw new Error(nonProjectMessage(resolved));
  return resolved;
}

async function resolveRuntime(explicitWorkspaceRoot?: string): Promise<WorkstreamRuntime> {
  return openRuntime(await requireWorkspaceRoot(explicitWorkspaceRoot), explicitWorkspaceRoot);
}

/** For the tools by which a conversation plans and delegates. */
async function resolveOrchestratorRuntime(explicitWorkspaceRoot?: string): Promise<WorkstreamRuntime> {
  const runtime = await resolveRuntime(explicitWorkspaceRoot);
  requireOrchestrator(runtime.store);
  return runtime;
}

// Read-only lists must not initialize the store or invoke gh just by opening the sidebar.
async function resolveInitializedRuntime(explicitWorkspaceRoot?: string): Promise<WorkstreamRuntime | null> {
  const resolved = await requireWorkspaceRoot(explicitWorkspaceRoot);
  if (!fs.existsSync(path.join(resolved, DATA_DIR, 'state.json'))) return null;
  return openRuntime(resolved, explicitWorkspaceRoot);
}

function openRuntime(resolved: string, explicitWorkspaceRoot?: string): WorkstreamRuntime {
  const runtime = getOrCreateRuntime(resolved);
  if (!picker && explicitWorkspaceRoot) {
    try {
      const dataDir = pluginDataDir();
      const existing = readActiveWorkspaceContext(dataDir);
      writeActiveWorkspaceContext(dataDir, {
        workspaceRoot: resolved,
        conversationId:
          existing?.workspaceRoot === resolved
            ? (existing.conversationId ?? runtime.store.getState().orchestratorConversationId ?? null)
            : (runtime.store.getState().orchestratorConversationId ?? null),
      });
    } catch {
      // Non-fatal
    }
  }
  return runtime;
}

function unboundState(): WorkstreamSnapshot['state'] {
  const now = new Date().toISOString();
  return {
    active: false, initialized: false, title: 'Workstream', workspaceRoot: '', workstreamDir: '',
    taskSource: 'native', githubProject: defaultGitHubProjectConfig(), createdAt: now, updatedAt: now,
  };
}

function buildEmptyUnboundSnapshot(): WorkstreamSnapshot {
  const dataDir = pluginDataDir();
  const detectedClis = detectAllClis();
  const profiles = readGlobalProfiles(dataDir);
  return {
    state: unboundState(),
    tasks: [],
    waitingTaskIds: [],
    ledger: { ...defaultLedger(), current: 'No workstream project is bound to this conversation.' },
    workers: [],
    handoffs: {},
    pendingQuestions: [],
    pendingQuestionsTotal: 0,
    attentionItems: [],
    attentionItemsTotal: 0,
    threads: [],
    sharedFiles: [],
    profiles: {
      ...profiles,
      defaultProfile: pickBestAvailableProfile(detectedClis, profiles.defaultProfile),
    },
    detectedClis,
    knownProjects: listKnownProjects(dataDir),
    ...(picker && { pickerState: picker.snapshot() }),
    host: HOST,
    ...systemLocale(),
  };
}

function nonProjectResult(dir: string) {
  const snap: WorkstreamSnapshot = {
    ...buildEmptyUnboundSnapshot(),
    workspaceBlockedReason: 'non_project_dir',
  };
  return jsonResult(nonProjectMessage(dir), snap);
}

function buildSnapshot(runtime: WorkstreamRuntime): WorkstreamSnapshot {
  const { store } = runtime;
  const state = store.getState();
  const ghProject = {
    ...state.githubProject,
    syncing: runtime.github.isSyncing(),
  };
  const allWorkers = store.listAllWorkers();
  const { tasks, workers, handoffs, pendingQuestions, attentionItems, threads } =
    store.readActiveSourceView(allWorkers);
  const sharedFiles = store.listSharedFiles();
  const profiles = store.getProfiles();
  const detectedClis = detectAllClis();
  const waitingTaskIds = store.computeWaitingTaskIds(workers, pendingQuestions);
  return compactSnapshot({
    ...(picker && { pickerState: picker.snapshot(store, allWorkers) }),
    state: {
      ...state,
      // 仓库移动后，磁盘记录可能仍保留上次打开时的路径。
      ...(picker && { workspaceRoot: store.workspaceRoot, workstreamDir: store.workstreamDir }),
      githubProject: ghProject,
      initialized: store.isInitialized(),
    },
    tasks: tasks.map(task => ({ ...task, planPath: store.taskPlanPath(task.id) })),
    waitingTaskIds,
    ledger: store.getLedger(),
    workers,
    handoffs: Object.fromEntries(Object.entries(handoffs)
      .filter(([, record]) => record.workerId)
      .map(([id, record]) => [id, runtime.runner.publicHandoff(id, record)])),
    pendingQuestions: [...pendingQuestions, ...skillApprovals(store).cards(profiles.uiLanguage)],
    attentionItems,
    threads,
    sharedFiles,
    profiles: {
      ...profiles,
      defaultProfile: pickBestAvailableProfile(detectedClis, profiles.defaultProfile),
    },
    detectedClis,
    knownProjects: listKnownProjects(pluginDataDir()),
    capabilities: detectWorkspaceCapabilities(store.workspaceRoot),
    host: HOST,
  });
}

function skillApprovals(store: WorkstreamStore): SkillApprovals {
  return new SkillApprovals(store.pluginDataDir, store.workspaceRoot);
}

// Only for app-only tools. The cards show skills that no model may see yet.
function buildSidebarSnapshot(runtime: WorkstreamRuntime): WorkstreamSnapshot {
  return { ...buildSnapshot(runtime), ...systemLocale() };
}

let machineLocale: string | null | undefined;

/** For Claude Code's sidebar. A mod and a server started by an app both see English on any Mac. */
function systemLocale(): { systemLocale?: string } {
  if (webApp) return {};
  if (machineLocale === undefined) {
    machineLocale = null;
    if (process.platform === 'darwin') {
      const { stdout } = spawnSync('/usr/bin/defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 2_000 });
      machineLocale = /[a-z]{2,3}(?:-[A-Za-z0-9]+)*/.exec(stdout ?? '')?.[0] ?? null;
    } else {
      const { LC_ALL, LC_MESSAGES, LANG } = process.env;
      machineLocale = /^[a-z]{2,3}(?:_[A-Z]{2})?/.exec(LC_ALL || LC_MESSAGES || LANG || '')?.[0].replace('_', '-') ?? null;
    }
  }
  return machineLocale ? { systemLocale: machineLocale } : {};
}

function readUiHtml(): string {
  const htmlPath = process.env.WORKSTREAM_UI_HTML || DEFAULT_UI_HTML;
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, 'utf8');
    if (HOST_DESCRIPTOR === getHostDescriptor()) return html;
    return html.replace('<html', `<html data-workstream-host="${HOST}"`);
  }
  return `<!doctype html><html><body><p>Workstream UI bundle not found at ${htmlPath}. Run <code>pnpm build</code>.</p></body></html>`;
}

function acknowledgeDelivered(store: WorkstreamStore, workers: WorkerRunMeta[]) {
  for (const worker of workers) {
    try {
      store.ackTerminalWorker(worker.workerId, worker.finishedAt ?? null);
    } catch {
      // The task source may have changed during the write. Leave the result pending.
    }
  }
}

function ackTerminalWorkersForTask(store: WorkstreamStore, taskId: string): void {
  for (const meta of store.listWorkers()) {
    if (meta.taskId === taskId && hasWorkerResult(meta) && !meta.orchestratorNotified) {
      store.ackTerminalWorker(meta.workerId, meta.finishedAt ?? null);
    }
  }
}

function successfulPredecessor(store: WorkstreamStore, worker: WorkerRunMeta, taskId: string): boolean {
  if (worker.taskId !== taskId || worker.status !== 'completed' || !worker.finishedAt ||
      (worker.role !== 'research' && worker.role !== 'review')) return false;
  const handoff = store.readHandoff(worker.workerId);
  return handoff?.workerId === worker.workerId && handoff.taskId === taskId && handoff.successState === 'success';
}

// Only infer adoption for an unambiguous research -> implementation transition.
function soleResearch(store: WorkstreamStore, taskId: string, excludeId?: string) {
  const unresolved = store.listWorkers().filter(w =>
    w.taskId === taskId && w.workerId !== excludeId &&
    (w.status !== 'completed' || !w.orchestratorNotified)
  );
  if (unresolved.length !== 1 || unresolved[0].role !== 'research') return null;
  return unresolved[0];
}

function reviewedPredecessor(store: WorkstreamStore, taskId: string, role: WorkerRole, reviewedWorkerId?: string) {
  if (reviewedWorkerId) {
    const worker = store.requireActiveWorker(reviewedWorkerId);
    if (!successfulPredecessor(store, worker, taskId)) {
      throw new Error(`Worker ${reviewedWorkerId} must have a successful, completed research or review handoff for ${taskId}.`);
    }
    return worker.orchestratorNotified ? null : worker;
  }
  if (role !== 'implementation' && role !== 'default') return null;
  const worker = soleResearch(store, taskId);
  return worker && successfulPredecessor(store, worker, taskId) ? worker : null;
}

const transport = new FrameLimitedTransport();
const server = new McpServer({
  name: 'harness-workstream',
  version: '0.1.0',
});

registerRootsListener();

if (webApp) {
  server.registerResource(
    'workstream-ui',
    APP_URI,
    {
      title: 'Workstream Control Plane',
      description: 'Right-sidebar control plane for Workstream tasks, workers, inbox, threads, and GitHub Project sync.',
      mimeType: 'text/html;profile=mcp-app',
      _meta: RESOURCE_META,
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: readUiHtml(),
          ...(webApp.resource && { _meta: RESOURCE_META }),
        },
      ],
    })
  );
}

function elsewhereNote(store: WorkstreamStore): string {
  const other = otherOrchestrator(store);
  return other ? ` ${getHostDescriptor(other).displayName} orchestrates it now. To continue here, ask the user, then call take_over_workstream.` : '';
}

function taskBoard(store: WorkstreamStore | undefined, tasks: TaskRecord[]) {
  const columns = store?.getStatusColumns(tasks) ?? statusColumns(null, []);
  const countsByStatus: Record<string, number> = Object.fromEntries(columns.map(c => [c.key, 0]));
  for (const { status } of tasks) countsByStatus[status] = (countsByStatus[status] ?? 0) + 1;
  const doneTasksTotal = countsByStatus.done ?? 0;
  const activeTasksTotal = tasks.length - doneTasksTotal - (countsByStatus.canceled ?? 0);
  return { columns, countsByStatus, totalTasks: tasks.length, activeTasksTotal, doneTasksTotal };
}

function openWorkstreamResult(runtime?: WorkstreamRuntime, blockedDir?: string) {
  const store = runtime?.store;
  const source = store?.getState() ?? unboundState();
  const state = briefState(source, store?.isInitialized() ?? false, runtime?.github.isSyncing() ?? false);
  if (picker && store) state.workspaceRoot = store.workspaceRoot;
  const allWorkers = store?.listAllWorkers() ?? [];
  const { tasks, workers, pendingQuestions, attentionItems } = store?.readActiveSourceView(allWorkers, { brief: true })
    ?? { tasks: [], workers: [], pendingQuestions: [], attentionItems: [] };
  const board = taskBoard(store, tasks);
  const label = taskLabels(tasks, source.githubProject);
  const activeTasks = tasks.filter(t => !isTerminalStatus(t.status)).sort(compareTasks).slice(0, 15).map(t => taskBrief(t, label));
  const { history, ...ledger } = briefLedger(store?.getLedger() ?? { ...defaultLedger(), current: '尚未绑定项目。' }, 3);
  const brief: WorkstreamBrief = {
    state, host: HOST, pickerState: picker?.snapshot(store, allWorkers),
    ...(blockedDir && { workspaceBlockedReason: 'non_project_dir' }),
    ledger: { ...ledger, recentHistory: history }, board,
    activeTasks, activeTasksTruncated: board.activeTasksTotal > activeTasks.length,
    workers: workerBrief(workers, label),
    pendingQuestionsTotal: pendingQuestions.filter(q => q.status === 'pending').length,
    attentionItemsTotal: attentionItems.filter(a => !a.dismissed).length,
  };
  if (!state.active) {
    brief.knownProjects = boundedList(listKnownProjects(pluginDataDir())
      .map(({ workspaceRoot, title }) => ({ workspaceRoot, title: preview(title, 128) })), 4 * KiB);
  }

  if (blockedDir) return jsonResult(nonProjectMessage(blockedDir), brief);
  if (!store) return jsonResult(picker ? SELECT_PROJECT_HINT : '尚未绑定项目，请选择或打开项目。', brief);
  if (!state.initialized) return jsonResult(`项目「${state.title}」尚未初始化，请先初始化 Workstream。`, brief);

  const counts = preview(board.columns.filter(c => board.countsByStatus[c.key])
    .map(c => `${c.label} ${board.countsByStatus[c.key]}`).join('，'), 320);
  const overview = `「${state.title}」${state.taskSource} · ${ledger.progressEstimate}% ${preview(ledger.current, 160)}\n` +
    `共 ${board.totalTasks} 项，未完成 ${board.activeTasksTotal} 项。${counts}\n` +
    `Worker 共 ${workers.length} 个，运行 ${brief.workers.running}，排队 ${brief.workers.pending}，等待 ${brief.workers.waiting}，待复核 ${brief.workers.unreviewed}。` +
    (elsewhereNote(store) || (state.orchestratorHost ? ' 当前宿主负责编排。' : ' 尚未指定编排宿主。'));
  const next = '请确认跟进未完成任务还是新建任务。用 list_tasks 分页，read_task 查看详情，list_workers 复核交付。';
  const render = (lines: string[]) => jsonResult([overview, ...lines, next].join('\n'), brief);

  // 从完整响应扣除固定部分，保留所有计数，再为 Worker 和任务分配空间。
  const active = brief.workers.active;
  brief.workers.active = [];
  brief.activeTasks = [];
  brief.board = { ...board, columns: [] };
  const budget = BRIEF_BYTES - jsonBytes(render([])) - 64;
  const workerReserve = Math.min(jsonBytes(active), KiB);
  const taskBudget = budget - workerReserve - (activeTasks.length ? 384 : 0);
  const { tasks: visible, ...metadata } = fitTaskPage(board.columns, activeTasks, taskBudget);
  brief.board = { ...board, ...metadata };
  brief.activeTasks = visible;
  brief.activeTasksTruncated = board.activeTasksTotal > brief.activeTasks.length;
  const lines = brief.activeTasks.map(t => `${t.id} [${t.status}/${t.priority}] ${preview(t.title, 72)}`);
  const remaining = BRIEF_BYTES - jsonBytes(render([])) - 32;
  const shown = boundedList(lines, remaining - workerReserve);
  brief.workers.active = boundedList(active, remaining - jsonBytes(shown));
  if (brief.workers.active.length < active.length) brief.workers.truncated = true;
  return render(shown);
}

if (picker) {
  const expectedVersion = IntegerSchema.nonnegative().optional();
  server.registerTool('select_project', {
    title: '选择项目',
    description: '选择一个 Git 仓库根目录，不初始化项目或接手编排。切换前需完成派工并复核结果。',
    inputSchema: toolObject({ workspaceRoot: NonEmptyStringSchema, expectedVersion }),
  }, async args => picker.serialize(async () => picker.change(args.workspaceRoot, args.expectedVersion)));

  server.registerTool('disconnect_project', {
    title: '断开项目',
    description: '解除当前仓库绑定，保留项目记录和编排归属。',
    inputSchema: toolObject({ expectedVersion }),
  }, async args => picker.serialize(async () => picker.change(null, args.expectedVersion)));
}

// === Primary Entry Tool (opens sidebar) ===
server.registerTool(
  'open_workstream',
  {
    title: 'Workstream',
    description:
      '打开项目并返回项目简报、看板统计、优先待办和 Worker 摘要。确认跟进旧任务或新建任务后按需查询详情。',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
      title: z.string().optional(),
      orchestratorConversationId: z.string().optional(),
    }),
    _meta: PANE_META,
  },
  async ({ workspaceRoot, title, orchestratorConversationId: conversationId }) => withBinding(async () => {
    if (workspaceRoot !== undefined && picker) {
      const resolved = picker.resolveOpen(workspaceRoot);
      if (typeof resolved !== 'string') return resolved;
      workspaceRoot = resolved;
    }
    if (workspaceRoot) {
      const resolved = explicitRoot(workspaceRoot);
      if (isDisallowedWorkspaceRoot(resolved)) return openWorkstreamResult(undefined, resolved);
      if (!picker) openedProject = resolved;
      const runtime = getOrCreateRuntime(resolved);
      if (!runtime.store.isInitialized()) runtime.store.initializeProject(title);
      const state = claimOnOpen(runtime.store, conversationId, title);
      if (!picker) {
        try {
          writeActiveWorkspaceContext(pluginDataDir(), {
            workspaceRoot: resolved,
            conversationId: state.orchestratorConversationId ?? null,
          });
        } catch {
          // 写入上下文失败不影响打开项目。
        }
      }
      const ghProject = state.githubProject;
      if (ghProject.enabled) {
        runtime.github.maybeAutoSync();
      }
      return openWorkstreamResult(runtime);
    }

    const resolved = await resolveSidebarWorkspace();
    if (!resolved) return openWorkstreamResult();
    if (isDisallowedWorkspaceRoot(resolved)) return openWorkstreamResult(undefined, resolved);
    const stateFile = path.join(resolved, DATA_DIR, 'state.json');
    if (!fs.existsSync(stateFile)) {
      const runtime = getOrCreateRuntime(resolved, { createIfMissing: false });
      return openWorkstreamResult(runtime);
    }
    const runtime = getOrCreateRuntime(resolved);
    const { githubProject: ghProject } = claimOnOpen(runtime.store, conversationId, title);
    if (ghProject.enabled) {
      runtime.github.maybeAutoSync();
    }
    return openWorkstreamResult(runtime);
  })
);

server.registerTool(
  'take_over_workstream',
  {
    title: 'Take Over Workstream',
    description:
      'Continue here what another host or an earlier conversation orchestrated. Call it only when the user asked to continue here. Returns what is under way, what waits for review and what cannot be continued.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
      orchestratorConversationId: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, orchestratorConversationId }) => {
    const { store, github } = await resolveRuntime(workspaceRoot);
    const { summary, workers } = takeOver(store, orchestratorConversationId);
    const { active, ...counts } = workers;
    const data = {
      state: briefState(store.getState(), store.isInitialized(), github.isSyncing()),
      ledger: briefLedger(store.getLedger(), 5), workers: { ...counts, active: [] },
    };
    const visible = boundedList(active, BRIEF_BYTES - jsonBytes(jsonResult(summary, data)) - 32);
    return jsonResult(summary, {
      ...data, workers: { ...counts, active: visible, truncated: visible.length < active.length },
    });
  }
);

// === Task Management Tools ===

/** Public task references round-trip through resolveTaskId. Paths and sidebar snapshots keep local IDs. */
function publicTask(store: WorkstreamStore, task: TaskRecord, project = store.getState().githubProject): TaskRecord {
  return {
    ...task,
    id: store.taskLabel(task, project),
    parentTaskId: task.parentTaskId ? store.taskLabel(task.parentTaskId, project) : null,
  };
}

server.registerTool(
  'create_task',
  {
    title: 'Create Workstream Task',
    description: 'Create a deliverable task with task.json and plan.md BEFORE spawning any worker. In GitHub mode this opens its Issue, and the task has the number of that Issue: TASK-188 is Issue #188. A DRAFT-N is a task whose Issue could not be opened yet.',
    inputSchema: toolObject({
      title: NonEmptyStringSchema,
      notes: z.string().optional(),
      status: TaskStatusSchema.optional(),
      stage: StageSchema.nullable().optional(),
      priority: TaskPrioritySchema.optional(),
      parentTaskId: TaskRefSchema.nullable().optional(),
      fields: z.record(z.string(), FieldValueSchema).optional(),
      research: z.boolean().optional().describe('The task answers a question and ends without a pull request. Its Issue gets the label 调研.'),
      links: z.array(TaskLinkSchema).optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async (args) => {
    const runtime = await resolveOrchestratorRuntime(args.workspaceRoot);
    const { store } = runtime;
    store.assertWritableStatus(args.status);
    const created = store.createTask({
      title: args.title,
      notes: args.notes,
      status: args.status,
      stage: args.stage,
      priority: args.priority,
      parentTaskId: args.parentTaskId && store.resolveTaskId(args.parentTaskId),
      fields: args.research ? { ...args.fields, research: true } : args.fields,
      links: args.links,
    });
    const { task: saved, syncError } = await syncLocalChange(runtime, created);
    const task = publicTask(store, saved);
    return jsonResult(`Created ${task.id}: ${task.title} (${task.status})`, {
      task,
      syncError,
      planPath: store.taskPlanPath(saved.id),
    });
  }
);

server.registerTool(
  'read_task',
  {
    title: 'Read Workstream Task',
    description: 'Read a task record and its plan.md path from disk.',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const taskId = store.resolveTaskId(ref);
    const task = publicTask(store, store.requireActiveTask(taskId));
    const planPath = store.taskPlanPath(taskId);
    const plan = fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : '';
    const title = `${task.id} (${task.status}): ${task.title}`;
    if (jsonBytes({ task, plan, title }) > 460 * KiB) {
      const hint = 'Task summarized. Read the full plan at planPath.';
      return jsonResult(preview(title, 1024) + '\n' + hint, {
        task: taskSummary(task), planPath, plan: preview(plan, 320 * KiB), truncated: true, hint,
      });
    }
    return jsonResult(title, { task, planPath, plan });
  }
);

server.registerTool(
  'list_tasks',
  {
    title: 'List Workstream Tasks',
    description: '按状态、优先级和更新时间列出任务摘要。默认排除 done 和 canceled，显式 statuses 优先。默认 30 条，最多 200 条。按实际返回条数递增 offset，详情用 read_task。',
    inputSchema: toolObject({
      statuses: z.array(TaskStatusSchema).optional(),
      includeDone: z.boolean().optional(),
      limit: IntegerSchema.positive().max(200).optional(),
      offset: IntegerSchema.nonnegative().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ statuses, includeDone = false, limit = 30, offset = 0, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const { tasks: records, unreadable } = store.listTasks();
    const { columns, countsByStatus } = taskBoard(store, records);
    for (const key of statuses ?? []) {
      if (!columns.some(column => column.key === key)) throw new Error(`Unknown task status: ${key}`);
    }
    const filtered = records.filter(t => statuses?.length ? statuses.includes(t.status) : includeDone || !isTerminalStatus(t.status));
    const label = taskLabels(records, store.getState().githubProject);
    const tasks = filtered.sort(compareTasks).slice(offset, offset + limit).map(t => ({
      ...taskBrief(t, label), hasPlan: fs.existsSync(store.taskPlanPath(t.id)),
    }));
    const data = {
      tasks, countsByStatus, tasksTotal: filtered.length, allTasksTotal: records.length,
      limit, offset, hasMore: offset + tasks.length < filtered.length, unreadable, columns,
    };
    const summary = tasks.map(t => `- \`${t.id}\` [${t.status}] ${t.title}`).join('\n') || '(no tasks)';
    const result = jsonResult(summary, data);
    if (limit > 30 || jsonBytes(result) <= BRIEF_BYTES) return result;

    // 计数和分页字段始终完整。优先省去重复文本，限制异常诊断与列信息的总开销。
    const text = `共 ${filtered.length} 项，偏移 ${offset}。用 read_task 查看详情。`;
    const details = boundedList(unreadable, KiB);
    const base = {
      ...data, tasks: [], columns: [], unreadable: details,
      ...(details.length < unreadable.length && { unreadableTotal: unreadable.length }),
    };
    const budget = BRIEF_BYTES - jsonBytes(jsonResult(text, base)) - 32;
    const page = fitTaskPage(columns, tasks, budget);
    return jsonResult(text, { ...base, ...page, hasMore: offset + page.tasks.length < filtered.length });
  }
);

server.registerTool(
  'update_task',
  {
    title: 'Update Workstream Task',
    description: 'Update task title, notes, status, stage, priority, parentTaskId, fields, or links.',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      title: NonEmptyStringSchema.optional(),
      notes: z.string().optional(),
      status: TaskStatusSchema.optional(),
      stage: StageSchema.nullable().optional(),
      priority: TaskPrioritySchema.optional(),
      parentTaskId: TaskRefSchema.nullable().optional(),
      fields: z.record(z.string(), FieldValueSchema.nullable()).optional(),
      addLinks: z.array(TaskLinkSchema).optional(),
      removeLinks: z.array(TaskLinkSchema).optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, workspaceRoot, ...patch }) => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const { store } = runtime;
    const taskId = store.resolveTaskId(ref);
    if (patch.parentTaskId) patch.parentTaskId = store.resolveTaskId(patch.parentTaskId);
    store.requireActiveTask(taskId);
    store.assertWritableStatus(patch.status);
    const updated = store.updateTask(taskId, patch);
    if (
      patch.status === 'in_review' || patch.status === 'staging' ||
      patch.status === 'done' ||
      patch.status === 'canceled'
    ) {
      ackTerminalWorkersForTask(store, taskId);
    }
    if (patch.status === 'done' || patch.status === 'canceled') {
      store.archiveTerminalWorkersForTask(taskId);
    }
    const { task: saved, syncError } = await syncLocalChange(runtime, updated, !!patch.parentTaskId);
    const task = publicTask(store, saved);
    return jsonResult(`Updated ${task.id}: ${task.status}`, { task, syncError });
  }
);

server.registerTool(
  'delete_task',
  {
    title: 'Delete Workstream Task',
    description: 'Delete a mistaken/duplicate task and its folder. Prefer status=canceled for abandoned work.',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, workspaceRoot }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    const taskId = store.resolveTaskId(ref);
    const label = store.taskLabel(taskId);
    // An unreadable or missing task.json has no source to protect.
    if (store.readTask(taskId)) store.requireActiveTask(taskId);
    const res = store.deleteTask(taskId);
    return jsonResult(res.deleted ? `Deleted ${label} (${res.files.length} files).` : `${label} not found.`, { id: label, ...res });
  }
);

// === Worker Orchestration Tools ===

server.registerTool(
  'spawn_worker',
  {
    title: 'Spawn Workstream Worker',
    description:
      'Dispatch a non-blocking worker for an existing taskId using the configured provider: an external CLI or a native subagent of this host. Delivery instructions (PR, local branch, or direct edits) are added to the brief from the live Git capabilities. Without a Git worktree only one writing worker may run at a time; use role research or review for read-only work.',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      title: NonEmptyStringSchema,
      prompt: WorkerPromptSchema,
      reviewedWorkerId: NonEmptyStringSchema.optional().describe('Acknowledge this successful research or review handoff for the same task once dispatch succeeds.'),
      role: WorkerRoleSchema.optional(),
      provider: WorkerProviderSchema.optional(),
      model: z.string().optional().describe('Omit to use the model saved in Settings for the chosen CLI, or else the first model that CLI offers.'),
      reasoningEffort: ReasoningEffortSchema.optional(),
      serviceTier: CodexServiceTierSchema.optional(),
      includePlan: z.boolean().optional(),
      skills: WorkerSkillsSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async (args, request) => withBinding(async () => {
    const runtime = await resolveOrchestratorRuntime(args.workspaceRoot);
    const { store } = runtime;
    const taskId = store.resolveTaskId(args.taskId);
    const predecessor = reviewedPredecessor(store, taskId, args.role ?? 'default', args.reviewedWorkerId);
    const nativeDispatch = { label: store.taskLabel(taskId), validator: false, requestIdBytes: jsonBytes(request.requestId) };
    const meta = await runtime.runner.spawnWorker({
      nativeDispatch,
      taskId,
      title: args.title,
      prompt: args.prompt,
      role: args.role,
      provider: args.provider,
      model: args.model,
      reasoningEffort: args.reasoningEffort,
      serviceTier: args.serviceTier,
      includePlan: args.includePlan,
      skills: args.skills,
    });
    // A missing CLI returns failed. A process that could not spawn has no
    // PID even before its asynchronous error handler changes the status.
    if (predecessor && meta.status === 'running' && (isNativeWorker(meta) || meta.pid)) {
      const current = args.reviewedWorkerId
        ? store.readWorkerMeta(predecessor.workerId)
        : soleResearch(store, taskId, meta.workerId);
      if (current?.workerId === predecessor.workerId && current.taskSource === meta.taskSource &&
          current.finishedAt === predecessor.finishedAt && successfulPredecessor(store, current, taskId)) {
        store.ackTerminalWorker(current.workerId, predecessor.finishedAt);
      }
    }
    if (isNativeWorker(meta)) return nativeDispatchResult(meta, nativeDispatch);
    const text = `Spawned worker ${meta.workerId} (${meta.provider} · ${meta.model} · ${meta.reasoningEffort}) on ${store.taskLabel(taskId)}. Status: ${meta.status}.`;
    return jsonResult(text, { worker: meta });
  })
);

server.registerTool(
  'spawn_validator',
  {
    title: 'Spawn Independent Validator',
    description:
      'Dispatch a read-only review worker (role "review", using the review role profile) for a task. It receives plan.md, the implementation worker handoff summary, and the branch/PR (or, without a Git worktree, the files listed in the Handoff), and reports VERDICT: PASS or REJECT.',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      skills: WorkerSkillsSchema,
      workerId: z.string().optional(),
      prUrl: UrlSchema.optional(),
      branchName: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, workerId, prUrl, branchName, skills, workspaceRoot }, request) => withBinding(async () => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const { store } = runtime;
    const taskId = store.resolveTaskId(ref);
    const label = store.taskLabel(taskId);
    const task = store.requireActiveTask(taskId);

    let implementer = workerId ? store.requireActiveWorker(workerId) : null;
    if (workerId && implementer?.taskId !== taskId) {
      throw new Error(`Worker ${workerId} not found on ${label}.`);
    }
    if (!workerId) {
      // Newest first; prefer a run that actually delivered a handoff.
      const candidates = store
        .listWorkers()
        .filter((w) => w.taskId === taskId && (w.role === 'implementation' || w.role === 'default'));
      implementer = candidates.find((w) => store.readHandoff(w.workerId)) ?? candidates[0] ?? null;
    }
    const handoff = implementer ? runtime.runner.publicHandoff(implementer.workerId, store.readHandoff(implementer.workerId)) : null;
    const linkedPr = task.links.flatMap((link) => ('pr_url' in link ? [link.pr_url] : [])).at(-1);
    const planPath = store.taskPlanPath(taskId);
    const { hasGitWorktree, defaultBranch } = detectWorkspaceCapabilities(store.workspaceRoot);

    const nativeDispatch = { label, validator: true, requestIdBytes: jsonBytes(request.requestId) };
    const meta = await runtime.runner.spawnWorker({
      nativeDispatch,
      taskId,
      title: `审查 ${label}`,
      prompt: buildValidatorPrompt({
        taskId: label,
        taskTitle: task.title,
        branchName: branchName ?? implementer?.branchName,
        prUrl: prUrl ?? linkedPr,
        planContent: fs.existsSync(planPath) ? fs.readFileSync(planPath, 'utf8') : null,
        hasGitWorktree,
        baseRef: defaultBranch ? resolveBaseRef(store.workspaceRoot, defaultBranch) : null,
        handoffPath: handoff && implementer ? path.join(store.handoffsDir, `${implementer.workerId}.json`) : null,
        workerSummary: handoff
          ? [
              handoff.handoff.salientSummary,
              handoff.handoff.whatWasImplemented,
              handoff.handoff.whatWasLeftUndone && `Left undone: ${handoff.handoff.whatWasLeftUndone}`,
            ]
              .filter(Boolean)
              .join('\n')
          : null,
      }),
      role: 'review',
      skills,
      includePlan: false,
    });
    if (isNativeWorker(meta)) return nativeDispatchResult(meta, nativeDispatch);
    const text = `Spawned validator ${meta.workerId} (${meta.provider} · ${meta.model} · ${meta.reasoningEffort}) for ${label}. Status: ${meta.status}.`;
    return jsonResult(text, { worker: meta });
  })
);

server.registerTool(
  'list_workers',
  {
    title: 'List Workstream Workers',
    description:
      'List active, unacknowledged, and unarchived workers with status, CLI provider, model, and latest activity. Pass workerId for one worker and its handoff, includeArchived for all workers, includeHandoffs for the handoffs of the listed workers.',
    inputSchema: toolObject({
      workerId: z.string().optional(),
      includeArchived: z.boolean().optional(),
      includeHandoffs: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workerId, includeArchived, includeHandoffs, workspaceRoot }, request) => {
    const { store, runner } = await resolveRuntime(workspaceRoot);
    if (workerId && store.readWorkerMeta(workerId)) store.requireActiveWorker(workerId);
    // Select before acknowledging, so archived but unacknowledged workers are returned once.
    const selected = selectWorkersForListing(store.listWorkers(), { workerId, includeArchived })
      .sort((a, b) => workerPriority(a) - workerPriority(b));
    const workers: WorkerRunMeta[] = [];
    const handoffs: Record<string, HandoffRecord> = {};
    const pending: WorkerRunMeta[] = [];
    const summary: string[] = [];
    let remaining = 460 * KiB;
    let truncated = false;
    for (const meta of selected) {
      const record = workerId || includeHandoffs ? runner.publicHandoff(meta.workerId, store.readHandoff(meta.workerId)) : null;
      let worker = meta;
      let handoff = record;
      if (jsonBytes(meta) > (workerId ? 96 : 2) * KiB) {
        worker = workerSummary(meta);
        truncated = true;
      }
      if (record && jsonBytes(record) > (workerId ? 350 : 2) * KiB) {
        handoff = handoffSummary(record);
        truncated = true;
      }
      const activity = (worker.latestActivity || '').replace(/\s+/g, ' ').trim();
      const line = preview(`${worker.workerId} [${worker.status}] ${store.taskLabel(worker.taskId)} (${worker.provider}/${worker.model}) ${activity}`.trimEnd(), 512);
      remaining -= jsonBytes(worker) + jsonBytes(line) + jsonBytes(meta.workerId) + jsonBytes(handoff) + 8;
      if (remaining < 0) {
        truncated = true;
        break;
      }
      // An omitted result must remain pending for the Stop hook.
      if (hasWorkerResult(meta) && !meta.orchestratorNotified) {
        pending.push(meta);
        worker = { ...worker, orchestratorNotified: true };
      }
      workers.push(worker);
      if (handoff) handoffs[meta.workerId] = handoff;
      summary.push(line);
    }
    if (pending.length) transport.afterSend(request, () => acknowledgeDelivered(store, pending));
    const hint = workerId ? 'Large worker details summarized. See the worker files for the original.'
      : 'Worker list summarized. Request a single workerId for details.';
    if (truncated) summary.push(hint);
    return jsonResult(summary.join('\n') || '(no workers)', {
      workers, handoffs, ...(truncated && { truncated, hint, workersTotal: selected.length }),
    });
  }
);

const resumeServiceTier = CodexServiceTierSchema.nullish().describe(
  'Codex only. Omit to keep the worker speed, or pass null to use the Codex default.'
);

server.registerTool(
  'send_worker_message',
  {
    title: 'Resume or Steer Worker',
    description:
      'Send a message to a worker. If the worker is currently running, this steers it mid-run: the active turn is gracefully interrupted and the same CLI session resumes with the updated direction. If the worker is finished, failed, or interrupted, this resumes its session with follow-up instructions.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      message: NonEmptyStringSchema,
      serviceTier: resumeServiceTier,
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workerId, message, serviceTier, workspaceRoot }) => withBinding(async () => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const meta = await runtime.runner.resumeWorker(workerId, message, { serviceTier });
    return jsonResult(`Resumed ${workerId} (${meta.status}).`, { worker: meta });
  })
);

server.registerTool(
  'interrupt_worker',
  {
    title: 'Interrupt Worker',
    description: 'Stop a running worker process while keeping its worktree and session record.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workerId, workspaceRoot }) => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const meta = runtime.runner.interruptWorker(workerId);
    return jsonResult(`Interrupted ${workerId}.`, { worker: meta });
  }
);

server.registerTool(
  'get_worker_logs',
  {
    title: 'Get Worker Logs',
    description: 'Fetch JSONL in content text (48 KiB default, 8 KiB per line). Large lines become JSON preview records. structuredContent.lines is a short preview only.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      tail: IntegerSchema.min(1).max(500).optional(),
      maxBytes: IntegerSchema.min(64).max(65536).optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workerId, tail, maxBytes, workspaceRoot }, request) => {
    const { store, runner } = await resolveRuntime(workspaceRoot);
    const worker = store.readWorkerMeta(workerId) && store.requireActiveWorker(workerId);
    const logs = logTail(store.workerEventsPath(workerId), tail ?? 80, maxBytes ?? 48 * KiB);
    const handoff = runner.publicHandoff(workerId, store.readHandoff(workerId));
    const summarize = handoff && jsonBytes(handoff) > 32 * KiB;
    const text = logs.lines.join('\n');
    const lines = logs.truncated ? [] : boundedList(logs.lines, 1024, 4, true);
    const result = jsonResult(text || '(no logs yet)', {
      workerId, lines, lineCount: logs.lines.length, bytes: Buffer.byteLength(text),
      linesPreview: lines.length < logs.lines.length, handoff: summarize ? handoffSummary(handoff) : handoff,
      ...(logs.truncated || summarize ? { truncated: true, hint: 'Recent logs only. Use list_workers with workerId for handoff details.' } : {}),
    });
    if (worker && hasWorkerResult(worker) && !worker.orchestratorNotified) {
      transport.afterSend(request, () => acknowledgeDelivered(store, [worker]));
    }
    return result;
  }
);

server.registerTool(
  'submit_handoff',
  {
    title: 'Submit Worker Handoff',
    description: 'Validate and record a worker structured handoff (mandatory for workers before exiting).',
    inputSchema: toolObject({
      ...HandoffSubmissionSchema.shape,
      taskId: TaskRefSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async (args) => {
    const { workspaceRoot, ...submission } = args;
    const runtime = await resolveRuntime(workspaceRoot);
    const handoffRecord = {
      ...submission,
      taskId: runtime.store.resolveTaskId(submission.taskId),
      timestamp: new Date().toISOString(),
    };
    const { file, deferFailure, record } = runtime.runner.submitHandoff(handoffRecord);
    return jsonResult(
      deferFailure
        ? `Handoff recorded for ${args.workerId} (failure); worker stays running for automatic retry on exit.`
        : `Handoff recorded for ${args.workerId} (${args.successState}).`,
      { handoff: record, path: file, deferredForAutoRetry: deferFailure }
    );
  }
);

server.registerTool(
  'finalize_task_review',
  {
    title: 'Finalize Task Review',
    description:
      'One-call wrap-up after accepting a worker handoff: move the task to in_review (linking prUrl), post a thread update, optionally update the ledger, and optionally queue one user question. For direct PR approval, set question.mergeAction on a single-select question with the zero-based approval optionIndex, target repo (owner/repo) and ordered unique prNumbers (1-20 PRs).',
    inputSchema: toolObject({
      taskId: TaskRefSchema,
      prUrl: UrlSchema.optional(),
      summary: NonEmptyStringSchema,
      ledgerCurrent: z.string().optional(),
      ledgerHistoryEntry: z.string().optional(),
      progressEstimate: z.number().min(0).max(100).optional(),
      question: AskQuestionItemSchema.optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, prUrl, summary, ledgerCurrent, ledgerHistoryEntry, progressEstimate, question, workspaceRoot }) => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const { store } = runtime;
    const { task, questionSet } = store.withQuestionQueue(enqueue => {
      const taskId = store.resolveTaskId(ref);
      const current = store.requireActiveTask(taskId);
      const updated = store.updateTask(taskId, {
        status: current.status === 'in_review' ? undefined : 'in_review',
        addLinks: prUrl ? [{ pr_url: prUrl }] : undefined,
      });
      ackTerminalWorkersForTask(store, taskId);
      const questionSet = question ? enqueue({ taskId, questions: [question] }) : null;
      return { task: publicTask(store, updated), questionSet };
    });
    if (store.getState().githubProject.enabled) {
      // Interval 0: the default freshness gate would skip pushing this change.
      runtime.github.maybeAutoSync(0);
    }
    store.postThreadUpdate({ text: summary, author: 'orchestrator' });
    if (ledgerCurrent !== undefined || ledgerHistoryEntry !== undefined || progressEstimate !== undefined) {
      store.updateLedger({ current: ledgerCurrent, historyEntry: ledgerHistoryEntry, progressEstimate });
    }
    return jsonResult(
      `Finalized ${task.id} (${task.status})${questionSet ? `; queued ${questionSet.id}` : ''}.`,
      { task, questionSet: questionSet && { ...questionSet, taskId: task.id } }
    );
  }
);

// === Ledger, Threads, Attention & Non-blocking AskUser ===
server.registerTool(
  'update_ledger',
  {
    title: 'Update Workstream Ledger',
    description: 'Update progress estimate (0-100), current summary, and optional milestone history entry.',
    inputSchema: toolObject({
      progressEstimate: z.number().min(0).max(100).optional(),
      current: z.string().optional(),
      historyEntry: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, ...input }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    const ledger = store.updateLedger(input);
    return jsonResult(`Ledger updated: ${ledger.progressEstimate}% — ${ledger.current}`, { ledger });
  }
);

server.registerTool(
  'post_update',
  {
    title: 'Post Thread Update',
    description: 'Post a concise user-facing update to the Workstream sidebar Threads feed.',
    inputSchema: toolObject({
      text: NonEmptyStringSchema,
      threadId: z.string().optional(),
      attachments: z.array(z.string()).optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, text, threadId, attachments }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    const post = store.postThreadUpdate({ text, threadId, attachments, author: 'orchestrator' });
    return jsonResult(`Posted update in thread ${post.threadId}`, { post });
  }
);

server.registerTool(
  'request_attention',
  {
    title: 'Request Human Document Review',
    description: 'Flag a plan.md or shared document in the sidebar Inbox for human review.',
    inputSchema: toolObject({
      note: NonEmptyStringSchema,
      target: NonEmptyStringSchema,
      threadId: z.string().optional(),
      taskId: TaskRefSchema.optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, note, target, threadId, taskId: ref }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    const taskId = ref && store.resolveTaskId(ref);
    if (taskId && store.readTask(taskId)) store.requireActiveTask(taskId);
    const item = store.addAttentionItem({ note, target, threadId, taskId });
    return jsonResult(`Requested attention on ${item.target}`, { item });
  }
);

server.registerTool(
  'queue_ask_user',
  {
    title: 'Queue Non-Blocking User Question',
    description:
      'Queue 1-4 decision questions in the sidebar Inbox and return immediately so the Orchestrator can continue unrelated work. For direct PR approval, set mergeAction on every single-select question with the zero-based approval optionIndex, same owner/repo and ordered unique prNumbers (1-20). No taskId required.',
    inputSchema: toolObject({
      questions: QuestionsSchema,
      threadId: z.string().optional(),
      taskId: TaskRefSchema.optional(),
      owner: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, questions, threadId, taskId: ref, owner }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    const set = store.queueQuestions({ questions, threadId, rawTaskRef: ref, owner });
    return jsonResult(`Queued question set ${set.id} (${set.questions.length} question(s)).`, { questionSet: set });
  }
);

server.registerTool(
  'withdraw_ask_user',
  {
    title: 'Withdraw Pending Questions',
    description: 'Withdraw an obsolete pending question set, or omit questionSetId to list all pending sets.',
    inputSchema: toolObject({
      questionSetId: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ questionSetId, workspaceRoot }) => {
    const { store } = await resolveOrchestratorRuntime(workspaceRoot);
    if (!questionSetId) {
      const pending = store.readActiveSourceView().pendingQuestions.filter((s) => s.status === 'pending');
      return jsonResult(`${pending.length} pending question set(s).`, { pending });
    }
    const withdrawn = store.withdrawQuestionSet(questionSetId);
    return jsonResult(`Withdrew question set ${withdrawn.id}.`, { questionSet: withdrawn });
  }
);

server.registerTool(
  'reset_skill_approval',
  {
    title: 'Reset Skill Sharing Approval',
    description:
      'Forget the saved decision on sharing the named skill with Workers, for example when the user wants to stop sharing it or to decide again. This never grants approval: the next matching dispatch asks the user in the Inbox. Sessions that already received the skill keep it. Call only when the user asks.',
    inputSchema: toolObject({
      name: SkillNameSchema,
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ name, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    skillApprovals(store).reset(name);
    // The same reply for an unknown name, so that private skills cannot be probed.
    return jsonResult(`No sharing decision is saved for "${name}" now.`, { name });
  }
);

// === GitHub Projects v2 Sync Tools ===
server.registerTool(
  'github_bind_project',
  {
    title: 'Bind GitHub Project v2',
    description:
      'Switch the task source to a GitHub Projects v2 board. Native tasks stay on disk, hidden, and are never pushed as Issues. Refused while any worker is running or pending.',
    inputSchema: toolObject({
      owner: z.string().optional(),
      repo: z.string().optional(),
      projectNumber: IntegerSchema.positive(),
      autoSyncOnTaskUpdate: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot, ...input }) => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const ghProject = await runtime.github.bindProject(input);
    return jsonResult(
      `Bound GitHub Project #${ghProject.projectNumber} (${ghProject.projectTitle}) on ${ghProject.owner}/${ghProject.repo}.`,
      { githubProject: ghProject }
    );
  }
);

server.registerTool(
  'github_sync_tasks',
  {
    title: 'Sync Tasks to GitHub Project',
    description:
      'Sync the GitHub Project task source (statuses and Fishbone sub-issue relations) with the bound GitHub Project v2. Does nothing while the task source is native.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const res = await runtime.github.syncAllTasks();
    return jsonResult(`Synced ${res.synced} task(s) (${res.errors.length} error(s)).`, res);
  }
);

// === App-Only Tools (called exclusively by the right-sidebar MCP App) ===
const sidebarSnapshot = async ({
  workspaceRoot,
  acceptActiveContextAfter,
}: { workspaceRoot?: string; acceptActiveContextAfter?: string }) => {
  const resolved = await resolveSidebarWorkspace(workspaceRoot, { acceptActiveContextAfter });
  if (!resolved) {
    const snap = buildEmptyUnboundSnapshot();
    if (picker) return { ...jsonResult(SELECT_PROJECT_HINT, snap), isError: true };
    return jsonResult('No workstream project is bound yet.', snap);
  }
  if (isDisallowedWorkspaceRoot(resolved)) return nonProjectResult(resolved);
  const runtime = getOrCreateRuntime(resolved, { createIfMissing: false });
  const snap = buildSidebarSnapshot(runtime);
  // A fresh shared context can still belong to another panel, even if
  // another window initializes this project before the next poll.
  if (!picker && !workspaceRoot && sessionDir === undefined && !server.server.getClientCapabilities()?.roots) {
    snap.requiresProjectConfirmation = true;
  }
  return jsonResult(snap.state.initialized ? 'Snapshot loaded.' : 'Workspace is not initialized yet.', snap);
};

// 不依赖客户端保留 visibility。模型通道从注册阶段就排除整个界面工具集。
const appServer = exposeAppTools ? server : null;
appServer?.registerTool(
  'app_get_snapshot',
  {
    title: 'Get Workstream Snapshot',
    description: 'Return the current Workstream state for the sidebar UI. Large snapshots include totals and a truncation hint.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
      acceptActiveContextAfter: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  sidebarSnapshot
);

appServer?.registerTool(
  'app_answer_question',
  {
    title: 'Answer Queued Question',
    description: 'Persist user answers to a pending AskUser question set.',
    inputSchema: toolObject({
      questionSetId: NonEmptyStringSchema,
      answers: z.array(
        toolObject({
          header: z.string(),
          question: z.string(),
          answer: z.union([z.string(), z.array(z.string())]),
          custom: z.boolean().optional(),
        })
      ),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ questionSetId, answers, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const updated = SkillApprovals.isCard(questionSetId)
      ? skillApprovals(store).answer(questionSetId, answers, store.getProfiles().uiLanguage)
      : store.answerQuestionSet(questionSetId, answers);
    return jsonResult(`Answered ${updated.id}`, { questionSet: updated });
  }
);

appServer?.registerTool(
  'app_dismiss_attention',
  {
    title: 'Dismiss Attention Item',
    description: 'Mark a RequestAttention document review item as dismissed.',
    inputSchema: toolObject({ id: NonEmptyStringSchema, workspaceRoot: z.string().optional() }),
    _meta: APP_ONLY_META,
  },
  async ({ id, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const item = store.dismissAttentionItem(id);
    return jsonResult(`Dismissed ${id}`, { item });
  }
);

appServer?.registerTool(
  'app_update_worker_profile',
  {
    title: 'Update Worker Profile Settings',
    description: 'Save the global UI language or settings for an explicitly bound, initialized project.',
    inputSchema: toolObject({
      defaultProfile: WorkerProfileSelectionSchema.optional(),
      roleOverrides: RoleOverridePatchSchema.optional(),
      autoNotifyOrchestrator: z.boolean().optional(),
      uiLanguage: UiLanguagePreferenceSchema.optional(),
      delegationMode: DelegationModeSchema.optional(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async (patch) => {
    const { workspaceRoot, ...profilePatch } = patch;
    const selected = picker?.resolve(workspaceRoot);
    if (picker && !selected) throw new Error(SELECT_PROJECT_HINT);
    let profiles;
    if (hasProjectFields(profilePatch)) {
      const root = selected ?? (workspaceRoot && path.isAbsolute(workspaceRoot) ? explicitRoot(workspaceRoot) : null);
      if (!root || isDisallowedWorkspaceRoot(root) ||
          !fs.statSync(path.join(root, DATA_DIR, 'state.json'), { throwIfNoEntry: false })?.isFile()) {
        throw new Error('Select an initialized project before saving worker settings.');
      }
      profiles = getOrCreateRuntime(root, { createIfMissing: false }).store.updateProfiles(profilePatch);
    } else {
      // Opening a runtime can create layout directories. Language-only writes
      // and empty patches must leave the project completely untouched.
      profiles = patch.uiLanguage === undefined
        ? readGlobalProfiles(pluginDataDir())
        : updateGlobalProfiles(pluginDataDir(), { uiLanguage: patch.uiLanguage });
    }
    return jsonResult('Worker profile updated.', { profiles });
  }
);

appServer?.registerTool(
  'app_trigger_github_sync',
  {
    title: 'Trigger GitHub Project Sync',
    description:
      'Sync all tasks to the bound GitHub Project v2. When ifStaleMs is provided, only kick off a non-blocking background sync if the last sync is older than that many milliseconds.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
      ifStaleMs: IntegerSchema.min(0).optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot, ifStaleMs }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    if (ifStaleMs !== undefined) {
      const started = runtime.github.maybeAutoSync(ifStaleMs);
      return jsonResult(
        started ? 'GitHub sync started.' : 'GitHub sync not needed (fresh or already running).',
        { started, syncing: runtime.github.isSyncing() }
      );
    }
    const result = await runtime.github.syncAllTasks();
    if (result.errors.length) {
      const first = result.errors[0];
      const syncError = preview(`GitHub sync failed (${result.errors.length}): ${first.taskId} — ${first.error}`, 2 * KiB);
      return { ...jsonResult(syncError, { ...result, syncError }), isError: true };
    }
    return jsonResult(`Synced ${result.synced} task(s).`, result);
  }
);

appServer?.registerTool(
  'app_list_github_projects',
  {
    title: 'List GitHub Projects v2',
    description: 'List GitHub Projects v2 boards available for the detected repository owner.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot }) => {
    const runtime = await resolveInitializedRuntime(workspaceRoot);
    if (!runtime) {
      return jsonResult('Workspace is not initialized yet.', { owner: null, repo: null, projects: [] });
    }
    const result = await runtime.github.listRepoProjects();
    return jsonResult(
      `Found ${result.projects.length} project(s).`,
      result
    );
  }
);

appServer?.registerTool(
  'app_bind_github_project',
  {
    title: 'Bind GitHub Project v2',
    description: 'Bind this workstream to a GitHub Projects v2 board and trigger an initial bidirectional sync.',
    inputSchema: toolObject({
      projectNumber: IntegerSchema.positive(),
      owner: z.string().optional(),
      repo: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ projectNumber, owner, repo, workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const ghProject = await runtime.github.bindProject({ projectNumber, owner, repo });
    const sync = await runtime.github.syncAllTasks();
    return jsonResult(
      `Bound GitHub Project #${ghProject.projectNumber} (${ghProject.projectTitle}) and synced ${sync.synced} task(s).`,
      { githubProject: ghProject, sync }
    );
  }
);

appServer?.registerTool(
  'app_unbind_github_project',
  {
    title: 'Unbind GitHub Project v2',
    description:
      'Switch the task source back to native tasks. GitHub Project tasks stay on disk, hidden; Issues and the board are not changed. Refused while any worker is running or pending.',
    inputSchema: toolObject({ workspaceRoot: z.string().optional() }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const ghProject = await runtime.github.unbindProject();
    return jsonResult('Switched to native tasks.', { githubProject: ghProject });
  }
);

appServer?.registerTool(
  'app_interrupt_worker',
  {
    title: 'Interrupt Worker (UI)',
    description: 'Interrupt a running worker from the sidebar Agents tab.',
    inputSchema: toolObject({ workerId: NonEmptyStringSchema, workspaceRoot: z.string().optional() }),
    _meta: APP_ONLY_META,
  },
  async ({ workerId, workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const worker = runtime.runner.interruptWorker(workerId);
    return jsonResult(`Interrupted ${workerId}.`, { worker });
  }
);

appServer?.registerTool(
  'app_ack_worker_event',
  {
    title: 'Acknowledge Worker Completion Notification',
    description: 'Mark a worker result as notified to the Orchestrator.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      finishedAt: z.string().nullable().optional(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workerId, finishedAt, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const meta = store.ackTerminalWorker(workerId, finishedAt);
    const text = meta.orchestratorNotified ? `Acknowledged ${workerId}.` : `Skipped stale or active turn for ${workerId}.`;
    return jsonResult(text, { worker: meta });
  }
);

appServer?.registerTool(
  'app_detect_clis',
  {
    title: 'Detect Local Coding Agent CLIs',
    description: 'Scan PATH and standard locations for installed coding agent CLIs.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot }) => {
    if (picker) await requireWorkspaceRoot(workspaceRoot);
    await loadAntigravityModels();
    const clis = detectAllClis({ refreshCache: true });
    return jsonResult(`Detected ${clis.filter((c) => c.available).length} available CLI(s).`, { clis });
  }
);

appServer?.registerTool(
  'app_refresh_cli_status',
  {
    title: 'Refresh CLI Login & Model Status',
    description:
      'Clear every CLI detection cache and rescan login state, installed versions, dynamic model lists, and per-model reasoning effort ladders. Never exposes credential material.',
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot }) => {
    if (picker) await requireWorkspaceRoot(workspaceRoot);
    await loadAntigravityModels();
    invalidateCliCache();
    const clis = detectAllClis({ refreshCache: true });
    return jsonResult(
      `Refreshed CLI status for ${clis.length} CLI(s).`,
      { clis }
    );
  }
);

appServer?.registerTool(
  'app_install_cli',
  {
    title: 'Install Local Coding Agent CLI',
    description:
      'Kick off an allowlisted one-click install for a missing coding agent CLI (codex, droid, pi, claude).',
    inputSchema: toolObject({
      provider: z.enum(['codex', 'droid', 'pi', 'claude']),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ provider, workspaceRoot }) => {
    if (picker) await requireWorkspaceRoot(workspaceRoot);
    const result = startCliInstall(provider);
    const clis = detectAllClis();
    const text = result.started
      ? `Started install for ${provider}.`
      : `Install not started for ${provider}: ${result.error || 'unavailable'}.`;
    return jsonResult(text, { started: result.started, error: result.error, cli: result.cli, clis });
  }
);

appServer?.registerTool(
  'app_get_worker_transcript',
  {
    title: 'Get Worker Transcript',
    description: 'Parse a worker JSONL event stream into structured chat entries, action groups, and produced files.',
    inputSchema: toolObject({ workerId: NonEmptyStringSchema, workspaceRoot: z.string().optional() }),
    _meta: APP_ONLY_META,
  },
  async ({ workerId, workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const { store } = runtime;
    const worker = store.requireActiveWorker(workerId);
    const eventsPath = store.workerEventsPath(workerId);
    const transcript = compactTranscript(parseWorkerTranscript(
      workerId,
      eventsPath,
      worker.worktreePath,
      store.workspaceRoot,
      worker.provider,
      4 * 1024 * KiB
    ));
    const handoff = runtime.runner.publicHandoff(workerId, store.readHandoff(workerId));
    const trimWorker = jsonBytes(worker) > 48 * KiB;
    const trimHandoff = handoff && jsonBytes(handoff) > 64 * KiB;
    return jsonResult(`Loaded transcript for ${workerId} (${transcript.entries.length} entries).`, {
      worker: trimWorker ? workerSummary(worker) : worker,
      handoff: trimHandoff ? handoffSummary(handoff) : handoff,
      transcript,
      ...(transcript.truncated || trimWorker || trimHandoff
        ? { truncated: true, hint: 'Showing recent activity only. Full history remains in the worker event log.' } : {}),
    });
  }
);

appServer?.registerTool(
  'app_send_worker_message',
  {
    title: 'Send Follow-up or Steer Worker',
    description:
      'Send a message to a worker from the sidebar Agent Session tab. If the worker is running, it is steered mid-run (the active turn is interrupted and the same CLI session resumes with the new direction); otherwise its session is resumed with the follow-up.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      message: NonEmptyStringSchema,
      model: z.string().optional(),
      reasoningEffort: ReasoningEffortSchema.optional(),
      serviceTier: resumeServiceTier,
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workerId, message, model, reasoningEffort, serviceTier, workspaceRoot }) => withBinding(async () => {
    const runtime = picker ? await resolveOrchestratorRuntime(workspaceRoot) : await resolveRuntime(workspaceRoot);
    const worker = await runtime.runner.resumeWorker(workerId, message, {
      model,
      reasoningEffort,
      serviceTier,
      directUserTurn: true,
    });
    return jsonResult(`Resumed ${workerId}.`, { worker });
  })
);

appServer?.registerTool(
  'app_archive_worker',
  {
    title: 'Archive or Unarchive Worker',
    description: 'Toggle the archived flag on a worker from the sidebar Agents roster.',
    inputSchema: toolObject({
      workerId: NonEmptyStringSchema,
      archived: z.boolean(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workerId, archived, workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const meta = store.requireActiveWorker(workerId);
    meta.archived = archived;
    store.saveWorkerMeta(meta);
    return jsonResult(`${archived ? 'Archived' : 'Unarchived'} ${workerId}.`, { worker: meta });
  }
);

appServer?.registerTool(
  'app_list_prs',
  {
    title: 'List Repository Pull Requests',
    description: 'Fetch Pull Requests (Open/Merged/Closed) with diff stats and CI status via scoped gh CLI.',
    inputSchema: toolObject({ forceRefresh: z.boolean().optional(), workspaceRoot: z.string().optional() }),
    _meta: APP_ONLY_META,
  },
  async ({ forceRefresh, workspaceRoot }) => {
    const runtime = await resolveInitializedRuntime(workspaceRoot);
    if (!runtime) return jsonResult('Workspace is not initialized yet.', { repo: null, prs: [] });
    const result = await runtime.github.listPullRequests(Boolean(forceRefresh));
    return jsonResult(`Loaded ${result.prs.length} PR(s).`, result);
  }
);

appServer?.registerTool(
  'app_merge_pr',
  {
    title: 'Merge Pull Request (UI)',
    description:
      '使用仓库对应的 GH_TOKEN 合并 PR，确认合并后完成所有关联任务，同步到 GitHub Projects v2 并关闭关联 Issue。',
    inputSchema: toolObject({
      prNumber: IntegerSchema.positive(),
      expectedRepo: NonEmptyStringSchema,
      method: z.enum(['squash', 'merge', 'rebase']).optional(),
      deleteBranch: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ prNumber, expectedRepo, method, deleteBranch, workspaceRoot }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    const result = await runtime.github.mergePullRequest({
      prNumber,
      expectedRepo,
      method: method ?? 'squash',
      deleteBranch: deleteBranch ?? true,
    });
    if (result.merged !== true) return { ...jsonResult(result.reason, result), isError: true };
    const cleanupResults = deleteBranch === false ? [] :
      result.taskIds.map(id => runtime.runner.cleanupWorktreesForTask(id, result));
    return jsonResult(`已通过 ${result.method} 合并 PR #${result.prNumber}。${result.syncErrors.join('。')}`,
      { ...result, cleanup: cleanupResults[0], cleanupResults });
  }
);

appServer?.registerTool(
  'app_merge_and_verify',
  {
    title: 'Merge and Verify (UI)',
    description:
      'Deliver an approved result without spending Orchestrator tokens. With prNumbers: require a pending questionSetId and its answers, merge the approved PRs in order, clean up worker worktrees, fast-forward the default branch, and run the typecheck/build/test scripts. With taskId: squash-merge one task worker branch into the local default branch (no GitHub remote; workerId picks it, and is required when several hold work) or, without a Git worktree, accept the result and mark the task done.',
    inputSchema: toolObject({
      prNumbers: z.array(IntegerSchema.positive()).optional(),
      expectedRepo: NonEmptyStringSchema.optional(),
      taskId: TaskRefSchema.optional(),
      action: z.enum(['local_merge', 'accept']).optional(),
      workerId: z.string().optional(),
      method: z.enum(['squash', 'merge', 'rebase']).optional(),
      deleteBranch: z.boolean().optional(),
      verify: z.boolean().optional(),
      questionSetId: z.string().optional(),
      answers: z
        .array(
          toolObject({
            header: z.string(),
            question: z.string(),
            answer: z.union([z.string(), z.array(z.string())]),
            custom: z.boolean().optional(),
          })
        )
        .optional(),
      workspaceRoot: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot, ...input }) => {
    const runtime = await resolveRuntime(workspaceRoot);
    // Validate the original card before the pipeline records any answers or runs gh.
    const readCard = () => runtime.store.listQuestionSets().find(q => q.id === input.questionSetId);
    let set = input.questionSetId ? readCard() : undefined;
    if (set && hasMergeAction(set)) {
      if (!input.prNumbers?.length) throw new Error('A mergeAction card requires PR targets.');
      const current = await runtime.github.prRepo();
      if (!current || `${current.owner}/${current.repo}`.toLowerCase() !== input.expectedRepo?.toLowerCase()) {
        throw new Error('GitHub repository changed. Refresh before merging.');
      }
      // Another submission may have consumed the card while resolving origin.
      set = readCard();
    }
    if (input.prNumbers?.length) {
      const repo = set?.status === 'pending' && approvalRepository(set, input.prNumbers, input.answers);
      if (!repo || repo !== input.expectedRepo?.toLowerCase()) {
        throw new Error('Cannot confirm the requested repository and PR numbers from this approval.');
      }
    }
    const result = await runMergeAndVerifyPipeline(createDefaultMergePipelineDeps(runtime), input);
    if (result.staleApproval) return { ...jsonResult(result.error!, result), isError: true };
    const merged =
      [...result.mergedPrs.map((n) => `#${n}`), ...(result.mergedBranches ?? [])].join(', ') || 'none';
    const done =
      result.mode === 'accept'
        ? `Accepted ${runtime.store.taskLabel(result.deliveredTaskId ?? input.taskId ?? '')} and marked it done.`
        : `Merged ${merged}; ${result.baseBranch ?? 'default branch'} at ${result.headCommit ?? 'unknown'}.`;
    return jsonResult(
      result.ok ? done : `Merge and verify failed (merged: ${merged}): ${result.error}`,
      result
    );
  }
);

// === Project Management Tools (sidebar project picker / switcher) ===
appServer?.registerTool(
  'app_init_workstream',
  {
    title: 'Initialize Workstream Project',
    description:
      'Create the workstream data folder inside the given workspace root, register the project, and return a fresh snapshot.',
    inputSchema: toolObject({
      workspaceRoot: picker ? NonEmptyStringSchema.optional() : NonEmptyStringSchema,
      title: z.string().optional(),
    }),
    _meta: APP_ONLY_META,
  },
  async ({ workspaceRoot, title }) => {
    const resolved = picker ? await requireWorkspaceRoot(workspaceRoot) : explicitRoot(workspaceRoot!);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Workspace path does not exist: ${resolved}`);
    }
    if (isDisallowedWorkspaceRoot(resolved)) return nonProjectResult(resolved);
    const runtime = getOrCreateRuntime(resolved);
    if (!runtime.store.isInitialized()) {
      runtime.store.initializeProject(title);
    } else if (title) {
      runtime.store.saveState({ title });
    }
    runtime.store.saveState({ active: true });
    const snap = buildSidebarSnapshot(runtime);
    return jsonResult(`Workstream initialized at ${resolved}.`, snap);
  }
);

appServer?.registerTool(
  'app_list_projects',
  {
    title: 'List Known Workstream Projects',
    description: 'List all workstream projects previously opened on this machine, enriched with task and worker counts.',
    inputSchema: {},
    _meta: APP_ONLY_META,
  },
  async () => {
    const projects = listKnownProjects(pluginDataDir());
    return jsonResult(`Found ${projects.length} project(s).`, { projects });
  }
);

async function main() {
  await server.connect(transport);
}

main().catch((err) => {
  console.error('harness-workstream MCP server failed:', err);
  process.exit(1);
});
