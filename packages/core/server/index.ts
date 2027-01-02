#!/usr/bin/env node
import { nonProjectMessage, taskBoard, unboundState, workstreamBriefResult } from './brief.js';
import { DEFAULT_STREAM_ID, readWorkspaceManifest, resolveStreamStatePath, resolveTargetRepo } from './workstreams.js';
import { buildSnapshot, registerAppTools, resumeServiceTier, skillApprovals, type RegisterTool, type WorkstreamRuntime } from './app-tools.js';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, HOST_DESCRIPTOR, isPluginCacheDir, pluginDataDir } from './data-dir.js';
import { getHostDescriptor } from './host-types.js';
import { claimOnOpen, requireOrchestrator, takeOver } from './orchestrator.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  BRIEF_BYTES, briefLedger, briefState, fitTaskPage, taskBrief,
  boundedList, FrameLimitedTransport, handoffSummary,
  jsonBytes, KiB, logTail, preview, taskSummary, workerPriority, workerSummary,
} from './mcp-frame.js';
import { jsonResult, nativeDispatchResult } from './mcp-result.js';
import { SEARCH_KINDS, searchWorkstream, type SearchHit } from './search/index.js';
import { z } from 'zod';
import { taskLabels } from './task-label.js';
import { isTerminalStatus } from './task-status.js';
import { GitHubProjectSync } from './github/github-sync.js';
import { ProjectPicker, SELECT_PROJECT_HINT } from './picker.js';
import { projectRoot } from './project-root.js';
import {
  AskQuestionItemSchema,
  CodexServiceTierSchema,
  FieldValueSchema,
  HandoffSubmissionSchema,
  IntegerSchema,
  NonEmptyStringSchema,
  QuestionsSchema,
  ReasoningEffortSchema,
  SkillNameSchema,
  StageSchema,
  TaskRefSchema,
  TaskLinkSchema,
  TaskPrioritySchema,
  TaskStatusSchema,
  toolInputError,
  toolObject,
  UrlSchema,
  WorkerPromptSchema,
  WorkerProviderSchema,
  WorkerRoleSchema,
  WorkerSkillsSchema,
} from './schemas.js';
import {
  compareTasks,
  defaultLedger,
  isDisallowedWorkspaceRoot,
  isPluginInstallDir,
  listKnownProjects,
  readActiveWorkspaceContext,
  readGlobalProfiles,
  resolveWorkspaceFromActiveContext,
  writeActiveWorkspaceContext,
  WorkstreamStore,
} from './storage.js';
import { hasWorkerResult, isNativeWorker } from './types.js';
import type { HandoffRecord, TaskRecord, WorkerRole, WorkerRunMeta, WorkstreamSnapshot } from './types.js';
import {
  detectAllClis,
  pickBestAvailableProfile,
} from './workers/adapters.js';
import { resolveBaseRef } from './workers/capabilities.js';
import {
  buildValidatorPrompt,
  selectWorkersForListing,
} from './workers/runner.js';
import { HostedWorkerRunner } from './workers/hosted-runner.js';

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

// === Per-Project Runtime Cache ===

const picker = HOST_DESCRIPTOR.workspaceMode === 'picker' ? new ProjectPicker(pluginDataDir()) : null;
const exposeAppTools = process.env.WORKSTREAM_EXPOSE_APP_TOOLS === undefined
  ? !picker : process.env.WORKSTREAM_EXPOSE_APP_TOOLS === '1';

