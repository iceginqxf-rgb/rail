import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { pluginDataDir } from './data-dir.js';
import { approvalRepository, hasMergeAction } from './github/pr-approval.js';
import { GitHubProjectSync, type GitHubAuthentication } from './github/github-sync.js';
import { compactSnapshot, compactTranscript, handoffSummary, jsonBytes, KiB, preview, workerSummary } from './mcp-frame.js';
import { jsonResult } from './mcp-result.js';
import { SELECT_PROJECT_HINT, type ProjectPicker } from './picker.js';
import {
  CodexServiceTierSchema, DelegationModeSchema, IntegerSchema, NonEmptyStringSchema, ReasoningEffortSchema,
  RoleOverridePatchSchema, TaskRefSchema, toolObject, UiLanguagePreferenceSchema, WorkerProfileSelectionSchema,
} from './schemas.js';
import {
  beginWorkstreamDelivery, hasProjectFields, isDisallowedWorkspaceRoot, listKnownProjects, readGlobalProfiles,
  updateGlobalProfiles, WorkstreamStore,
} from './storage.js';
import { DEFAULT_STREAM_ID, readWorkspaceManifest, resolveStreamStatePath } from './workstreams.js';
import type { WorkstreamSnapshot } from './types.js';
import { detectAllClis, invalidateCliCache, loadAntigravityModels, pickBestAvailableProfile, startCliInstall } from './workers/adapters.js';
import { detectWorkspaceCapabilities } from './workers/capabilities.js';
import { createDefaultMergePipelineDeps, runMergeAndVerifyPipeline } from './workers/merge-pipeline.js';
import { WorkerRunner } from './workers/runner.js';
import { SkillApprovals } from './workers/skill-approvals.js';
import { parseWorkerTranscript } from './workers/transcript.js';

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

export interface WorkstreamRuntime {
  store: WorkstreamStore;
  runner: WorkerRunner;
  github: GitHubProjectSync;
}

export function buildSnapshot(runtime: WorkstreamRuntime, picker?: ProjectPicker | null): WorkstreamSnapshot {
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
  const registry = store.listWorkstreams();
  const meta = store.getWorkstreamMeta();
  const workstream = {
    id: meta.id,
    name: preview(meta.name, 512),
    ...(meta.description && { description: preview(meta.description, 1024) }),
  };
  const workstreams = registry.streams.map((stream) => ({
    ...stream,
    name: preview(stream.name, 512),
    ...(stream.description && { description: preview(stream.description, 1024) }),
  }));
  return compactSnapshot({
    workstream,
    workstreams,
    workspaceRepos: registry.repos,
    ...(picker && { pickerState: picker.snapshot(store, allWorkers) }),
    state: {
      ...state,
      // 仓库移动后，磁盘记录可能仍保留上次打开时的路径。
      ...((picker || store.followProjectHost) && { workspaceRoot: store.workspaceRoot, workstreamDir: store.workstreamDir }),
      githubProject: ghProject,
      initialized: store.isInitialized(),
    },
    tasks: tasks.map(task => ({ ...task, planPath: store.taskPlanPath(task.id) })) as WorkstreamSnapshot['tasks'],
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
    host: store.hostDescriptor.id,
  });
}

export function skillApprovals(store: WorkstreamStore): SkillApprovals {
  return new SkillApprovals(store.pluginDataDir, store.workspaceRoot);
}

export const resumeServiceTier = CodexServiceTierSchema.nullish().describe(
  'Codex only. Omit to keep the worker speed, or pass null to use the Codex default.'
);

type AppResult = ReturnType<typeof jsonResult> & { isError?: boolean };
type ResolveRuntime = (root?: string) => Promise<WorkstreamRuntime>;
interface AppContext {
  picker: ProjectPicker | null;
  explicitRoot(root: string): string;
  requireWorkspaceRoot(root?: string): Promise<string>;
  getOrCreateRuntime(root: string, options?: { createIfMissing?: boolean; workstreamId?: string }): WorkstreamRuntime;
  resolveRuntime: ResolveRuntime;
  resolveInitializedRuntime(root?: string): Promise<WorkstreamRuntime | null>;
  resolveOrchestratorRuntime: ResolveRuntime;
  withBinding(run: () => Promise<AppResult>): Promise<AppResult>;
  nonProjectResult(dir: string): AppResult;
  buildSidebarSnapshot(runtime: WorkstreamRuntime): WorkstreamSnapshot;
  sidebarSnapshot(input: { workspaceRoot?: string; acceptActiveContextAfter?: string }): Promise<AppResult>;
}

export type RegisterTool = <S extends z.ZodObject>(
  name: string,
  config: { title: string; description: string; inputSchema: S; _meta: typeof APP_ONLY_META },
  handler: (input: z.output<S>) => Promise<AppResult>
) => void;

