import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GitHubProjectSync, MergeMethod, RemoteBranchResult } from '../github/github-sync.js';
import { StaleApprovalError, TaskLookupError, type DeliveryIdentity, type WorkstreamStore } from '../storage.js';
import type { TaskRecord, WorkerRunMeta, WorkspaceCapabilities } from '../types.js';
import type { CleanupResult, MergedHead } from './worktree-cleanup.js';
import { resolveBinary } from './adapters.js';
import {
  gitHubRemoteForCheckout,
  isGitCheckoutDirectory,
  listLocalWorkspaceRepos,
  repoAbsolutePath,
  resolveTargetRepo,
  resolveWorkerRepoRoot,
} from '../workstreams.js';
import { isWritingRole, type WorkerRunner } from './runner.js';

export interface MergeVerifyStepResult {
  command: string;
  exitCode: number;
  summary: string;
}

export type TaskDeliveryAction = 'local_merge' | 'accept';

export interface MergeAndVerifyResult {
  ok: boolean;
  mode?: 'pr' | TaskDeliveryAction;
  staleApproval?: boolean;
  deliveredTaskId?: string;
  baseBranch?: string | null;
  mergedBranches?: string[];
  mergedPrs: number[];
  cleanedTaskIds: string[];
  syncErrors?: string[];
  cleanupResults: CleanupResult[];
  remoteBranches: Array<RemoteBranchResult & { prNumber: number }>;
  headCommit?: string | null;
  verifyResults: MergeVerifyStepResult[];
  needsPluginReload: boolean;
  error?: string | null;
}

type QuestionAnswers = Array<{ header: string; question: string; answer: string | string[] }>;

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface MergeWorkspaceRepository {
  targetRepo: string;
  workspaceRoot: string;
  githubRepo?: string | null;
  name?: string;
  path?: string;
}

export interface MergePipelineDeps {
  workspaceRoot: string;
  answerQuestionSet(questionSetId: string, answers: QuestionAnswers): void;
  mergePullRequest(input: {
    prNumber: number;
    expectedRepo: string;
    method?: MergeMethod;
    deleteBranch?: boolean;
  }): Promise<{
    merged: boolean;
    reason?: string;
    taskId: string | null;
    taskIds?: string[];
    syncErrors?: string[];
    remoteBranch?: RemoteBranchResult;
  } & MergedHead>;
  cleanupWorktreesForTask(taskId: string, head: MergedHead): CleanupResult;
  capabilities(targetRepo?: string | null): WorkspaceCapabilities;
  /** Working tree for the target repository; defaults to the workspace root. */
  workspaceRootFor?(targetRepo?: string | null): string;
  /** All repositories in the workspace, so PR verification can pick an exact checkout. */
  workspaceRepositories?(): MergeWorkspaceRepository[];
  claimTaskDelivery?: WorkstreamStore['claimTaskDelivery'];
  readTask(identity: DeliveryIdentity): TaskRecord | null;
  /** Local tasks used to find linked workers before merging a PR. */
  listTasks?(): TaskRecord[];
  listWorkers(): WorkerRunMeta[];
  completeTask(identity: DeliveryIdentity): Promise<TaskRecord | void>;
  runCommand(command: string, args: string[], options: { cwd: string; timeoutMs: number }): Promise<CommandResult>;
  readFile(filePath: string): string | null;
  fileExists(filePath: string): boolean;
  postThreadUpdate(input: { text: string; author: 'system' }): void;
  updateLedger(input: { current: string; historyEntry: string }): void;
  prefersChinese?(taskIds: string[]): boolean;
  /** What to call the task in text, its local ID by default. */
  taskLabel?(taskId: string): string;
}

const COMMAND_TIMEOUT_MS = 180_000;
const OUTPUT_TAIL_CHARS = 16_000;
const VERIFY_SCRIPTS = ['typecheck', 'build', 'test'];
const TRANSIENT_GIT_ERROR =
  /TLS|SSL|handshake|timed? ?out|connection (was )?(reset|refused|closed)|could not resolve host|unable to access|early EOF|RPC failed|ECONNRESET/i;

function errorMessage(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).trim().slice(0, 600);
}

function summarize(result: CommandResult): string {
  const lines = `${result.stdout}\n${result.stderr}`
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (result.exitCode === 0) return (lines.at(-1) ?? 'ok').slice(0, 200);
  return lines.slice(-20).join('\n').slice(-1500) || `exit code ${result.exitCode}`;
}

