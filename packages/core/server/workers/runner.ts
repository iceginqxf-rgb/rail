import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { HOST, NATIVE_PROVIDER } from '../data-dir.js';
import { assertNativeDispatchFits, type NativeDispatch } from '../mcp-result.js';
import { serviceTierFields, supportsServiceTier } from '../service-tier.js';
import { isNativeWorker } from '../types.js';
import { HANDOFF_JSON_SCHEMA, HandoffSubmissionSchema, WorkerSkillsSchema } from '../schemas.js';
import { isSameRealPath, withStreamMutationLock, type WorkstreamStore } from '../storage.js';
import { resolveTargetRepo, resolveWorkerRepoRoot, workspaceDataDir } from '../workstreams.js';
import type {
  CodexServiceTier,
  DelegationMode,
  HandoffRecord,
  ReasoningEffort,
  WorkerFailureReason,
  WorkerProvider,
  WorkerRole,
  WorkerRunMeta,
  WorkspaceCapabilities,
} from '../types.js';
import {
  buildWorkerBrief,
  detectAllClis,
  HANDOFF_EXAMPLE,
  invalidateCliCache,
  pickBestAvailableProfile,
  profileForProvider,
  CLI_ADAPTERS,
  WORKER_ADAPTERS,
} from './adapters.js';
import {
  claimServer, clearServer, findOwner, hasLiveInterruptedCli, isReleaseRequested, readHost, releaseWorker,
} from './worker-owner.js';
import { cleanupMergedHead, type MergedHead } from './worktree-cleanup.js';
import {
  readSkillIntent, routeSkills, saveSkillIntent, SkillRedactor, SKILLS_UNAVAILABLE,
} from './skill-routing.js';
import { SkillApprovals } from './skill-approvals.js';
import type { SkillRoute, WorkerCommandSpec } from './types.js';
import { lockWorkspaceWriteSlot } from './workspace-write-slot.js';
import {
  finishReleases, listAbandonedWorktrees, LOCK_TIMEOUT_MS, lockWorktree, releaseAbandonedWorktree, restoreWorktree,
  type ReleaseResult,
} from './worktree-release.js';

export interface SpawnWorkerOptions {
  taskId: string;
  title: string;
  prompt: string;
  role?: WorkerRole;
  provider?: WorkerProvider;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  serviceTier?: CodexServiceTier;
  /** Inline the task's plan.md into the worker brief (default true). */
  includePlan?: boolean;
  /** Workspace repo id/name/owner-repo; required for writing roles in multi-repo workspaces. */
  targetRepo?: string;
  skills?: string[];
  /** Reply metadata for the preflight in the worker host. */
  nativeDispatch?: NativeDispatch;
  /** Chosen beforehand by a server that hands the worker to a host. */
  workerId?: string;
  onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>;
}

export const createWorkerId = (): string => `wrk_${crypto.randomBytes(4).toString('hex')}`;

const PLAN_HEADING = '## Task Plan (plan.md)';

export function mergePromptWithPlan(
  prompt: string,
  planContent: string | null | undefined,
  maxChars = 12000
): string {
  const plan = planContent?.trim();
  if (!plan || prompt.includes(PLAN_HEADING)) return prompt;
  // Never cut a surrogate pair in half.
  const body =
    plan.length > maxChars
      ? `${plan.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, '')}\n...(plan.md truncated)`
      : plan;
  return `${prompt}\n\n${PLAN_HEADING}\n\n${body}`;
}

export function selectWorkersForListing(
  workers: WorkerRunMeta[],
  opts?: { workerId?: string; includeArchived?: boolean }
): WorkerRunMeta[] {
  if (opts?.workerId) return workers.filter((w) => w.workerId === opts.workerId);
  if (opts?.includeArchived === true) return [...workers];
  return workers.filter(
    (w) =>
      w.archived !== true ||
      w.status === 'running' ||
      w.status === 'pending' ||
      w.status === 'waiting' ||
      !w.orchestratorNotified
  );
}

/** Every role except the read-only ones may change files. */
export function isWritingRole(role: WorkerRole | undefined): boolean {
  return role !== 'research' && role !== 'review';
}

export function buildDeliveryInstruction(
  capabilities: WorkspaceCapabilities,
  worktree: { worktreePath: string; branchName: string | null }
): string {
  const { worktreePath, branchName } = worktree;
  let line: string;
  if (!capabilities.hasGitWorktree || !branchName) {
    line =
      'No Git isolation here: edit files directly in the working directory; do not commit, push, or open a PR. List every file you created or changed in the Handoff `whatWasImplemented`.';
  } else if (capabilities.hasGitHubRemote) {
    const base = capabilities.defaultBranch ? ` against \`${capabilities.defaultBranch}\`` : '';
    line = `Work in \`${worktreePath}\`: commit on branch \`${branchName}\`, push it to GitHub, and open a Pull Request${base}.`;
  } else {
    line = `Work in \`${worktreePath}\`: commit all your changes to the local branch \`${branchName}\`. There is no GitHub remote, so do not push or open a PR.`;
  }
  return `## Delivery\n\n${line}`;
}

const AUTO_RETRY_LIMITS: Record<DelegationMode, number> = { default: 0, balanced: 1, extreme: 2 };

const AUTO_RETRY_REASONS: readonly WorkerFailureReason[] = [
  'worker_exited_without_handoff',
  'invalid_handoff',
  'process_error',
];

export function getAutoRetryLimit(mode: DelegationMode | undefined): number {
  return AUTO_RETRY_LIMITS[mode ?? 'default'] ?? 0;
}

export function shouldAutoRetryWorker(
  meta: WorkerRunMeta,
  failureReason: WorkerFailureReason | null,
  mode: DelegationMode | undefined
): boolean {
  return (
    failureReason !== null &&
    AUTO_RETRY_REASONS.includes(failureReason) &&
    meta.role !== 'review' &&
    !isNativeWorker(meta) &&
    !meta.directUserTurn &&
    (meta.autoRetryCount ?? 0) < getAutoRetryLimit(mode)
  );
}