/** Both transports use the same input schemas and the same app-only handlers. */
export function registerAppTools(registerTool: RegisterTool, context: AppContext) {
  const {
    picker, explicitRoot, requireWorkspaceRoot, getOrCreateRuntime, resolveRuntime, resolveInitializedRuntime,
    resolveOrchestratorRuntime, withBinding, nonProjectResult, buildSidebarSnapshot, sidebarSnapshot,
  } = context;

  registerTool(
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

  registerTool(
    'app_switch_workstream',
    {
      title: 'Switch Workstream (UI)',
      description: 'Switch the active workstream from the sidebar. Refused while the current workstream has running or pending workers.',
      inputSchema: toolObject({
        workstreamId: NonEmptyStringSchema.describe('Workstream id or name.'),
        workspaceRoot: z.string().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    async ({ workstreamId, workspaceRoot }) => withBinding(async () => {
      const runtime = await resolveRuntime(workspaceRoot);
      // Mutate a detached binding so in-flight operations keep their original store.
      const control = runtime.store.pin();
      const switched = control.switchWorkstream(workstreamId);
      const next = getOrCreateRuntime(runtime.store.workspaceRoot, { workstreamId: switched.activeWorkstreamId });
      const snapshot = buildSidebarSnapshot(next);
      const text = switched.switched
        ? `Switched to workstream "${switched.stream.name}".`
        : `Workstream "${switched.stream.name}" is already active.`;
      return jsonResult(text, snapshot);
    })
  );

  registerTool(
    'app_create_workstream',
    {
      title: 'Create Workstream (UI)',
      description: 'Create a non-duplicate workstream in the current workspace from the sidebar, optionally activating it immediately.',
      inputSchema: toolObject({
        name: NonEmptyStringSchema,
        description: z.string().optional(),
        activate: z.boolean().optional(),
        workspaceRoot: z.string().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    async ({ name, description, activate, workspaceRoot }) => withBinding(async () => {
      const runtime = await resolveRuntime(workspaceRoot);
      // Mutate a detached binding so in-flight operations keep their original store.
      const control = runtime.store.pin();
      const created = control.createWorkstream({ name, description, activate });
      const next = getOrCreateRuntime(runtime.store.workspaceRoot, { workstreamId: created.activeWorkstreamId });
      const snapshot = buildSidebarSnapshot(next);
      const text = created.created
        ? `Created workstream "${created.stream.name}"${activate ? ' and activated it.' : '.'}`
        : `Workstream "${created.stream.name}" already exists.`;
      return jsonResult(text, snapshot);
    })
  );

  registerTool(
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

  registerTool(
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

  registerTool(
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
        let stateFile: string | null = null;
        try {
          stateFile = root ? resolveStreamStatePath(root) : null;
        } catch {
          stateFile = null;
        }
        if (!root || isDisallowedWorkspaceRoot(root) ||
            !stateFile || !fs.statSync(stateFile, { throwIfNoEntry: false })?.isFile()) {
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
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

  registerTool(
    'app_merge_pr',
    {
      title: 'Merge Pull Request (UI)',
      description:
        '使用仓库对应的 GH_TOKEN 合并 PR，确认合并后完成所有关联任务，同步到 GitHub Projects v2 并关闭关联 Issue。',
      inputSchema: toolObject({
        prNumber: IntegerSchema.positive(),
        expectedRepo: NonEmptyStringSchema,
        expectedHeadOid: NonEmptyStringSchema,
        method: z.enum(['squash', 'merge', 'rebase']).optional(),
        deleteBranch: z.boolean().optional(),
        workspaceRoot: z.string().optional(),
      }),
      _meta: APP_ONLY_META,
    },
    async ({ prNumber, expectedRepo, expectedHeadOid, method, deleteBranch, workspaceRoot }) => {
      const runtime = await resolveRuntime(workspaceRoot);
      const endDelivery = beginWorkstreamDelivery(runtime.store.workspaceRoot);
      try {
        // The store, runner and GitHub binding stay on the workstream that began the merge.
        const bound = { store: runtime.store, runner: runtime.runner, github: runtime.github };
        const result = await bound.github.mergePullRequest({
          prNumber,
          expectedRepo,
          expectedHeadOid,
          method: method ?? 'squash',
          deleteBranch: deleteBranch ?? true,
        });
        if (result.merged !== true) return { ...jsonResult(result.reason, result), isError: true };
        const cleanupResults = deleteBranch === false ? [] :
          result.taskIds.map(id => bound.runner.cleanupWorktreesForTask(id, result));
        return jsonResult(`已通过 ${result.method} 合并 PR #${result.prNumber}。${result.syncErrors.join('。')}`,
          { ...result, cleanup: cleanupResults[0], cleanupResults });
      } finally {
        endDelivery();
      }
    }
  );

  registerTool(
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
      const endDelivery = beginWorkstreamDelivery(runtime.store.workspaceRoot);
      try {
        const { store, runner, github } = runtime;
        // All reads and writes below stay on the workstream that began the merge.
        // Validate the original card before the pipeline records any answers or runs gh.
        const readCard = () => store.listQuestionSets().find(q => q.id === input.questionSetId);
        let set = input.questionSetId ? readCard() : undefined;
        if (set && hasMergeAction(set)) {
          if (!input.prNumbers?.length) throw new Error('A mergeAction card requires PR targets.');
          const current = await github.prRepo(input.expectedRepo);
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
        const result = await runMergeAndVerifyPipeline(createDefaultMergePipelineDeps({ store, runner, github }), input);
        if (result.staleApproval) return { ...jsonResult(result.error!, result), isError: true };
        const merged =
          [...result.mergedPrs.map((n) => `#${n}`), ...(result.mergedBranches ?? [])].join(', ') || 'none';
        const done =
          result.mode === 'accept'
            ? `Accepted ${store.taskLabel(result.deliveredTaskId ?? input.taskId ?? '')} and marked it done.`
            : `Merged ${merged}; ${result.baseBranch ?? 'default branch'} at ${result.headCommit ?? 'unknown'}.`;
        return jsonResult(
          result.ok ? done : `Merge and verify failed (merged: ${merged}): ${result.error}`,
          result
        );
      } finally {
        endDelivery();
      }
    }
  );

  // === Project Management Tools (sidebar project picker / switcher) ===
  registerTool(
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

  registerTool(
    'app_list_projects',
    {
      title: 'List Known Workstream Projects',
      description: 'List all workstream projects previously opened on this machine, enriched with task and worker counts.',
      inputSchema: toolObject({}),
      _meta: APP_ONLY_META,
    },
    async () => {
      const projects = listKnownProjects(pluginDataDir());
      return jsonResult(`Found ${projects.length} project(s).`, { projects });
    }
  );
}

/** A long-lived, in-process host controls one explicit project, without binding a conversation. */
export function createProjectTools(store: WorkstreamStore, authenticate?: GitHubAuthentication) {
  const root = store.workspaceRoot;
  const makeRuntime = (bound: WorkstreamStore): WorkstreamRuntime => ({
    store: bound,
    runner: new WorkerRunner(bound),
    github: new GitHubProjectSync(bound, authenticate),
  });
  // Tools run on a detached binding so callers can still inspect `store`, while an
  // in-flight operation keeps the binding it started with.
  let runtime = makeRuntime(store.pin());
  const syncRuntime = () => {
    const callerId = store.getWorkstreamId();
    if (runtime.store.getWorkstreamId() === callerId) return;
    runtime = makeRuntime(store.pin(callerId));
  };
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<AppResult>>();
  const resolveRuntime = async () => {
    syncRuntime();
    return runtime;
  };
  const snapshot = () => buildSnapshot(runtime);
  registerAppTools((name, config, handler) => {
    tools.set(name, args => handler(config.inputSchema.parse({ ...args, workspaceRoot: root })));
  }, {
    picker: null,
    explicitRoot: () => root,
    requireWorkspaceRoot: async () => root,
    getOrCreateRuntime: (_root, options) => {
      const desired = options?.workstreamId;
      if (desired !== undefined) {
        const current = runtime.store;
        const legacyDefault = current.workstreamId === undefined && desired === DEFAULT_STREAM_ID &&
          !readWorkspaceManifest(current.workspaceRoot);
        if (current.workstreamId !== desired && !legacyDefault) {
          runtime = makeRuntime(current.pin(desired));
        }
        try {
          store.bindWorkstream(desired);
        } catch {
          // Keep the caller-visible store unchanged if the target cannot be bound.
        }
      }
      return runtime;
    },
    resolveRuntime,
    resolveInitializedRuntime: async () => store.isInitialized() ? runtime : null,
    resolveOrchestratorRuntime: async () => { throw new Error('No orchestrator session.'); },
    withBinding: run => run(),
    nonProjectResult: () => { throw new Error('Invalid workspace.'); },
    buildSidebarSnapshot: snapshot,
    sidebarSnapshot: async () => jsonResult('Snapshot loaded.', snapshot()),
  });
  return {
    isSyncing: () => runtime.github.isSyncing(),
    async callTool(name: string, args: Record<string, unknown>) {
      const tool = tools.get(name === 'app_refresh_clis' ? 'app_refresh_cli_status' : name);
      if (!tool) throw new Error('Unknown app tool: ' + name);
      if (typeof args.workerId === 'string' && !/^[\w-]+$/.test(args.workerId)) throw new Error('Invalid worker ID.');
      syncRuntime();
      return tool(args);
    },
  };
}