export function detectLockfileInstallCommand(
  changedFiles: string[],
  opts: { hasPnpmLock: boolean; hasPackageLock: boolean }
): { command: string; args: string[] } | null {
  const changed = new Set(changedFiles.map((file) => file.trim()).filter(Boolean));
  if (changed.has('pnpm-lock.yaml') && opts.hasPnpmLock) {
    return { command: 'pnpm', args: ['install', '--frozen-lockfile'] };
  }
  if (changed.has('package-lock.json') && opts.hasPackageLock) {
    return { command: 'npm', args: ['ci'] };
  }
  return null;
}

interface PipelineContext {
  deps: MergePipelineDeps;
  result: MergeAndVerifyResult;
  cwd: string;
  fail(error: string): MergeAndVerifyResult;
  run(command: string, args: string[]): Promise<CommandResult>;
  inRoot(name: string): string;
}

function switchContextRepo(ctx: PipelineContext, deps: MergePipelineDeps, targetRepo?: string | null): void {
  ctx.cwd = deps.workspaceRootFor ? deps.workspaceRootFor(targetRepo) : deps.workspaceRoot;
}

function repoMatchesReference(repo: MergeWorkspaceRepository, reference: string): boolean {
  const needle = reference.trim().toLowerCase();
  if (!needle) return false;
  const candidates = [
    repo.targetRepo,
    repo.name,
    repo.path,
    repo.githubRepo,
    repo.path && repo.path !== '.' ? path.basename(repo.path) : undefined,
  ];
  return candidates.some((candidate) => candidate?.trim().toLowerCase() === needle);
}

function taskLinkedToPullRequests(
  task: TaskRecord,
  expectedRepo: string,
  prNumbers: ReadonlySet<number>
): boolean {
  const expected = expectedRepo.trim().toLowerCase();
  for (const link of task.links ?? []) {
    const candidate = 'pr_url' in link
      ? { url: link.pr_url, repo: link.repo }
      : 'url' in link ? { url: link.url.url, repo: undefined } : null;
    if (!candidate) continue;
    const match = /github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/i.exec(candidate.url);
    if (!match || !prNumbers.has(Number(match[3]))) continue;
    const repo = candidate.repo?.trim().toLowerCase() || `${match[1]}/${match[2]}`.toLowerCase();
    if (repo === expected) return true;
  }
  return false;
}

function validateLinkedWorkerRepos(
  resolved: { targetRepo: string | null; repositories: MergeWorkspaceRepository[] },
  targetRepo: string | null | undefined,
  expectedRepo: string,
  linkedTaskIds: string[],
  workers: WorkerRunMeta[],
  headRefNames: Set<string>
): { error?: string; repository?: MergeWorkspaceRepository } {
  const linkedWorkers = workers.filter((worker) =>
    isWritingRole(worker.role) && worker.targetRepo && linkedTaskIds.includes(worker.taskId));
  const branchWorkers = linkedWorkers.filter((worker) => worker.branchName && headRefNames.has(worker.branchName));
  const relevantWorkers = branchWorkers.length > 0 ? branchWorkers : linkedWorkers;
  const linkedRepos = new Map<string, MergeWorkspaceRepository>();
  for (const worker of relevantWorkers) {
    const repo = resolved.repositories.find((candidate) => repoMatchesReference(candidate, worker.targetRepo!));
    if (!repo) {
      return { error: `Cannot determine the workspace repository for ${worker.workerId} (${worker.targetRepo}).` };
    }
    linkedRepos.set(repo.targetRepo, repo);
  }
  if (linkedRepos.size > 1) {
    return {
      error:
        `Linked tasks ${linkedTaskIds.join(', ')} span multiple repositories ` +
        `(${[...linkedRepos.keys()].join(', ')}); cannot choose one verification target.`,
    };
  }
  const linkedRepo = [...linkedRepos.values()][0];
  const expected = resolved.repositories.find((repo) => repo.targetRepo === targetRepo);
  const finalRepo = linkedRepo ?? expected;
  if (!finalRepo) {
    return { error: `Cannot determine a unique workspace repository for ${expectedRepo}.` };
  }
  if (linkedRepo && linkedRepo.targetRepo !== targetRepo) {
    return {
      error:
        `PR repository ${expectedRepo} resolves to ${targetRepo}, ` +
        `but linked worker targets ${linkedRepo.targetRepo}.`,
    };
  }
  return { repository: finalRepo };
}

function normalizeGitHubRepoName(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return `${parts[0]}/${parts[1]}`.toLowerCase();
}