// Compare the complete submission in schema order, excluding the server's
// timestamp. The shared handoff file may already contain the CLI's final output.
function handoffDigest(record: HandoffRecord): string {
  const { timestamp, ...payload } = record;
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/**
 * A failure submitted while the process is still alive must not turn terminal yet:
 * watchers would wake the orchestrator before the on-close auto-retry starts.
 */
export function shouldDeferFailureInSubmitHandoff(
  meta: WorkerRunMeta | null,
  successState: 'success' | 'partial' | 'failure',
  isProcessRunning: boolean,
  delegationMode: DelegationMode | undefined
): boolean {
  return (
    meta !== null &&
    successState === 'failure' &&
    isProcessRunning &&
    shouldAutoRetryWorker(meta, 'process_error', delegationMode)
  );
}

interface StoppingChild {
  child: ChildProcess;
  closed: Promise<boolean>;
  sessionId?: string;
}

export interface ResumeWorkerOptions {
  model?: string;
  reasoningEffort?: ReasoningEffort;
  serviceTier?: CodexServiceTier | null;
  directUserTurn?: boolean;
  autoRetry?: RetryAttempt;
  onStatusChange?: SpawnWorkerOptions['onStatusChange'];
}

interface RetryAttempt {
  failureReason: WorkerFailureReason;
  exitCode: number | null;
  attempt: number;
  limit: number;
}

function buildAutoRetryPrompt(input: RetryAttempt & {
  handoffOutputPath: string;
  previousHandoffPath: string | null;
  originalBrief: string | null;
}): string {
  const lines = [
    `Automatic retry ${input.attempt}/${input.limit}: your previous turn ended without a successful handoff (${input.failureReason}, exit code ${input.exitCode ?? 'unknown'}).`,
    'Check the current state of your worktree, fix whatever failed, finish the remaining work of the original task, and rerun its checks.',
  ];
  if (input.previousHandoffPath) {
    lines.push(`Your previous handoff output was moved to ${input.previousHandoffPath}; read it for what went wrong.`);
  }
  lines.push(
    `Then write a valid Handoff JSON object to ${input.handoffOutputPath} (if you cannot write there, return the raw JSON as your final response). Required shape:`,
    HANDOFF_EXAMPLE,
    'Replace all placeholders and set successState to success, partial or failure.',
    'Report the outcome honestly and keep the language of the original task brief.'
  );
  if (input.originalBrief) {
    lines.push('', 'The previous session cannot be resumed, so the original task brief follows.', '', input.originalBrief);
  }
  return lines.join('\n');
}

export function buildValidatorPrompt(input: {
  taskId: string;
  taskTitle: string;
  branchName?: string | null;
  prUrl?: string | null;
  planContent?: string | null;
  workerSummary?: string | null;
  /** false reviews the files listed in the Handoff instead of a diff (default true). */
  hasGitWorktree?: boolean;
  baseRef?: string | null;
  handoffPath?: string | null;
}): string {
  const useDiff = input.hasGitWorktree !== false;
  const base = input.baseRef || 'HEAD';
  const target = useDiff
    ? [
        input.branchName ? `- Branch: ${input.branchName} (diff: \`git diff ${base}...${input.branchName}\`)` : null,
        input.prUrl ? `- Pull request: ${input.prUrl} (diff: \`gh pr diff ${input.prUrl}\`)` : null,
      ].filter(Boolean)
    : [
        '- This workspace has no Git worktree, so there is no diff: do not run `git diff`.',
        input.handoffPath ? `- Implementer Handoff: ${input.handoffPath}` : null,
        '- Open every file the Handoff lists as created or changed. If it lists none, or a listed file is missing, REJECT.',
      ].filter(Boolean);
  const prompt = [
    `Independently review the implementation of ${input.taskId}: ${input.taskTitle}`,
    '',
    '## Review target',
    ...(target.length > 0
      ? target
      : ['- No branch or PR was recorded. Locate the changes yourself; if you cannot find them, REJECT.']),
    '',
    '## Rules',
    '- Read-only review: do not edit files, commit, push, merge, comment on the PR, switch branches, or run `gh auth switch`.',
    useDiff
      ? '- Judge the actual diff, not the implementer summary.'
      : '- Judge the actual file contents, not the implementer summary.',
    useDiff
      ? '- Check: the diff itself; whether it meets the contract in plan.md; regression risk for existing callers; test evidence (the claimed tests exist, cover the change, and pass).'
      : '- Check: each listed file against the acceptance criteria in plan.md; regression risk for existing content and callers; verification evidence (the claimed checks hold).',
    '',
    '## Output',
    '- The first line of your final response and of the Handoff `salientSummary` must be exactly `VERDICT: PASS` or `VERDICT: REJECT`.',
    '- Follow it with at most 3 concise bullet points.',
    "- Handoff `successState`: 'success' for PASS; 'partial' for REJECT ('failure' only if the review itself could not be carried out).",
    '- Write human-readable text in the language of the task title and plan.md; keep the VERDICT line unchanged.',
    '',
    '## Implementer summary',
    input.workerSummary?.trim().slice(0, 4000) || '(none recorded)',
  ].join('\n');
  return mergePromptWithPlan(prompt, input.planContent);
}

const VERDICT_LINE = /^[ \t>#*_`-]*VERDICT[ \t*_`]*[:：][ \t*_`]*(PASS|REJECT)\b[*_`]*(.*)$/im;

export function parseValidatorVerdict(
  text: string | null | undefined,
  successState?: 'success' | 'partial' | 'failure'
): { verdict: 'PASS' | 'REJECT'; summary: string } {
  const source = text?.trim() ?? '';
  const match = VERDICT_LINE.exec(source);
  // Without an explicit marker only a successful handoff counts as a pass.
  const verdict = match
    ? (match[1].toUpperCase() as 'PASS' | 'REJECT')
    : successState === 'success'
      ? 'PASS'
      : 'REJECT';
  const body = match
    ? [match[2].replace(/^[\s:：,，.。;；|—–-]+/, ''), ...source.slice(match.index + match[0].length).split('\n')]
    : source.split('\n');
  const summary = body
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n')
    .slice(0, 800);
  return { verdict, summary };
}

function nowIso(): string {
  return new Date().toISOString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Truncate oversized string fields inside a parsed JSON event so the JSONL line
// stays valid JSON even when a single field (e.g. a giant brief or tool output)
// exceeds the readline buffer. Falls back to a raw slice only for non-JSON lines.
function compactEventLine(line: string): string {
  if (line.length <= 65536) return line;

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line.slice(0, 16000);
  }
  if (!isPlainObject(parsed)) return line.slice(0, 16000);

  const MAX_STRING = 4000;
  const truncateValue = (value: unknown): unknown => {
    if (typeof value === 'string') return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
    if (Array.isArray(value)) return value.map(truncateValue);
    if (isPlainObject(value)) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = truncateValue(v);
      return out;
    }
    return value;
  };

  try {
    return JSON.stringify(truncateValue(parsed));
  } catch {
    return line.slice(0, 16000);
  }
}

function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try fenced code block
    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fence) {
      try {
        return JSON.parse(fence[1].trim());
      } catch {
        // Fall through
      }
    }
    // Try outer braces
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

// The brief's example Handoff uses angle-bracket placeholders
// (`<at least 50 characters describing concrete work done>`, `<1-4 concise
// sentences>`) and `"..."` for command/observation/description. A worker that
// gets rate-limited or crashes can leave that verbatim template in its tool
// output, and it passes the zod gate because the lengths technically qualify.
const PLACEHOLDER_ANGLE_PATTERN = /^<[^<>]+>$/;
const PLACEHOLDER_KEYWORD_PATTERN = /at least|characters|describing|concise|sentences|fill|your |TODO/i;

export function containsTemplatePlaceholder(value: unknown): boolean {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '...' || trimmed === '…') return true;
    return PLACEHOLDER_ANGLE_PATTERN.test(trimmed) && PLACEHOLDER_KEYWORD_PATTERN.test(trimmed);
  }
  if (Array.isArray(value)) return value.some(containsTemplatePlaceholder);
  if (isPlainObject(value)) return Object.values(value).some(containsTemplatePlaceholder);
  return false;
}

// Plan the names before building the retry prompt, but only move files once
// the replacement command is ready. Keep both files under the same suffix.
function planOutputArchive(
  { runDir, handoffOutputPath, lastMessagePath }: { runDir: string; handoffOutputPath: string; lastMessagePath: string },
  attempt?: number
) {
  let suffix = attempt ? `attempt-${attempt}` : `resume-${crypto.randomUUID()}`;
  while (
    fs.existsSync(path.join(runDir, `handoff-${suffix}.json`)) ||
    fs.existsSync(path.join(runDir, `last-message-${suffix}.txt`))
  ) {
    suffix = `${suffix}-${crypto.randomUUID()}`;
  }
  const handoff = path.join(runDir, `handoff-${suffix}.json`);
  const lastMessage = path.join(runDir, `last-message-${suffix}.txt`);
  const moved: [string, string][] = [];
  return {
    previousHandoffPath: fs.existsSync(handoffOutputPath) ? handoff : null,
    move() {
      for (const [from, to] of [[handoffOutputPath, handoff], [lastMessagePath, lastMessage]]) {
        if (!fs.existsSync(from)) continue;
        fs.renameSync(from, to);
        moved.push([from, to]);
      }
    },
    rollback() {
      for (const [from, to] of moved) {
        if (!fs.existsSync(from)) fs.renameSync(to, from);
      }
    },
  };
}