function withBinding<T>(run: () => Promise<T>) {
  return picker ? picker.serialize(run) : run();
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

function activeStreamIdFor(resolved: string, explicit?: string): string | undefined {
  if (explicit) return explicit;
  try {
    return readWorkspaceManifest(resolved)?.activeWorkstreamId;
  } catch {
    return undefined;
  }
}

function hasInitializedStream(resolved: string, workstreamId?: string): boolean {
  try {
    return fs.existsSync(resolveStreamStatePath(resolved, workstreamId));
  } catch {
    return false;
  }
}

function runtimeMatchesStream(runtime: WorkstreamRuntime, streamId: string | undefined): boolean {
  if (runtime.store.workstreamId === streamId) return true;
  if (runtime.store.workstreamId !== undefined || streamId !== DEFAULT_STREAM_ID) return false;
  try {
    return !readWorkspaceManifest(runtime.store.workspaceRoot);
  } catch {
    return false;
  }
}

function getOrCreateRuntime(
  workspaceRoot: string,
  opts?: { createIfMissing?: boolean; workstreamId?: string }
): WorkstreamRuntime {
  const resolved = path.resolve(workspaceRoot);
  const dataDir = pluginDataDir();
  const streamId = activeStreamIdFor(resolved, opts?.workstreamId);
  if (opts?.createIfMissing === false) {
    if (!hasInitializedStream(resolved, streamId)) {
      // Ephemeral read-only runtime: never create directories on disk.
      return createRuntime(
        new WorkstreamStore({
          workspaceRoot: resolved, pluginDataDir: dataDir, createIfMissing: false, workstreamId: streamId,
        })
      );
    }
  }
  const cacheKey = `${resolved}::${streamId ?? ''}`;
  const cached = runtimes.get(cacheKey);
  // A switch mutates the store it runs on. Never reuse a cache entry whose
  // store is bound to another stream just because the key still matches.
  if (cached && runtimeMatchesStream(cached, streamId)) return cached;
  const runtime = createRuntime(
    new WorkstreamStore({ workspaceRoot: resolved, pluginDataDir: dataDir, workstreamId: streamId })
  );
  runtimes.set(cacheKey, runtime);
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

  // 4. cwd fallback: only when cwd is NOT the plugin install dir AND has workstream state.
  const cwd = process.cwd();
  if (!isPluginInstallDir(cwd, pluginRoots)) {
    try {
      if (fs.existsSync(resolveStreamStatePath(cwd))) return cwd;
    } catch {
      // Invalid or unreadable manifest; fall through.
    }
  }

  return null;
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

async function resolveRuntime(
  explicitWorkspaceRoot?: string,
  opts?: { workstreamId?: string }
): Promise<WorkstreamRuntime> {
  return openRuntime(await requireWorkspaceRoot(explicitWorkspaceRoot), explicitWorkspaceRoot, opts);
}

/** For the tools by which a conversation plans and delegates. */
async function resolveOrchestratorRuntime(
  explicitWorkspaceRoot?: string,
  opts?: { workstreamId?: string }
): Promise<WorkstreamRuntime> {
  const runtime = await resolveRuntime(explicitWorkspaceRoot, opts);
  requireOrchestrator(runtime.store);
  return runtime;
}

// Read-only lists must not initialize the store or invoke gh just by opening the sidebar.
async function resolveInitializedRuntime(explicitWorkspaceRoot?: string): Promise<WorkstreamRuntime | null> {
  const resolved = await requireWorkspaceRoot(explicitWorkspaceRoot);
  if (!hasInitializedStream(resolved)) return null;
  return openRuntime(resolved, explicitWorkspaceRoot);
}

function openRuntime(
  resolved: string,
  explicitWorkspaceRoot?: string,
  opts?: { workstreamId?: string }
): WorkstreamRuntime {
  const runtime = getOrCreateRuntime(resolved, opts);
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

function buildEmptyUnboundSnapshot(): WorkstreamSnapshot {
  const dataDir = pluginDataDir();
  const detectedClis = detectAllClis();
  const profiles = readGlobalProfiles(dataDir);
  return {
    workstreams: [],
    workspaceRepos: [],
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

// Only for app-only tools. The cards show skills that no model may see yet.
function buildSidebarSnapshot(runtime: WorkstreamRuntime): WorkstreamSnapshot {
  return { ...buildSnapshot(runtime, picker), ...systemLocale() };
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

function openWorkstreamResult(runtime?: WorkstreamRuntime, blockedDir?: string) {
  return workstreamBriefResult(runtime?.store, runtime?.github.isSyncing(), blockedDir, picker);
}

if (picker) {
  const expectedVersion = IntegerSchema.nonnegative().optional();
  server.registerTool('select_project', {
    title: '选择项目',
    description: '选择一个工作区根目录（Git 仓库、零仓库目录或多仓父目录），不初始化项目或接手编排。切换前需完成派工并复核结果。',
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
      workstreamId: z.string().optional(),
      orchestratorConversationId: z.string().optional(),
    }),
    _meta: PANE_META,
  },
  async ({ workspaceRoot, title, workstreamId, orchestratorConversationId: conversationId }) => withBinding(async () => {
    if (workspaceRoot !== undefined && picker) {
      const resolved = picker.resolveOpen(workspaceRoot);
      if (typeof resolved !== 'string') return resolved;
      workspaceRoot = resolved;
    }
    if (workspaceRoot) {
      const resolved = explicitRoot(workspaceRoot);
      if (isDisallowedWorkspaceRoot(resolved)) return openWorkstreamResult(undefined, resolved);
      if (!picker) openedProject = resolved;
      const runtime = getOrCreateRuntime(resolved, workstreamId ? { workstreamId } : undefined);
      if (!runtime.store.isInitialized()) runtime.store.initializeProject(title);
      if (workstreamId) {
        const manifest = readWorkspaceManifest(resolved);
        if (manifest && manifest.activeWorkstreamId !== workstreamId) {
          runtime.store.pin().switchWorkstream(workstreamId);
        }
      }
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
    if (!hasInitializedStream(resolved, workstreamId)) {
      const runtime = getOrCreateRuntime(resolved, { createIfMissing: false, workstreamId });
      return openWorkstreamResult(runtime);
    }
    const runtime = getOrCreateRuntime(resolved, workstreamId ? { workstreamId } : undefined);
    if (workstreamId) {
      const manifest = readWorkspaceManifest(resolved);
      if (manifest && manifest.activeWorkstreamId !== workstreamId) {
        runtime.store.pin().switchWorkstream(workstreamId);
      }
    }
    const { githubProject: ghProject } = claimOnOpen(runtime.store, conversationId, title);
    if (ghProject.enabled) {
      runtime.github.maybeAutoSync();
    }
    return openWorkstreamResult(runtime);
  })
);

server.registerTool(
  'list_workstreams',
  {
    title: 'List Workstreams',
    description: '列出当前工作区的仓库与所有工作流（含激活状态、任务计数与运行中 Worker）。',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: toolObject({
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workspaceRoot }) => {
    const { store } = await resolveRuntime(workspaceRoot);
    const registry = store.listWorkstreams();
    const stream = registry.streams.find((candidate) => candidate.id === registry.activeWorkstreamId);
    const lines = registry.streams.map((candidate) =>
      `${candidate.active ? '*' : ' '} ${candidate.name} (${candidate.id}) · ${candidate.incompleteTasks} open / ${candidate.completedTasks} done` +
      (candidate.runningWorkers ? ` · ${candidate.runningWorkers} running` : ''));
    const repos = registry.repos.map((repo) =>
      `${repo.name} (${repo.id}${repo.path ? (repo.path !== '.' ? ` @ ${repo.path}` : '') : repo.github ? ` · ${repo.github.owner}/${repo.github.repo} (remote)` : ''})`).join(', ');
    return jsonResult(
      `${registry.streams.length} workstream(s)` +
        (stream ? `; active: ${stream.name} (${stream.id})` : '') +
        (repos ? `; repositories: ${repos}` : '') +
        '\n' + lines.join('\n'),
      registry
    );
  }
);

server.registerTool(
  'create_workstream',
  {
    title: 'Create Workstream',
    description: '在当前工作区新建一个独立的工作流（独立任务编号、账本、线程、收件箱与运行记录），可选择立即激活。',
    inputSchema: toolObject({
      name: NonEmptyStringSchema,
      description: z.string().optional(),
      activate: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ name, description, activate, workspaceRoot }) => withBinding(async () => {
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const control = runtime.store.pin();
    const created = control.createWorkstream({ name, description, activate });
    const registry = control.listWorkstreams();
    const text = created.created
      ? `Created workstream "${created.stream.name}" (${created.stream.id})` +
        (activate ? ' and activated it.' : '.')
      : `Workstream "${created.stream.name}" already exists (${created.stream.id}).`;
    return jsonResult(text, {
      workstream: created.stream,
      ...registry,
    });
  })
);

server.registerTool(
  'switch_workstream',
  {
    title: 'Switch Workstream',
    description: '将当前工作区切换到指定工作流（按 id 或名称），原工作流有运行或排队中的 Worker 时拒绝切换。',
    inputSchema: toolObject({
      workstreamId: z.string().optional().describe('Workstream id or name.'),
      name: z.string().optional().describe('Alias for workstreamId.'),
      force: z.boolean().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ workstreamId, name, force, workspaceRoot }) => withBinding(async () => {
    const target = (workstreamId ?? name ?? '').trim();
    if (!target) throw new Error('Pass workstreamId (or name) of the workstream to switch to.');
    const runtime = await resolveOrchestratorRuntime(workspaceRoot);
    const control = runtime.store.pin();
    const switched = control.switchWorkstream(target, { force });
    const registry = control.listWorkstreams();
    const text = switched.switched
      ? `Switched from "${switched.previousActiveWorkstreamId}" to "${switched.stream.name}" (${switched.stream.id}).`
      : `"${switched.stream.name}" (${switched.stream.id}) is already active.`;
    return jsonResult(text, {
      ...switched,
      ...registry,
    });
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
    description: 'Create a deliverable task with task.json and plan.md BEFORE spawning any worker. In GitHub mode this opens its Issue, and the task has the number of that Issue: TASK-188 is Issue #188. A DRAFT-N is a task whose Issue could not be opened yet. Native milestones created with milestone=true get MILE-1, MILE-2, ... instead of TASK-N.',
    inputSchema: toolObject({
      title: NonEmptyStringSchema,
      notes: z.string().optional(),
      status: TaskStatusSchema.optional(),
      stage: StageSchema.nullable().optional(),
      priority: TaskPrioritySchema.optional(),
      parentTaskId: TaskRefSchema.nullable().optional(),
      fields: z.record(z.string(), FieldValueSchema).optional(),
      milestone: z.boolean().optional().describe('Mark the task as a milestone; native tasks get a MILE-N id.'),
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
      milestone: args.milestone,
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
  'search_workstream',
  {
    title: 'Search Workstream',
    description: '在当前项目和任务源按需检索任务、计划、共享文本、交付摘要和进度。默认 8 条，最多 20 条。摘录仅作参考，文件路径相对 .workstream/，用 read_task 或 list_workers 回查详情。',
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: toolObject({
      query: z.string().trim().min(1).max(512),
      limit: IntegerSchema.positive().max(20).optional(),
      // Reject oversized lists before Zod emits a separate validation error for each element.
      kinds: z.preprocess((value: string[]) =>
        Array.isArray(value) && value.length > SEARCH_KINDS.length ? null : value,
      z.array(z.enum(SEARCH_KINDS, { error: '未知的检索类型。' })).max(SEARCH_KINDS.length)).optional(),
      rebuild: z.boolean().optional(),
      workspaceRoot: z.string().min(1).optional(),
    }),
  },
  async (args, request) => withBinding(async () => {
    try {
      if (args.workspaceRoot && isDisallowedWorkspaceRoot(args.workspaceRoot)) throw new Error('目录受限。');
      const workspaceRoot = await requireWorkspaceRoot(args.workspaceRoot);
      const matches = await searchWorkstream({ ...args, workspaceRoot });
      const hits: SearchHit[] = [];
      const result = () => jsonResult(
        hits.map(hit => [hit.kind, hit.workerId ?? hit.artifactPath ?? hit.taskId, hit.snippet].join(' ')).join('\n')
          || '没有可显示的命中。请确认项目已初始化或调整查询。',
        { hits, truncated: hits.length < matches.length }
      );
      for (const hit of matches) {
        hits.push(hit);
        const frame = { jsonrpc: '2.0', id: request.requestId, result: result() };
        if (jsonBytes(frame) + 1 >= 8 * KiB) {
          hits.pop();
          break;
        }
      }
      return result();
    } catch {
      return { ...jsonResult(picker ? SELECT_PROJECT_HINT : '无法检索，请检查项目路径和记录。', { hits: [] }), isError: true };
    }
  })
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
      targetRepo: z.string().optional().describe('Repository id, name, relative path or GitHub owner/repo. Required for writing roles when the workspace has multiple repositories.'),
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
      targetRepo: args.targetRepo,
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
      targetRepo: z.string().optional(),
      workspaceRoot: z.string().optional(),
    }),
  },
  async ({ taskId: ref, workerId, prUrl, branchName, targetRepo, skills, workspaceRoot }, request) => withBinding(async () => {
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
    const resolvedTarget = resolveTargetRepo(store.workspaceRoot, targetRepo ?? implementer?.targetRepo ?? undefined, {
      readOnly: true,
    });
    const { hasGitWorktree, defaultBranch } = resolvedTarget.capabilities;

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
        baseRef: defaultBranch ? resolveBaseRef(resolvedTarget.repoRoot, defaultBranch) : null,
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
      targetRepo: targetRepo ?? implementer?.targetRepo ?? undefined,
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
if (exposeAppTools) {
  registerAppTools(server.registerTool.bind(server) as RegisterTool, {
    picker, explicitRoot, requireWorkspaceRoot, getOrCreateRuntime, resolveRuntime, resolveInitializedRuntime,
    resolveOrchestratorRuntime, withBinding, nonProjectResult, buildSidebarSnapshot, sidebarSnapshot,
  });
}

async function main() {
  await server.connect(transport);
}

main().catch((err) => {
  console.error('harness-workstream MCP server failed:', err);
  process.exit(1);
});