function checkoutGitHubRepo(repo: MergeWorkspaceRepository): string | null {
  const configured = normalizeGitHubRepoName(repo.githubRepo);
  const origin = gitHubRemoteForCheckout(repo.workspaceRoot);
  const actual = origin ? normalizeGitHubRepoName(`${origin.owner}/${origin.repo}`) : null;
  // The actual checkout origin must match both expectedRepo and any manifest binding.
  if (!actual) return null;
  if (configured && configured !== actual) return null;
  return actual;
}

function resolvePrRepositories(
  ctx: PipelineContext,
  expectedRepo: string
): { targetRepo: string | null; workspaceRoot: string | null; repositories: MergeWorkspaceRepository[]; error?: string } {
  const allRepositories = ctx.deps.workspaceRepositories?.() ?? [];
  const repositories: MergeWorkspaceRepository[] = [];
  for (const repo of allRepositories) {
    if (typeof repo.workspaceRoot !== 'string' || repo.workspaceRoot.trim().length === 0) continue;
    const workspaceRoot = path.resolve(repo.workspaceRoot);
    if (!isGitCheckoutDirectory(workspaceRoot)) continue;
    repositories.push({ ...repo, workspaceRoot });
  }
  const expected = normalizeGitHubRepoName(expectedRepo);
  const matches = expected
    ? repositories.filter((repo) => checkoutGitHubRepo(repo) === expected)
    : [];
  if (matches.length === 1) {
    return { targetRepo: matches[0].targetRepo, workspaceRoot: matches[0].workspaceRoot, repositories };
  }
  const available = repositories.length > 0
    ? repositories.map((repo) => repo.targetRepo).join(', ')
    : '(none)';
  const error = matches.length === 0
    ? `Cannot determine a unique workspace repository for ${expectedRepo}. ` +
      `No local workspace checkout matches it; remote-only repositories cannot be merged locally. ` +
      `Available local repositories: ${available}.`
    : `Cannot determine a unique workspace repository for ${expectedRepo}. ` +
      `Multiple local workspace checkouts match: ${matches.map((repo) => repo.targetRepo).join(', ')}.`;
  return { targetRepo: null, workspaceRoot: null, repositories, error };
}

/** Installs when the lockfile changed, then runs the verify scripts. Returns the error, if any. */
async function verifyWorkspace(
  { deps, result, run, inRoot }: PipelineContext,
  preHead: string
): Promise<string | null> {
  if (!deps.fileExists(inRoot('package.json'))) return null;
  let scripts: Record<string, unknown>;
  try {
    scripts = JSON.parse(deps.readFile(inRoot('package.json')) ?? '').scripts ?? {};
  } catch (err) {
    return `Could not read package.json: ${errorMessage(err)}`;
  }
  if (preHead && (!result.headCommit || !preHead.startsWith(result.headCommit))) {
    const diffRes = await run('git', ['diff', '--name-only', preHead, 'HEAD']);
    const installCmd =
      diffRes.exitCode === 0
        ? detectLockfileInstallCommand(diffRes.stdout.split(/\r?\n/), {
            hasPnpmLock: deps.fileExists(inRoot('pnpm-lock.yaml')),
            hasPackageLock: deps.fileExists(inRoot('package-lock.json')),
          })
        : null;
    if (installCmd) {
      const command = `${installCmd.command} ${installCmd.args.join(' ')}`;
      const step = await run(installCmd.command, installCmd.args);
      result.verifyResults.push({ command, exitCode: step.exitCode, summary: summarize(step) });
      if (step.exitCode !== 0) return `${command} failed with exit code ${step.exitCode}.`;
    }
  }
  const packageManager = deps.fileExists(inRoot('pnpm-lock.yaml')) ? 'pnpm' : 'npm';
  for (const script of VERIFY_SCRIPTS) {
    if (typeof scripts[script] !== 'string') continue;
    const command = `${packageManager} run ${script}`;
    const step = await run(packageManager, ['run', script]);
    result.verifyResults.push({ command, exitCode: step.exitCode, summary: summarize(step) });
    if (step.exitCode !== 0) return `${command} failed with exit code ${step.exitCode}.`;
  }
  return null;
}

async function readHead(run: PipelineContext['run']): Promise<string> {
  const res = await run('git', ['rev-parse', 'HEAD']);
  return res.exitCode === 0 ? res.stdout.trim() : '';
}

async function readShortHead(run: PipelineContext['run']): Promise<string | null> {
  const res = await run('git', ['rev-parse', '--short', 'HEAD']);
  return res.exitCode === 0 ? res.stdout.trim() || null : null;
}