// How soon a stop from another process reaches the CLI, and how long the CLI has to obey it.
const STOP_POLL_MS = 500;
const STOP_GRACE_MS = 2500;

export class WorkerRunner {
  private readonly processes = new Map<string, ChildProcess>();
  private readonly stoppingWorkers = new Map<string, StoppingChild>();
  private readonly pendingResumes = new Map<string, symbol>();
  private releasing: Promise<ReleaseResult[]> | null = null;

  constructor(protected readonly store: WorkstreamStore, private readonly claim?: (runDir: string) => void) {}

  isWorkerProcessRunning(workerId: string): boolean {
    return this.processes.has(workerId);
  }

  publicHandoff<T extends HandoffRecord | null>(workerId: string, record: T): T {
    return SkillRedactor.load(this.intentFile(workerId)).handoff(record);
  }

  submitHandoff(submission: HandoffRecord) {
    // Validate the original submission. A route marker can legitimately be
    // shorter than the minimum length required of the worker's explanation.
    const record = this.publicHandoff(submission.workerId, {
      ...HandoffSubmissionSchema.parse(submission), timestamp: submission.timestamp,
    });
    this.store.requireActiveTask(record.taskId);
    const meta = this.store.requireActiveWorker(record.workerId);
    if (meta.taskId !== record.taskId) {
      throw new Error(`Worker ${record.workerId} is not assigned to task ${record.taskId}.`);
    }
    const digest = handoffDigest(record);
    const file = this.store.saveHandoff(record);
    const deferFailure = shouldDeferFailureInSubmitHandoff(
      meta,
      record.successState,
      this.isWorkerProcessRunning(record.workerId),
      this.store.getProfiles().delegationMode
    );
    if (meta.submittedHandoffDigest !== digest) meta.orchestratorNotified = false;
    meta.submittedHandoffDigest = digest;
    meta.handoffPath = file;
    meta.latestActivity = record.handoff.salientSummary.slice(0, 180);
    if (!deferFailure) {
      meta.status = record.successState === 'failure' ? 'failed' : 'completed';
      meta.failureReason = null;
      meta.finishedAt = nowIso();
    }
    this.store.saveWorkerMeta(meta);
    if (!deferFailure && (record.returnToOrchestrator || record.successState !== 'success')) {
      this.store.requestTaskReview(record.taskId);
    }
    return { file, deferFailure, record };
  }