// Reporting must not turn a finished delivery into a failure.
function report(
  { deps, result, inRoot }: PipelineContext,
  input: { zh: boolean; current: string; taskIds: string[] }
): MergeAndVerifyResult {
  const { zh, current } = input;
  const tasks = input.taskIds.map((id) => `\`${deps.taskLabel?.(id) ?? id}\``).join(' ');
  const checks = result.verifyResults.map((r) => r.command).join(', ');
  result.needsPluginReload =
    deps.fileExists(inRoot('plugin.json')) && deps.fileExists(inRoot('mcp_config.json'));
  result.ok = true;
  const details = [
    current,
    result.syncErrors?.join('。'),
    tasks && (zh ? `任务：${tasks}` : `Tasks: ${tasks}`),
    checks ? (zh ? `验证通过：${checks}` : `Verified: ${checks}`) : zh ? '未运行验证。' : 'Verification not run.',
    result.needsPluginReload && (zh ? '需要重新加载插件。' : 'Reload the plugin.'),
  ]
    .filter(Boolean)
    .join('\n');
  try {
    deps.postThreadUpdate({ text: details, author: 'system' });
    deps.updateLedger({ current, historyEntry: current });
  } catch (err) {
    result.error = `Delivered, but the thread/ledger update failed: ${errorMessage(err)}`;
  }
  return result;
}

export async function runMergeAndVerifyPipeline(
  deps: MergePipelineDeps,
  input: {
    prNumbers?: number[];
    expectedRepo?: string;
    /** Delivers a task that has no pull request. */
    taskId?: string;
    /** What the user was shown; the run is refused if the workspace no longer matches. */
    action?: TaskDeliveryAction;
    /** The worker whose branch the user approved, when the decision named one. */
    workerId?: string;
    method?: MergeMethod;
    deleteBranch?: boolean;
    verify?: boolean;
    questionSetId?: string;
    answers?: QuestionAnswers;
  }
): Promise<MergeAndVerifyResult> {
  const result: MergeAndVerifyResult = {
    ok: false,
    mergedPrs: [],
    cleanedTaskIds: [],
    cleanupResults: [],
    remoteBranches: [],
    headCommit: null,
    verifyResults: [],
    needsPluginReload: false,
    error: null,
  };
  const ctx: PipelineContext = {
    deps,
    result,
    cwd: deps.workspaceRoot,
    fail: (error) => ({ ...result, ok: false, error }),
    run: (command, args) => deps.runCommand(command, args, { cwd: ctx.cwd, timeoutMs: COMMAND_TIMEOUT_MS }),
    inRoot: (name) => path.join(ctx.cwd, name),
  };

  const prNumbers = [...new Set(input.prNumbers ?? [])];
  const approval = input.questionSetId && input.answers ? { id: input.questionSetId, answers: input.answers } : undefined;
  if (!prNumbers.length) {
    if (!input.taskId || !deps.claimTaskDelivery) return ctx.fail('Nothing to deliver: pass prNumbers or taskId.');
    let identity: DeliveryIdentity;
    try {
      identity = deps.claimTaskDelivery(input.taskId, approval);
    } catch (err) {
      // A vanished target must not trigger the sidebar's ordinary answer fallback.
      if (err instanceof StaleApprovalError || (approval && err instanceof TaskLookupError)) result.staleApproval = true;
      return ctx.fail(errorMessage(err));
    }
    return deliverTask(ctx, identity, input);
  }

  if (approval) {
    try {
      deps.answerQuestionSet(approval.id, approval.answers);
    } catch (err) {
      return ctx.fail(`Failed to record answers: ${errorMessage(err)}`);
    }
  }
  return mergePullRequests(ctx, prNumbers, input);
}

function recordCleanup({ deps, result }: PipelineContext, taskId: string, head: MergedHead) {
  const cleanup = deps.cleanupWorktreesForTask(taskId, head);
  result.cleanupResults.push(cleanup);
  if (cleanup.worktree.status === 'removed' && !result.cleanedTaskIds.includes(taskId)) {
    result.cleanedTaskIds.push(taskId);
  }
}

async function mergePullRequests(
  ctx: PipelineContext,
  prNumbers: number[],
  input: { expectedRepo?: string; method?: MergeMethod; deleteBranch?: boolean; verify?: boolean }
): Promise<MergeAndVerifyResult> {
  const { deps, result, fail, run } = ctx;
  result.mode = 'pr';
  if (!input.expectedRepo) return fail('Missing expected GitHub repository. Refresh before merging.');
  const resolved = resolvePrRepositories(ctx, input.expectedRepo);
  if (resolved.error) return fail(resolved.error);
  const multiRepo = resolved.repositories.length > 1;
  let targetRepo: string | null | undefined = resolved.targetRepo;
  let targetWorkspaceRoot = resolved.workspaceRoot;
  if (!targetRepo) {
    return fail(`Cannot determine a unique workspace repository for ${input.expectedRepo}.`);
  }
  // Pin the exact local checkout before any merge mutation, local command, or cleanup.
  ctx.cwd = targetWorkspaceRoot ?? (deps.workspaceRootFor
    ? deps.workspaceRootFor(targetRepo)
    : deps.workspaceRoot);
  const prNumberSet = new Set(prNumbers);
  const prelinkedTaskIds = multiRepo
    ? (deps.listTasks?.() ?? [])
        .filter((task) => taskLinkedToPullRequests(task, input.expectedRepo!, prNumberSet))
        .map((task) => task.id)
    : [];
  if (multiRepo && prelinkedTaskIds.length > 0) {
    const preflight = validateLinkedWorkerRepos(
      resolved, targetRepo, input.expectedRepo, prelinkedTaskIds, deps.listWorkers(), new Set()
    );
    if (preflight.error) return fail(preflight.error);
  }

  const linkedTaskIds: string[] = [];
  const headRefNames = new Set<string>();
  const pendingCleanups: Array<{ taskId: string; head: MergedHead }> = [];
  for (const prNumber of prNumbers) {
    let pr;
    try {
      pr = await deps.mergePullRequest({
        prNumber,
        expectedRepo: input.expectedRepo,
        method: input.method ?? 'squash',
        deleteBranch: input.deleteBranch ?? true,
      });
    } catch (err) {
      if (!multiRepo) return fail(`Failed to merge PR #${prNumber}: ${errorMessage(err)}`);
      for (const entry of pendingCleanups) recordCleanup(ctx, entry.taskId, entry.head);
      return fail(`Failed to merge PR #${prNumber}: ${errorMessage(err)}`);
    }
    if (pr.merged !== true) {
      if (!multiRepo) return fail(`PR #${prNumber}: ${pr.reason || 'Merge not confirmed'}`);
      for (const entry of pendingCleanups) recordCleanup(ctx, entry.taskId, entry.head);
      return fail(`PR #${prNumber}: ${pr.reason || 'Merge not confirmed'}`);
    }
    result.mergedPrs.push(prNumber);
    if (pr.remoteBranch) result.remoteBranches.push({ prNumber, ...pr.remoteBranch });
    const { taskId, headRefName, headSha } = pr;
    if (headRefName) headRefNames.add(headRefName);
    if (pr.syncErrors?.length) (result.syncErrors ??= []).push(...pr.syncErrors);
    for (const id of pr.taskIds ?? (taskId ? [taskId] : [])) {
      if (!linkedTaskIds.includes(id)) linkedTaskIds.push(id);
      if (input.deleteBranch !== false) {
        const head = { headRefName, headSha };
        if (multiRepo) pendingCleanups.push({ taskId: id, head });
        else recordCleanup(ctx, id, head);
      }
    }
  }

  if (multiRepo) {
    const validationTaskIds = [...new Set([...prelinkedTaskIds, ...linkedTaskIds])];
    const validation = validateLinkedWorkerRepos(
      resolved, targetRepo, input.expectedRepo, validationTaskIds, deps.listWorkers(), headRefNames
    );
    if (!validation.repository) return fail(validation.error!);
    const finalRepo = validation.repository;
    targetRepo = finalRepo.targetRepo;
    targetWorkspaceRoot = finalRepo.workspaceRoot;
    ctx.cwd = targetWorkspaceRoot ?? (deps.workspaceRootFor && targetRepo
      ? deps.workspaceRootFor(targetRepo)
      : deps.workspaceRoot);
    for (const entry of pendingCleanups) recordCleanup(ctx, entry.taskId, entry.head);
  }

  const branch = deps.capabilities(targetRepo).defaultBranch;
  if (!branch) return fail('Merged, but the default branch could not be determined.');
  result.baseBranch = branch;
  const checkout = await run('git', ['checkout', branch]);
  if (checkout.exitCode !== 0) return fail(`git checkout ${branch} failed: ${summarize(checkout)}`);
  const preHead = input.verify !== false ? await readHead(run) : '';
  const pullArgs = ['pull', '--ff-only', 'origin', branch];
  let pull = await run('git', pullArgs);
  if (pull.exitCode !== 0 && TRANSIENT_GIT_ERROR.test(`${pull.stderr}\n${pull.stdout}`)) {
    pull = await run('git', pullArgs);
  }
  if (pull.exitCode !== 0) return fail(`git pull --ff-only origin ${branch} failed: ${summarize(pull)}`);
  result.headCommit = await readShortHead(run);

  if (input.verify !== false) {
    const error = await verifyWorkspace(ctx, preHead);
    if (error) return fail(error);
  }

  const zh = deps.prefersChinese?.(linkedTaskIds) ?? false;
  const prs = result.mergedPrs.map((n) => `#${n}`).join(zh ? '、' : ', ');
  const commit = result.headCommit ?? 'unknown';
  const current = zh ? `已合并 PR ${prs}，${branch} 位于 ${commit}。` : `Merged PR ${prs}; ${branch} is at ${commit}.`;
  return report(ctx, { zh, current, taskIds: linkedTaskIds });
}