  private prepareWorktree(workerId: string, capabilities: WorkspaceCapabilities, repoRoot: string): {
    worktreePath: string;
    branchName: string | null;
    baseCommit?: string;
    repoRoot: string;
  } {
    if (!capabilities.hasGitWorktree) return { worktreePath: repoRoot, branchName: null, repoRoot };
    // Never silently fall back to the shared workspace if Git isolation fails.
    const baseCommit = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--verify', 'HEAD'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const worktreePath = path.join(this.store.worktreesDir, workerId);
    const branchName = `ws/${workerId}`;
    execFileSync('git', ['-C', repoRoot, 'worktree', 'add', '-b', branchName, worktreePath, baseCommit], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { worktreePath, branchName, baseCommit, repoRoot };
  }

  private intentFile(workerId: string): string {
    const key = crypto.createHash('sha256').update(JSON.stringify([this.store.workspaceRoot, workerId])).digest('hex');
    return path.join(this.store.pluginDataDir, 'worker-skill-intents', key + '.json');
  }

  private routeApprovedSkills(opts: Omit<Parameters<typeof routeSkills>[0], 'approval'>): SkillRoute[] {
    const approvals = new SkillApprovals(this.store.pluginDataDir, this.store.workspaceRoot);
    return routeSkills({ ...opts, approval: (route, ask) => approvals.check(route, ask, opts) });
  }

  private prepareDispatch(
    workerId: string, capabilities: WorkspaceCapabilities, repoRoot: string, provider: WorkerProvider,
    role: WorkerRole, taskTitle: string, skills: string[] | undefined, restarting = false
  ) {
    const tree = this.prepareWorktree(workerId, capabilities, repoRoot);
    try {
      const skillRoutes = this.routeApprovedSkills({ ...tree, provider, role, taskTitle, skills });
      if (!restarting) {
        try {
          saveSkillIntent(this.intentFile(workerId), skills, skillRoutes);
        } catch (error) {
          if (skills) throw error;
          // Never send automatic hints without a private redaction record.
          return { tree, skillRoutes: [] };
        }
      }
      return { tree, skillRoutes };
    } catch (err) {
      this.discardUnstartedWorktree(workerId, tree);
      throw err;
    }
  }

  private discardUnstartedWorktree(workerId: string, tree: ReturnType<WorkerRunner['prepareWorktree']>) {
    // No task link or process exists yet. Never force-remove a checkout or
    // retire a branch whose tip changed since this synchronous worktree add.
    if (tree.branchName && tree.baseCommit) {
      const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
      }).trim();
      const ref = 'refs/heads/' + tree.branchName;
      const wt = tree.worktreePath;
      const root = tree.repoRoot || this.store.workspaceRoot;
      try {
        if (fs.realpathSync(wt) === path.join(fs.realpathSync(this.store.worktreesDir), workerId) &&
            git(wt, 'symbolic-ref', 'HEAD') === ref && git(wt, 'rev-parse', 'HEAD') === tree.baseCommit &&
            !git(wt, 'status', '--porcelain', '--ignored', '--untracked-files=all')) {
          git(root, 'worktree', 'remove', wt);
          if (!git(root, 'worktree', 'list', '--porcelain').split('\n').includes('branch ' + ref)) {
            git(root, 'update-ref', '--no-deref', '-d', ref, tree.baseCommit);
          }
        }
      } catch { /* Preserve changed or busy resources and the original opaque error. */ }
    }
  }

  private readTaskPlan(taskId: string): string | null {
    try {
      return fs.readFileSync(this.store.taskPlanPath(taskId), 'utf8');
    } catch {
      return null;
    }
  }

  cleanupWorktreesForTask(taskId: string, head: MergedHead = {}) {
    return cleanupMergedHead(this.store, taskId, head, (id) =>
      this.processes.has(id) || this.stoppingWorkers.has(id) || this.pendingResumes.has(id)
    );
  }

  /** Frees the directories of failed, stopped and canceled workers whose task is closed. */
  releaseAbandonedWorktrees(now?: number): Promise<ReleaseResult[]> {
    this.releasing ??= (async () => {
      await finishReleases(this.store);
      const results: ReleaseResult[] = [];
      for (const workerId of listAbandonedWorktrees(this.store)) {
        results.push(await releaseAbandonedWorktree(this.store, workerId, (id) =>
          this.isWorkerProcessRunning(id) || this.stoppingWorkers.has(id) || this.pendingResumes.has(id), now));
      }
      return results;
    })().finally(() => { this.releasing = null; });
    return this.releasing;
  }

  private sharedWriteDirectory(meta: WorkerRunMeta): string | null {
    // A workspace can gain a first commit between dispatch and resume. Use the
    // actual checkout of this worker, not the workspace's current capabilities.
    if (!isWritingRole(meta.role)) return null;
    const repoRoot = resolveWorkerRepoRoot(this.store.workspaceRoot, meta.targetRepo);
    if (!meta.worktreePath) return repoRoot;
    if (isSameRealPath(meta.worktreePath, this.store.workspaceRoot)) return this.store.workspaceRoot;
    if (isSameRealPath(meta.worktreePath, repoRoot)) return repoRoot;
    return null;
  }

  private lockWriteSlot(sharedDir: string) {
    const lockRoot = this.store.workstreamId ? workspaceDataDir(this.store.workspaceRoot) : this.store.workstreamDir;
    if (isSameRealPath(sharedDir, this.store.workspaceRoot)) return lockWorkspaceWriteSlot(lockRoot);
    const canonical = (() => {
      try { return fs.realpathSync(sharedDir); } catch { return path.resolve(sharedDir); }
    })();
    const key = crypto.createHash('sha1').update(canonical).digest('hex').slice(0, 12);
    return lockWorkspaceWriteSlot(lockRoot, key);
  }

  /** Called under the shared-directory lock, immediately before publishing running. */
  private assertWriteSlot(workerId: string, sharedDir: string, allowDrain = true): void | Promise<void> {
    const holder = this.store.listWorkspaceWorkerRecords().find(({ worker: w, runDir }) => {
      const holderDir = this.sharedWriteDirectory(w);
      return w.workerId !== workerId && holderDir !== null && isSameRealPath(holderDir, sharedDir) && (
        w.status === 'running' || w.status === 'pending' ||
        this.processes.has(w.workerId) || this.stoppingWorkers.has(w.workerId) ||
        readHost(runDir) !== null || hasLiveInterruptedCli(w)
      );
    })?.worker;
    if (!holder) return;
    // A handoff or interrupt can precede CLI exit. Give a promptly stopping
    // child a chance to close its streams, then recheck both PID and owner.
    const draining = holder.status !== 'running' && holder.status !== 'pending';
    if (draining && allowDrain) return delay(200).then(() => this.assertWriteSlot(workerId, sharedDir, false));
    throw new Error(
      `No Git worktree isolation in this workspace, so writing workers run one at a time. ${holder.workerId} (${this.store.taskLabel(holder.taskId)}) is still ${draining ? 'stopping' : holder.status}. ` +
        'Wait for it to finish or stop it with interrupt_worker, then retry. Read-only research/review workers can run in parallel.'
    );
  }

  private handoffOutputPath(workerId: string) {
    return path.join(this.store.handoffsDir, `${workerId}.json`);
  }

  private getStartPaths(workerId: string) {
    const runDir = this.store.workerRunDir(workerId);
    fs.mkdirSync(runDir, { recursive: true });
    const handoffSchemaPath = path.join(runDir, 'handoff-schema.json');
    const lastMessagePath = path.join(runDir, 'last-message.txt');
    const handoffOutputPath = this.handoffOutputPath(workerId);
    if (!fs.existsSync(handoffSchemaPath)) {
      fs.writeFileSync(handoffSchemaPath, JSON.stringify(HANDOFF_JSON_SCHEMA, null, 2) + '\n', 'utf8');
    }
    return { runDir, handoffSchemaPath, lastMessagePath, handoffOutputPath };
  }

  async spawnWorker(opts: SpawnWorkerOptions): Promise<WorkerRunMeta> {
    const task = this.store.readTask(opts.taskId);
    if (!task) {
      throw new Error(`Task ${opts.taskId} not found. Create the task with create_task before spawning a worker.`);
    }
    this.store.requireActiveTask(opts.taskId);

    const role: WorkerRole = opts.role || 'default';
    const target = resolveTargetRepo(this.store.workspaceRoot, opts.targetRepo, {
      readOnly: !isWritingRole(role),
    });
    const capabilities = target.capabilities;
    const storedProfile = this.store.resolveProfileForRole(role);
    const detectedClis = detectAllClis();
    const profile = opts.provider
      ? profileForProvider(detectedClis, opts.provider, [storedProfile, this.store.resolveProfileForRole('default')], opts.model)
      : pickBestAvailableProfile(detectedClis, storedProfile);
    const provider = opts.provider || profile.provider;
    const model = opts.model || profile.model;
    const reasoningEffort = opts.reasoningEffort || profile.reasoningEffort;
    const tier = serviceTierFields(provider, opts.serviceTier ?? profile.serviceTier);
    const adapter = WORKER_ADAPTERS[provider];

    const brief =
      opts.includePlan === false
        ? opts.prompt
        : mergePromptWithPlan(opts.prompt, this.readTaskPlan(opts.taskId));

    const workerId = opts.workerId ?? createWorkerId();
    const native = provider === NATIVE_PROVIDER;
    const available = native || adapter.detect().available;
    const skills = WorkerSkillsSchema.parse(opts.skills);
    // A missing CLI has no checkout to authorize an explicit request against.
    if (!available && skills?.length) throw new Error(SKILLS_UNAVAILABLE);
    const { tree, skillRoutes } = available
      ? this.prepareDispatch(workerId, capabilities, target.repoRoot, provider, role, task.title, skills)
      : { tree: { worktreePath: '', branchName: null, baseCommit: undefined, repoRoot: target.repoRoot }, skillRoutes: [] };
    if (!available) saveSkillIntent(this.intentFile(workerId), skills, []);
    const { worktreePath, branchName, baseCommit } = tree;
    const targetRepo = target.repo?.id ?? null;
    const prompt = isWritingRole(role)
      ? `${brief}\n\n${buildDeliveryInstruction(capabilities, { worktreePath, branchName })}`
      : brief;
    const meta: WorkerRunMeta = {
      workerId,
      taskId: opts.taskId,
      taskSource: task.taskSource,
      title: opts.title,
      role,
      provider,
      // Noted only where the provider alone would say otherwise, see isNativeWorker.
      ...(native !== isNativeWorker({ provider }) && { native }),
      model,
      reasoningEffort,
      ...tier,
      sessionId: null,
      status: 'pending',
      failureReason: null,
      pid: null,
      worktreePath: worktreePath || null,
      branchName,
      baseCommit: baseCommit ?? null,
      targetRepo,
      latestActivity: 'Initializing worker...',
      exitCode: null,
      handoffPath: null,
      orchestratorNotified: false,
      nativeSubagentBrief: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      finishedAt: null,
    };

    const publicPrompt = skillRoutes.length ? new SkillRedactor(skillRoutes).text(prompt) : prompt;
    let nativeReply: WorkerRunMeta | undefined;
    if (native) {
      const dispatch = opts.nativeDispatch ?? {
        label: this.store.taskLabel(opts.taskId), validator: false, requestIdBytes: 1,
      };
      const params = {
        workerId, taskId: dispatch.label, prompt, sharedDir: this.store.sharedDir,
        handoffOutputPath: this.handoffOutputPath(workerId),
      };
      // Size the full brief including private skill routes before linking the task.
      nativeReply = {
        ...meta, status: 'running', latestActivity: 'Prepared the brief for a native subagent.',
        nativeSubagentBrief: buildWorkerBrief({ ...params, skillRoutes }),
      };
      try {
        assertNativeDispatchFits(nativeReply, dispatch);
      } catch (error) {
        this.discardUnstartedWorktree(workerId, tree);
        if (skills?.length !== 0) fs.rmSync(this.intentFile(workerId), { force: true });
        throw error;
      }
      meta.status = nativeReply.status;
      meta.latestActivity = nativeReply.latestActivity;
      meta.nativeSubagentBrief = skillRoutes.length
        ? buildWorkerBrief({ ...params, prompt: publicPrompt }) : nativeReply.nativeSubagentBrief;
    }

    const writeDir = available ? this.sharedWriteDirectory(meta) : null;
    const slot = writeDir ? this.lockWriteSlot(writeDir) : undefined;
    const unlock = slot instanceof Promise ? await slot : slot;
    let paths: ReturnType<WorkerRunner['getStartPaths']> | undefined;
    let spec: WorkerCommandSpec | null = null;
    try {
      const drain = unlock ? this.assertWriteSlot(workerId, writeDir!, true) : undefined;
      if (drain) await drain;
      const prepared = withStreamMutationLock(this.store.workstreamDir, () => {
        const startPaths = this.getStartPaths(workerId);
        const startSpec = available && !native ? adapter.buildStartCommand({
          skillRoutes,
          workerId,
          taskId: this.store.taskLabel(opts.taskId),
          prompt,
          model,
          reasoningEffort,
          ...tier,
          worktreePath,
          sharedDir: this.store.sharedDir,
          handoffSchemaPath: startPaths.handoffSchemaPath,
          lastMessagePath: startPaths.lastMessagePath,
          handoffOutputPath: startPaths.handoffOutputPath,
        }) : null;
        if (!available) {
          invalidateCliCache();
          meta.status = 'failed';
          meta.failureReason = 'cli_not_found';
          meta.latestActivity = `CLI "${adapter.binary}" not found on this machine. Switch CLI in Settings or install it.`;
          meta.finishedAt = nowIso();
        } else if (startSpec) {
          meta.status = 'running';
          meta.latestActivity = `Starting ${adapter.label} (${model} · ${reasoningEffort})...`;
        }
        if (startSpec) (this.claim ?? claimServer)(startPaths.runDir);
        this.store.updateTask(opts.taskId, {
          startIfTodo: true,
          addLinks: [{ session_id: workerId }],
        });
        this.store.saveWorkerMeta(meta);
        return { paths: startPaths, spec: startSpec };
      });
      paths = prepared.paths;
      spec = prepared.spec;
    } finally {
      unlock?.();
    }

    if (nativeReply) {
      this.store.appendWorkerEvent(workerId, { type: 'orchestrator_brief', host: HOST, text: publicPrompt });
      this.store.appendWorkerEvent(workerId, { type: 'native_brief_ready', provider, model });
      await opts.onStatusChange?.(meta);
      return nativeReply;
    }
    if (!spec) {
      this.store.appendWorkerEvent(workerId, { type: 'error', message: meta.latestActivity });
      await opts.onStatusChange?.(meta);
      return meta;
    }

    try {
      await opts.onStatusChange?.(meta);
      const current = this.store.readWorkerMeta(workerId);
      if (current?.status === 'interrupted') {
        this.clearIdleServer(workerId);
        return current;
      }
      this.store.appendWorkerEvent(workerId, { type: 'orchestrator_brief', host: HOST, text: publicPrompt });
      this.launchChildProcess(meta, spec, adapter.provider, paths!.lastMessagePath, paths!.handoffOutputPath, opts.onStatusChange);
    } catch (error) {
      const current = this.store.readWorkerMeta(workerId);
      if (current?.status === 'running' && !current.pid && !this.processes.has(workerId)) {
        this.store.saveWorkerMeta({
          ...current, status: 'failed', failureReason: 'process_error', finishedAt: nowIso(),
          latestActivity: `Launch failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 180),
        });
      }
      this.clearIdleServer(workerId);
      throw error;
    }
    return meta;
  }

  async resumeWorker(
    workerId: string,
    message: string,
    opts?: ResumeWorkerOptions | SpawnWorkerOptions['onStatusChange']
  ): Promise<WorkerRunMeta> {
    // Only the current resume may archive or launch. An interrupt invalidates
    // its token even when the worker was already interrupted on disk.
    if (this.pendingResumes.has(workerId)) throw new Error(`Worker ${workerId} is already being resumed.`);
    const token = Symbol(workerId);
    this.pendingResumes.set(workerId, token);
    const isCurrent = () => this.pendingResumes.get(workerId) === token;
    const worktree: { unlock?: () => void } = {};
    try {
      const options = typeof opts === 'function' ? { onStatusChange: opts } : opts ?? {};
      return await this.performResume(workerId, message, options, isCurrent, worktree);
    } finally {
      worktree.unlock?.();
      if (isCurrent()) this.pendingResumes.delete(workerId);
      this.clearIdleServer(workerId);
    }
  }

  private async performResume(
    workerId: string,
    message: string,
    options: ResumeWorkerOptions,
    isCurrent: () => boolean,
    worktree: { unlock?: () => void }
  ): Promise<WorkerRunMeta> {
    const { onStatusChange, directUserTurn = false, autoRetry } = options;
    const stopping = this.stoppingWorkers.get(workerId);
    let meta = this.store.requireActiveWorker(workerId);
    const task = this.store.readTask(meta.taskId);
    if (task && task.taskSource !== meta.taskSource) {
      throw new Error(`Worker ${workerId} and its task ${task.id} belong to different task sources.`);
    }
    // An auto-retried worker stays 'running' on disk although its turn has ended.
    const wasRunning = !autoRetry && (this.processes.has(workerId) || meta.status === 'running');
    const native = isNativeWorker(meta);
    if (native && meta.provider !== NATIVE_PROVIDER) {
      throw new Error(`Worker ${workerId} is a subagent of the other host and cannot be continued here. Dispatch a new worker for its task.`);
    }
    const adapter = CLI_ADAPTERS[meta.provider];
    if (!native && !adapter.detect().available) {
      invalidateCliCache();
      meta.failureReason = 'cli_not_found';
      meta.latestActivity = `CLI "${adapter.binary}" is not installed on this machine. Install it or switch CLI in Settings.`;
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(workerId, { type: 'error', message: meta.latestActivity });
      throw new Error(meta.latestActivity);
    }

    const previous = stopping?.child ?? this.processes.get(workerId);
    // The stop came from another process, between two attempts of this one.
    if (autoRetry && meta.status === 'interrupted') return meta;
    let released = false;
    const needsClaim = !previous && !native && !autoRetry;
    if (needsClaim) {
      const runDir = this.store.workerRunDir(workerId);
      // A finished worker's PID may belong to anyone by now. Only its host can vouch for it.
      const owner = findOwner(runDir, meta.status === 'running' ? meta.pid : null);
      if (owner) {
        await releaseWorker(runDir, owner);
        released = true;
        if (!isCurrent()) return this.store.requireActiveWorker(workerId);
        meta = this.store.requireActiveWorker(workerId);
      }
      // The host can disappear before its CLI. The write slot excludes this
      // worker, but even a read-only resume would share its output files.
      if (hasLiveInterruptedCli(meta)) {
        throw new Error(`Worker ${workerId} is still stopping. Wait for its previous CLI to exit before resuming.`);
      }
    }
    if (previous) {
      await this.waitForPreviousChild(workerId, isCurrent);
      // The close handler has committed the session header. Honor a newer
      // interrupt or a different process owner before touching the outputs.
      const current = this.store.requireActiveWorker(workerId);
      if (current.pid !== previous.pid || this.processes.has(workerId)) {
        throw new Error(`Worker ${workerId} changed while waiting for its previous process to close.`);
      }
      if (current.status !== meta.status) {
        throw new Error(`Worker ${workerId} became ${current.status} while waiting to resume.`);
      }
      if (!isCurrent()) return current;
      meta = current;
    }

    // Another server may be releasing this directory. Hold it until the record
    // says 'running'. A retry never lost that status, so it needs no lock.
    if (!autoRetry) {
      const deadline = Date.now() + LOCK_TIMEOUT_MS;
      let unlock = lockWorktree(this.store.workerRunDir(workerId));
      while (!unlock) {
        if (Date.now() > deadline) throw new Error(`The worktree of ${workerId} is in use by another resume or cleanup. Try again.`);
        await delay(100);
        unlock = lockWorktree(this.store.workerRunDir(workerId));
      }
      worktree.unlock = unlock;
      const current = this.store.requireActiveWorker(workerId);
      if (!isCurrent()) return current;
      if (current.updatedAt !== meta.updatedAt) throw new Error(`Worker ${workerId} changed while waiting to resume.`);
      restoreWorktree(this.store, meta);
    }

    // A drained child can supply a late session ID. Only a new CLI start
    // needs the private intent or access to the original skill files.
    let skillRoutes: SkillRoute[] = [];
    let restartSkills: string[] | undefined;
    if (!native && !meta.sessionId) {
      try {
        const intent = readSkillIntent(this.intentFile(workerId));
        restartSkills = intent.skills;
        const taskTitle = task?.title ?? '';
        if (!meta.worktreePath && meta.failureReason === 'cli_not_found') {
          const target = resolveTargetRepo(this.store.workspaceRoot, meta.targetRepo ?? undefined, {
            readOnly: !isWritingRole(meta.role),
          });
          const dispatch = this.prepareDispatch(
            workerId, target.capabilities, target.repoRoot, meta.provider, meta.role, taskTitle, intent.skills, true
          );
          meta.worktreePath = dispatch.tree.worktreePath || null;
          meta.branchName = dispatch.tree.branchName;
          meta.baseCommit = dispatch.tree.baseCommit ?? null;
          meta.targetRepo = target.repo?.id ?? null;
          skillRoutes = dispatch.skillRoutes;
        } else {
          skillRoutes = this.routeApprovedSkills({
            worktreePath: meta.worktreePath || this.store.workspaceRoot,
            provider: meta.provider, role: meta.role, taskTitle, ...intent,
          });
        }
      } catch (error) {
        // A steer may have stopped the old process before discovering there
        // was no session. Do not leave a dead worker holding the write slot.
        if ((previous || released) && meta.status === 'running') {
          meta.status = 'failed';
          meta.failureReason = 'process_error';
          meta.pid = null;
          meta.latestActivity = SKILLS_UNAVAILABLE;
          meta.finishedAt = nowIso();
          this.store.saveWorkerMeta(meta);
        }
        throw error;
      }
    }

    if (options.model) meta.model = options.model;
    if (options.reasoningEffort) meta.reasoningEffort = options.reasoningEffort;
    if (!supportsServiceTier(meta.provider) || options.serviceTier === null) delete meta.serviceTier;
    else if (options.serviceTier !== undefined) meta.serviceTier = options.serviceTier;
    meta.directUserTurn = directUserTurn;

    const eventType: 'orchestrator_steer' | 'user_steer' | 'orchestrator_rework' | 'user_followup' =
      wasRunning
        ? directUserTurn
          ? 'user_steer'
          : 'orchestrator_steer'
        : directUserTurn
          ? 'user_followup'
          : 'orchestrator_rework';
    const paths = this.getStartPaths(workerId);
    const ended = meta.status === 'completed' || meta.status === 'failed' || meta.status === 'interrupted';
    const archive = native && !ended ? null : planOutputArchive(paths, autoRetry?.attempt);
    if (autoRetry) {
      message = buildAutoRetryPrompt({
        ...autoRetry,
        handoffOutputPath: paths.handoffOutputPath,
        previousHandoffPath: archive?.previousHandoffPath ?? null,
        originalBrief: meta.sessionId ? null : this.readOriginalBrief(workerId),
      });
    }
    const params = {
      workerId,
      taskId: meta.taskId,
      prompt: message,
      model: meta.model,
      reasoningEffort: meta.reasoningEffort,
      ...serviceTierFields(meta.provider, meta.serviceTier),
      worktreePath: meta.worktreePath || this.store.workspaceRoot,
      sharedDir: this.store.sharedDir,
      handoffSchemaPath: paths.handoffSchemaPath,
      lastMessagePath: paths.lastMessagePath,
      handoffOutputPath: paths.handoffOutputPath,
    };

    let restoreRoutes: (() => void) | undefined;
    const rollback = () => {
      restoreRoutes?.();
      archive?.rollback();
      if (archive) meta.handoffPath = fs.existsSync(paths.handoffOutputPath) ? paths.handoffOutputPath : null;
    };
    const writeDir = this.sharedWriteDirectory(meta);
    const slot = writeDir ? this.lockWriteSlot(writeDir) : undefined;
    let unlock = slot instanceof Promise ? await slot : slot;
    let started = false;
    try {
      if (!isCurrent()) return this.store.requireActiveWorker(workerId);
      const drain = unlock ? this.assertWriteSlot(workerId, writeDir!, true) : undefined;
      if (drain) await drain;
      if (slot instanceof Promise || drain) {
        const current = this.store.requireActiveWorker(workerId);
        if (!isCurrent()) return current;
        if (current.status !== meta.status || current.updatedAt !== meta.updatedAt) {
          throw new Error(`Worker ${workerId} changed while waiting for the write slot.`);
        }
      }
      if (needsClaim) (this.claim ?? claimServer)(paths.runDir);
      started = true;
      const spec = native
        ? null
        : meta.sessionId
          ? adapter.buildResumeCommand(params, meta.sessionId, message)
          : adapter.buildStartCommand({ ...params, skillRoutes });

      if (!isCurrent()) return this.store.requireActiveWorker(workerId);
      if (archive) {
        archive.move();
        meta.handoffPath = null;
        delete meta.submittedHandoffDigest;
        meta.orchestratorNotified = false;
        meta.finishedAt = null;
        meta.failureReason = null;
        meta.pid = null;
      }
      if (autoRetry) {
        const { attempt, limit, failureReason } = autoRetry;
        meta.autoRetryCount = attempt;
        meta.exitCode = autoRetry.exitCode;
        meta.latestActivity = `Auto-retrying (${attempt}/${limit})...`;
        this.store.appendWorkerEvent(workerId, { type: 'auto_retry', attempt, limit, reason: failureReason });
      } else if (wasRunning) {
        meta.latestActivity = 'Steering agent with updated direction...';
      } else if (native) {
        meta.latestActivity = 'Continue the native subagent with the message of this result.';
      } else {
        meta.latestActivity = meta.sessionId
          ? `Resuming session ${meta.sessionId}...`
          : 'Restarting worker with follow-up instructions...';
      }
      this.store.appendWorkerEvent(workerId, { type: eventType, text: message, ...(!directUserTurn && { host: HOST }) });
      // 运行中的指引和自动重试仍属于同一轮，结束后恢复才开启新区间。
      if (!autoRetry && meta.status !== 'running') meta.turnStartedAt = nowIso();
      meta.status = 'running';
      meta.archived = false;
      this.store.saveWorkerMeta(meta);
      unlock?.();
      unlock = undefined;
      worktree.unlock?.();
      if (onStatusChange) {
        await onStatusChange(meta);
        // A stop during the notification must not be undone by a late launch.
        const current = this.store.requireActiveWorker(workerId);
        if (current.status !== 'running' || current.pid !== meta.pid) return current;
        meta = current;
      }
      if (!isCurrent()) return this.store.requireActiveWorker(workerId);
      if (spec) {
        if (!meta.sessionId) {
          const file = this.intentFile(workerId);
          const previousRoutes = SkillRedactor.load(file);
          saveSkillIntent(file, restartSkills, skillRoutes);
          restoreRoutes = () => previousRoutes.restore(file, restartSkills);
        }
        this.launchChildProcess(
          meta, spec, adapter.provider, paths.lastMessagePath, paths.handoffOutputPath, onStatusChange, rollback
        );
      }
      return meta;
    } catch (err) {
      if (!isCurrent()) return this.store.requireActiveWorker(workerId);
      if (!started) throw err;
      rollback();
      if (archive && !autoRetry) {
        meta.status = 'failed';
        meta.failureReason = 'process_error';
        meta.finishedAt = nowIso();
        meta.latestActivity = `Resume failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 180);
        this.store.saveWorkerMeta(meta);
      }
      throw err;
    } finally {
      unlock?.();
    }
  }

  private markInterrupted(meta: WorkerRunMeta): void {
    meta.status = 'interrupted';
    meta.failureReason = 'interrupted';
    meta.latestActivity = 'Interrupted by orchestrator/user.';
    meta.finishedAt = nowIso();
    this.store.saveWorkerMeta(meta);
    this.store.appendWorkerEvent(meta.workerId, { type: 'interrupted' });
  }

  private persistDrainedSession(workerId: string, child: ChildProcess, sessionId?: string): void {
    if (!sessionId || !child.pid || this.processes.has(workerId)) return;
    const current = this.store.readWorkerMeta(workerId);
    if (current?.workerId !== workerId || current.pid !== child.pid || current.sessionId === sessionId) return;
    this.store.saveWorkerMeta({ ...current, sessionId }, { preserveUpdatedAt: true });
  }

  // Detach terminal handlers immediately, but keep ownership of the fixed
  // output paths until 'close'. Both SIGTERM and 'exit' can precede late writes.
  private detachChild(workerId: string, child: ChildProcess): StoppingChild {
    const closed = new Promise<boolean>((resolve) => {
      child.once('close', () => {
        // A resume may not be waiting yet. Persist only the drained session
        // header while this exact child still owns the on-disk record.
        if (this.stoppingWorkers.get(workerId) === stopping) {
          this.persistDrainedSession(workerId, child, stopping.sessionId);
          this.stoppingWorkers.delete(workerId);
        }
        resolve(true);
      });
    });
    const stopping: StoppingChild = { child, closed };
    this.stoppingWorkers.set(workerId, stopping);
    this.processes.delete(workerId);
    return stopping;
  }

  private async waitForPreviousChild(
    workerId: string,
    isCurrent: () => boolean,
    timeoutMs = 2500
  ): Promise<void> {
    const pending = this.stoppingWorkers.get(workerId);
    const child = pending?.child ?? this.processes.get(workerId);
    if (!child) return;
    const stopping = pending ?? this.detachChild(workerId, child);
    const waitForClose = (ms: number) => Promise.race([stopping.closed, delay(ms, false, { ref: false })]);
    const running = () => child.exitCode === null && child.signalCode === null;
    const signal = (name: NodeJS.Signals) => {
      if (!running()) return;
      try {
        child.kill(name);
      } catch {
        // The child may already have exited. Check again after the timeout.
      }
    };
    // Explicit interrupt already sent SIGTERM. Do not signal twice or
    // discard the pending close on timeout: later resumes must also wait.
    if (!pending) signal('SIGTERM');
    if ((await waitForClose(timeoutMs)) || !isCurrent()) return;
    if (pending) {
      throw new Error(`Timed out waiting for worker ${workerId} to close. Cannot safely replace its output files.`);
    }
    signal('SIGKILL');
    if ((await waitForClose(500)) || !isCurrent()) return;

    // A descendant can keep a pipe open after the worker exits. Abort the
    // steer instead of restarting with incomplete session information.
    const stillRunning = running();
    if (stillRunning) {
      this.stoppingWorkers.delete(workerId);
      this.processes.set(workerId, child);
    }
    const reason = stillRunning ? 'is still running' : 'has not closed its output streams';
    const error = new Error(`Worker ${workerId} ${reason}. Cannot safely replace its output files.`);
    const current = this.store.readWorkerMeta(workerId);
    if (current?.status === 'running' && current.pid === child.pid) {
      if (stopping.sessionId) current.sessionId = stopping.sessionId;
      if (!stillRunning) {
        // Keep the PID until the pipes close so a late session header
        // can still be attributed to this failed turn.
        current.status = 'failed';
        current.failureReason = 'process_error';
        current.latestActivity = error.message;
        current.finishedAt = nowIso();
      }
      this.store.saveWorkerMeta(current);
    }
    throw error;
  }

  private launchChildProcess(
    meta: WorkerRunMeta,
    spec: { command: string; args: string[]; cwd: string; env?: Record<string, string>; stdinPrompt?: string },
    provider: WorkerProvider,
    lastMessagePath: string,
    handoffOutputPath: string,
    onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>,
    rollbackStart?: () => void
  ): void {
    const adapter = CLI_ADAPTERS[provider];
    const redactor = SkillRedactor.load(this.intentFile(meta.workerId));
    let candidateHandoffText = '';

    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      // Lets this plugin's own hooks and server stand down inside a worker CLI.
      env: { ...process.env, ...(spec.env || {}), WORKSTREAM_WORKER_ID: meta.workerId },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.processes.set(meta.workerId, child);
    meta.pid = child.pid ?? null;
    this.store.saveWorkerMeta(meta);

    if (spec.stdinPrompt) {
      child.stdin.write(spec.stdinPrompt);
    }
    child.stdin.end();

    // A different MCP instance may have resumed or stopped this worker while output drains.
    const readOwnedTurn = () => {
      const current = this.store.readWorkerMeta(meta.workerId);
      return child.pid && current?.workerId === meta.workerId && current.pid === child.pid &&
        current.status !== 'interrupted' ? current : null;
    };
    // Other processes of the project cannot reach this child. They mark the
    // record as interrupted or ask for its release, and the owner ends it here.
    const runDir = this.store.workerRunDir(meta.workerId);
    const stopWatch = setInterval(() => {
      if (this.processes.get(meta.workerId) !== child) return clearInterval(stopWatch);
      const current = this.store.readWorkerMeta(meta.workerId);
      const interrupted = current?.status === 'interrupted' && current.pid === child.pid;
      if (!interrupted && !isReleaseRequested(runDir, child.pid)) return;
      this.detachChild(meta.workerId, child);
      child.kill('SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, STOP_GRACE_MS).unref();
    }, STOP_POLL_MS).unref();
    child.once('close', () => {
      clearInterval(stopWatch);
      // A close handler can start the next attempt synchronously.
      queueMicrotask(() => this.clearIdleServer(meta.workerId));
    });
    const isSubmitted = (current: WorkerRunMeta) =>
      current.handoffPath === handoffOutputPath && (current.status === 'completed' || current.status === 'failed');

    const handleLine = (stream: 'stdout' | 'stderr', line: string) => {
      if (!line.trim()) return;
      const stopping = this.stoppingWorkers.get(meta.workerId);
      if (stopping?.child === child) {
        const { sessionId } = adapter.parseEventLine(line);
        if (sessionId) stopping.sessionId = sessionId;
        return;
      }
      if (this.processes.get(meta.workerId) !== child) return;
      const parsed = adapter.parseEventLine(line);
      const publicLine = redactor.event(line);
      // Preserve the original session and handoff for protocol processing.
      // Derive public activity from the same sanitized event as the transcript.
      const publicActivity = publicLine === null ? undefined
        : (publicLine === line ? parsed : adapter.parseEventLine(publicLine)).activity;
      const activity = publicActivity && redactor.text(publicActivity);
      if (publicLine !== null) this.store.appendWorkerEvent(meta.workerId, { stream, raw: compactEventLine(publicLine) });

      let changed = false;
      if (parsed.sessionId && parsed.sessionId !== meta.sessionId) {
        meta.sessionId = parsed.sessionId;
        changed = true;
      }
      if (activity) {
        meta.latestActivity = activity;
        changed = true;
      }
      if (parsed.candidateHandoffJson) {
        candidateHandoffText = parsed.candidateHandoffJson;
      }
      if (changed) {
        const current = readOwnedTurn();
        if (!current) return;
        if (!isSubmitted(current)) {
          this.store.saveWorkerMeta(meta);
        } else if (parsed.sessionId && parsed.sessionId !== current.sessionId) {
          // A resume can detach this child before close. Keep the session
          // immediately without replaying running state over the handoff.
          this.store.saveWorkerMeta({ ...current, sessionId: parsed.sessionId }, { preserveUpdatedAt: true });
        }
      }
    };

    const rlOut = readline.createInterface({ input: child.stdout });
    rlOut.on('line', (line) => handleLine('stdout', line));

    const rlErr = readline.createInterface({ input: child.stderr });
    rlErr.on('line', (line) => handleLine('stderr', line));

    child.on('error', (err) => {
      if (this.processes.get(meta.workerId) !== child) return;
      this.processes.delete(meta.workerId);
      if (!child.pid) rollbackStart?.();
      meta.status = 'failed';
      meta.failureReason = 'process_error';
      meta.latestActivity = `Process error: ${err.message}`;
      meta.finishedAt = nowIso();
      this.store.saveWorkerMeta(meta);
      this.store.appendWorkerEvent(meta.workerId, { type: 'error', message: err.message });
      void onStatusChange?.(meta);
    });

    child.on('close', (code) => {
      if (this.processes.get(meta.workerId) !== child) return;
      this.processes.delete(meta.workerId);
      const current = readOwnedTurn();
      if (!current) return;
      meta.exitCode = code;
      meta.finishedAt = nowIso();

      if (meta.status === 'interrupted') {
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
        return;
      }

      const handoff = this.tryCollectHandoff(current, handoffOutputPath, lastMessagePath, candidateHandoffText);
      // A different MCP instance can mark a failure terminal without seeing
      // this process. The owning runner still decides whether to retry.
      const retryReason: WorkerFailureReason | null = handoff
        ? handoff.successState === 'failure'
          ? 'process_error'
          : null
        : code === 0
          ? 'worker_exited_without_handoff'
          : 'process_error';
      const mode = this.store.getProfiles().delegationMode;
      if (retryReason && shouldAutoRetryWorker(meta, retryReason, mode)) {
        this.autoRetryWorker(meta, retryReason, getAutoRetryLimit(mode), onStatusChange);
        return;
      }

      if (isSubmitted(current) && handoff && current.submittedHandoffDigest === handoffDigest(handoff)) {
        // The CLI may have replaced the canonical record with bare output
        // after submission. Persist the validated IDs without dating a new turn.
        handoff.timestamp = this.store.readHandoff(meta.workerId)?.timestamp ?? current.finishedAt ?? handoff.timestamp;
        this.store.saveHandoff(handoff);
        current.exitCode = code;
        current.failureReason = retryReason;
        this.store.saveWorkerMeta(current, { preserveUpdatedAt: true });
        void onStatusChange?.(current, handoff);
        return;
      }

      if (handoff) {
        // A changed result needs a fresh acknowledgement even if success and
        // partial both map to completed.
        meta.orchestratorNotified = false;
        const savedPath = this.store.saveHandoff(handoff);
        meta.handoffPath = savedPath;
        meta.status = handoff.successState === 'failure' ? 'failed' : 'completed';
        meta.failureReason = retryReason;
        meta.latestActivity = handoff.handoff.salientSummary.slice(0, 180);
        this.store.saveWorkerMeta(meta);

        // Move task to in_review when returning control to orchestrator/human
        const task = this.store.readTask(meta.taskId);
        if (task && (handoff.returnToOrchestrator || handoff.successState !== 'success')) {
          this.store.requestTaskReview(meta.taskId);
        }
        void onStatusChange?.(meta, handoff);
      } else if (code === 0 && meta.directUserTurn) {
        meta.status = 'completed';
        meta.failureReason = null;
        meta.orchestratorNotified = true;
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
      } else {
        meta.status = 'failed';
        meta.failureReason = code === 0 ? 'worker_exited_without_handoff' : 'process_error';
        meta.latestActivity =
          code === 0
            ? 'Worker exited without a valid structured Handoff. Resume the worker to collect it.'
            : `Worker exited with code ${code}. Inspect logs or resume.`;
        this.store.saveWorkerMeta(meta);
        void onStatusChange?.(meta);
      }
    });
  }

  private clearIdleServer(workerId: string) {
    if (!this.claim && !this.processes.has(workerId) && !this.stoppingWorkers.has(workerId) && !this.pendingResumes.has(workerId)) {
      clearServer(this.store.workerRunDir(workerId));
    }
  }

  private autoRetryWorker(
    meta: WorkerRunMeta,
    failureReason: WorkerFailureReason,
    limit: number,
    onStatusChange?: (meta: WorkerRunMeta, handoff?: HandoffRecord) => void | Promise<void>
  ): void {
    const attempt = (meta.autoRetryCount ?? 0) + 1;
    const autoRetry = { attempt, limit, failureReason, exitCode: meta.exitCode ?? null };
    void this.resumeWorker(meta.workerId, '', { autoRetry, onStatusChange }).catch(
      (err: unknown) => {
        const current = this.store.readWorkerMeta(meta.workerId) ?? meta;
        const message = err instanceof Error ? err.message : String(err);
        current.autoRetryCount = attempt;
        current.exitCode = autoRetry.exitCode;
        const handoffPath = path.join(this.store.handoffsDir, `${meta.workerId}.json`);
        if (fs.existsSync(handoffPath)) current.handoffPath = handoffPath;
        current.status = 'failed';
        current.failureReason = current.failureReason ?? failureReason;
        current.latestActivity = `Auto-retry failed: ${message}`.slice(0, 180);
        current.finishedAt = nowIso();
        this.store.saveWorkerMeta(current);
        this.store.appendWorkerEvent(meta.workerId, { type: 'error', message: current.latestActivity });
        void onStatusChange?.(current);
      }
    );
  }

  private readOriginalBrief(workerId: string): string | null {
    try {
      const file = this.store.workerEventsPath(workerId);
      for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        if (!line.includes('"orchestrator_brief"')) continue;
        const event = JSON.parse(line) as { type?: string; text?: unknown };
        if (event.type === 'orchestrator_brief' && typeof event.text === 'string') return event.text;
      }
    } catch {
      // The retry prompt still carries the handoff instructions.
    }
    return null;
  }

  private tryCollectHandoff(
    meta: WorkerRunMeta,
    handoffOutputPath: string,
    lastMessagePath: string,
    candidateText: string
  ): HandoffRecord | null {
    const sources: string[] = [];
    if (fs.existsSync(handoffOutputPath)) {
      const raw = fs.readFileSync(handoffOutputPath, 'utf8');
      // Only the exact public copy of a previously validated submission
      // can skip the input length check when the child closes.
      if (meta.handoffPath === handoffOutputPath && meta.submittedHandoffDigest) {
        const saved = extractJsonObject(raw) as HandoffRecord | null;
        if (saved && handoffDigest(saved) === meta.submittedHandoffDigest) return saved;
      }
      sources.push(raw);
    }
    if (fs.existsSync(lastMessagePath)) {
      sources.push(fs.readFileSync(lastMessagePath, 'utf8'));
    }
    if (candidateText) sources.push(candidateText);

    for (const raw of sources) {
      const parsed = extractJsonObject(raw);
      if (!parsed || typeof parsed !== 'object') continue;
      // A worker that crashed or got rate-limited can leave the brief's example
      // template echoed in tool output; its placeholder values are not real results.
      if (containsTemplatePlaceholder(parsed)) continue;
      const obj = { ...(parsed as Record<string, unknown>) };
      if (obj.handoff && typeof obj.handoff === 'object') {
        const h = { ...(obj.handoff as Record<string, unknown>) };
        if (Array.isArray(h.verification)) {
          h.verification = { commandsRun: h.verification };
        }
        obj.handoff = h;
      }
      const candidate = {
        workerId: meta.workerId,
        taskId: meta.taskId,
        ...obj,
      };
      const checked = HandoffSubmissionSchema.safeParse(candidate);
      if (checked.success) {
        return this.publicHandoff(meta.workerId, { ...checked.data, timestamp: nowIso() });
      }
    }
    return null;
  }

  interruptWorker(workerId: string): WorkerRunMeta {
    this.pendingResumes.delete(workerId);
    const meta = this.store.readWorkerMeta(workerId);
    if (!meta) throw new Error(`Worker ${workerId} not found`);
    const child = this.processes.get(workerId);
    if (child) {
      this.markInterrupted(meta);
      this.detachChild(workerId, child);
      child.kill('SIGTERM');
    } else if (meta.status === 'running' || meta.status === 'pending') {
      this.markInterrupted(meta);
    }
    return meta;
  }
}