interface BranchCandidate {
  worker: WorkerRunMeta;
  branch: string;
  headSha: string;
  uncommitted: boolean;
}

/**
 * Picks the one worker branch to deliver. A task can hold rejected or superseded attempts, so
 * unless `workerId` names the approved one, anything but a single unambiguous branch is refused.
 */
async function selectWorkerBranch(
  { deps, run }: PipelineContext,
  task: TaskRecord,
  writers: WorkerRunMeta[],
  base: string,
  workerId: string | undefined
): Promise<{ error: string } | BranchCandidate> {
  const label = deps.taskLabel?.(task.id) ?? task.id;
  const completed = writers.filter((w) => w.status === 'completed' && (!workerId || w.workerId === workerId));
  if (workerId && completed.length === 0) {
    return { error: `${workerId} is not a completed writing worker of ${label}.` };
  }
  const candidates: BranchCandidate[] = [];
  for (const worker of completed) {
    const branch = worker.branchName;
    if (!branch) continue;
    const exists = await run('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    if (exists.exitCode !== 0) continue;
    let uncommitted = false;
    const wtPath = worker.worktreePath;
    if (wtPath && path.resolve(wtPath) !== path.resolve(deps.workspaceRoot) && deps.fileExists(wtPath)) {
      const status = await run('git', ['-C', wtPath, 'status', '--porcelain']);
      uncommitted = status.exitCode !== 0 || status.stdout.trim() !== '';
    }
    const ahead = await run('git', ['rev-list', '--count', `${base}..${branch}`]);
    if (ahead.exitCode !== 0) return { error: `Could not compare ${branch} with ${base}: ${summarize(ahead)}` };
    // Uncommitted work counts too, or a redo that forgot to commit would leave the old branch "unique".
    if (uncommitted || Number(ahead.stdout.trim()) > 0) candidates.push({ worker, branch, headSha: exists.stdout.trim(), uncommitted });
  }

  const [pick] = candidates;
  if (!pick) return { error: `No committed changes on the worker branches of ${label} to merge into ${base}.` };
  if (candidates.length > 1) {
    return {
      error: `More than one worker branch of ${label} holds work (${candidates.map((c) => c.branch).join(', ')}); only the approved one may be merged. Name it (ws/<workerId>) in a new merge card.`,
    };
  }
  if (!workerId) {
    // `writers` is newest first; a verification pass checks an attempt rather than replacing it.
    const newer = writers.slice(0, writers.indexOf(pick.worker)).find((w) => w.role !== 'verification');
    if (newer) {
      return {
        error: `${newer.workerId} is a newer attempt than ${pick.branch} (${newer.status}); name the branch to merge (ws/<workerId>) in a new merge card.`,
      };
    }
  }
  if (pick.uncommitted) {
    return { error: `${pick.worker.workerId} has uncommitted changes in its worktree; resume it to commit them first.` };
  }
  if (pick.worker.baseCommit) {
    const onBase = await run('git', ['merge-base', '--is-ancestor', pick.worker.baseCommit, base]);
    if (onBase.exitCode !== 0) {
      return { error: `${pick.branch} was forked from a commit that is not on ${base}; merging it would bring unrelated work along.` };
    }
  }
  return pick;
}

/** Squash-merges one worker branch into `base` as a single commit. */
async function squashLocalBranch(
  { deps, result, run }: PipelineContext,
  task: TaskRecord,
  { branch, headSha }: BranchCandidate,
  base: string
): Promise<{ error: string } | { preHead: string }> {
  const dirty = await run('git', ['status', '--porcelain', '--untracked-files=no']);
  if (dirty.exitCode !== 0 || dirty.stdout.trim()) {
    return { error: 'The workspace has uncommitted changes; commit or stash them before merging.' };
  }
  const checkout = await run('git', ['checkout', base]);
  if (checkout.exitCode !== 0) return { error: `git checkout ${base} failed: ${summarize(checkout)}` };
  const preHead = await readHead(run);

  // `merge --squash` records no MERGE_HEAD, so `reset --merge` is the way to undo it.
  const squash = await run('git', ['merge', '--squash', headSha]);
  if (squash.exitCode !== 0) {
    await run('git', ['reset', '--merge']);
    return { error: `git merge --squash ${branch} failed: ${summarize(squash)}` };
  }
  const staged = await run('git', ['diff', '--cached', '--quiet']);
  if (staged.exitCode !== 0) {
    const commit = await run('git', ['commit', '-m', `${task.title} (${deps.taskLabel?.(task.id) ?? task.id})`]);
    if (commit.exitCode !== 0) {
      await run('git', ['reset', '--merge']);
      return { error: `git commit of ${branch} failed: ${summarize(commit)}` };
    }
  }
  result.mergedBranches?.push(branch);
  return { preHead };
}

async function deliverTask(
  ctx: PipelineContext,
  identity: DeliveryIdentity,
  input: { action?: TaskDeliveryAction; workerId?: string; verify?: boolean }
): Promise<MergeAndVerifyResult> {
  const { deps, result, fail, run } = ctx;
  let task: TaskRecord | null;
  try {
    task = deps.readTask(identity);
  } catch (err) {
    return fail(errorMessage(err));
  }
  if (!task) return fail(`Task ${identity.id} not found.`);
  let taskId = task.id;
  const label = deps.taskLabel?.(taskId) ?? taskId;

  const writers = deps.listWorkers().filter((w) => w.taskId === taskId && isWritingRole(w.role));
  const busy = writers.find((w) => w.status === 'running' || w.status === 'pending');
  if (busy) return fail(`${busy.workerId} is still ${busy.status} on ${label}.`);
  const scopedWorker = input.workerId
    ? writers.find((w) => w.workerId === input.workerId)
    : writers.find((w) => w.status === 'completed' && w.targetRepo) ?? writers.find((w) => w.targetRepo);
  const targetRepo = scopedWorker?.targetRepo ?? null;
  switchContextRepo(ctx, deps, targetRepo);
  const capabilities = deps.capabilities(targetRepo);
  const action: TaskDeliveryAction = capabilities.hasGitWorktree ? 'local_merge' : 'accept';
  result.mode = action;
  if (input.action && input.action !== action) {
    return fail('The Git state of the workspace changed since this decision was shown.');
  }

  let mergedHead: MergedHead | undefined;
  if (action === 'local_merge') {
    if (capabilities.hasGitHubRemote) return fail('This repository has a GitHub remote; merge its pull request instead.');
    const base = capabilities.defaultBranch;
    if (!base) return fail('The default branch could not be determined.');
    result.baseBranch = base;
    result.mergedBranches = [];
    const picked = await selectWorkerBranch(ctx, task, writers, base, input.workerId);
    if ('error' in picked) return fail(picked.error);
    // Branch selection runs git without locks. Recheck the task and the selected worker before merging.
    try {
      const current = deps.readTask(identity);
      if (!current || !deps.listWorkers().some(w => w.workerId === picked.worker.workerId && w.taskId === current.id)) {
        return fail('The selected worker no longer belongs to this task.');
      }
      task = current;
    } catch (err) {
      return fail(errorMessage(err));
    }
    const merged = await squashLocalBranch(ctx, task, picked, base);
    if ('error' in merged) return fail(merged.error);
    result.headCommit = await readShortHead(run);
    if (input.verify !== false) {
      const error = await verifyWorkspace(ctx, merged.preHead);
      if (error) return fail(`Merged into ${base}, but verification failed: ${error}`);
    }
    mergedHead = { headRefName: picked.branch, headSha: picked.headSha };
  }

  try {
    const done = await deps.completeTask(identity);
    taskId = done?.id ?? task.id;
    result.deliveredTaskId = taskId;
  } catch (err) {
    return fail(`Could not mark ${label} done: ${errorMessage(err)}`);
  }

  if (mergedHead) recordCleanup(ctx, taskId, mergedHead);
  const zh = deps.prefersChinese?.([taskId]) ?? false;
  const branches = (result.mergedBranches ?? []).join(zh ? '、' : ', ');
  const commit = result.headCommit ?? 'unknown';
  const current =
    action === 'accept'
      ? zh
        ? `${label} 已验收并标记完成（无 Git，跳过合并）。`
        : `Accepted ${label} and marked it done (no Git worktree, nothing to merge).`
      : zh
        ? `已将 ${branches} 本地 squash 合并到 ${result.baseBranch}（${commit}）。`
        : `Squash-merged ${branches} into ${result.baseBranch}, now at ${commit}.`;
  return report(ctx, { zh, current, taskIds: [taskId] });
}

function runCommand(
  command: string,
  args: string[],
  { cwd, timeoutMs }: { cwd: string; timeoutMs: number }
): Promise<CommandResult> {
  // The MCP server may be launched by a GUI app with a minimal PATH.
  const binary = resolveBinary(command) ?? command;
  const searchPath = [process.env.PATH, path.dirname(process.execPath), path.dirname(binary)]
    .filter((entry) => entry && entry !== '.')
    .join(path.delimiter);
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(binary, args, {
      cwd,
      env: { ...process.env, PATH: searchPath, CI: 'true', GIT_TERMINAL_PROMPT: '0' },
      // stdin must not be inherited: it carries the MCP transport.
      stdio: ['ignore', 'pipe', 'pipe'],
      // Own process group, so a timeout also stops grandchildren (test runners etc.).
      detached: process.platform !== 'win32',
    });
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-OUTPUT_TAIL_CHARS);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-OUTPUT_TAIL_CHARS);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout,
        stderr: timedOut ? `${stderr}\nTimed out after ${timeoutMs}ms` : stderr,
      });
    });
  });
}

export function createDefaultMergePipelineDeps(runtime: {
  store: WorkstreamStore;
  runner: WorkerRunner;
  github: GitHubProjectSync;
}): MergePipelineDeps {
  const { store, runner, github } = runtime;
  return {
    workspaceRoot: store.workspaceRoot,
    answerQuestionSet: (questionSetId, answers) => {
      store.answerQuestionSet(questionSetId, answers, { requirePending: true });
    },
    mergePullRequest: (input) => github.mergePullRequest(input),
    cleanupWorktreesForTask: (taskId, head) => runner.cleanupWorktreesForTask(taskId, head),
    capabilities: (targetRepo) =>
      resolveTargetRepo(store.workspaceRoot, targetRepo ?? undefined, { readOnly: true }).capabilities,
    workspaceRootFor: (targetRepo) => resolveWorkerRepoRoot(store.workspaceRoot, targetRepo ?? undefined),
    workspaceRepositories: () => listLocalWorkspaceRepos(store.workspaceRoot).map((repo) => ({
      targetRepo: repo.id,
      workspaceRoot: repoAbsolutePath(store.workspaceRoot, repo),
      githubRepo: repo.github ? `${repo.github.owner}/${repo.github.repo}` : null,
      name: repo.name,
      path: repo.path,
    })),
    claimTaskDelivery: (ref, approval) => store.claimTaskDelivery(ref, approval),
    readTask: identity => store.readDeliveryTask(identity),
    listTasks: () => store.listAllTasks().tasks,
    listWorkers: () => store.listAllWorkers(),
    completeTask: async identity => {
      const task = store.completeDeliveryTask(identity);
      const project = store.getState().githubProject;
      if (project.enabled && project.autoSyncOnTaskUpdate) {
        try {
          // Sync can itself adopt the Issue number. Report and clean up against the resulting ID.
          return await github.syncTask(task);
        } catch {
          // Non-fatal; recorded in state.githubProject.lastError.
        }
      }
      return task;
    },
    runCommand,
    readFile: (filePath) => (fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null),
    fileExists: (filePath) => fs.existsSync(filePath),
    postThreadUpdate: (input) => {
      store.postThreadUpdate(input);
    },
    updateLedger: (input) => {
      store.updateLedger(input);
    },
    taskLabel: (taskId) => store.taskLabel(taskId),
    prefersChinese: (taskIds) =>
      Boolean(store.getProfiles().uiLanguage?.startsWith('zh')) ||
      taskIds.some((id) => /[\u4e00-\u9fff]/.test(store.readTask(id)?.title ?? '')),
  };
}
