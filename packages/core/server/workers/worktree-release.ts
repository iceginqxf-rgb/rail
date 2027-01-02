import fs from 'node:fs';
import path from 'node:path';
import type { WorkstreamStore } from '../storage.js';
import { isNativeWorker } from '../types.js';
import type { WorkerRunMeta } from '../types.js';
import { resolveWorkerRepoRoot } from '../workstreams.js';
import { git, hasSubmoduleRepos, pidMayBeAlive, registry, worktreeObstacle, type ResourceResult } from './worktree-cleanup.js';

/** What an install or a build can write again. Any other ignored file, such as .env, keeps the directory. */
const DISPOSABLE = ['node_modules', 'dist'] as const;
/** Leaves time to undo a cancellation, and the CLI time to write its last output. */
const RELEASE_GRACE_MS = 10 * 60 * 1000;
/** Released directories wait here for deletion, out of reach of a resume. */
const TRASH_PREFIX = '.released-';
const LOCK_FILE = 'worktree.lock';
/** How long a resume waits for a release to finish. */
export const LOCK_TIMEOUT_MS = 30 * 1000;

/**
 * Serializes releasing and resuming one worker across all servers of the project.
 * Returns null while another holder is alive. Unlocking twice is harmless.
 */
export function lockWorktree(runDir: string): (() => void) | null {
  const file = path.join(runDir, LOCK_FILE);
  const take = () => {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      return false;
    }
  };
  if (!take()) {
    let holder: number;
    try {
      holder = Number(fs.readFileSync(file, 'utf8'));
    } catch {
      return null;
    }
    // An empty file belongs to a holder that is about to write its PID.
    if (pidMayBeAlive(holder)) return null;
    fs.rmSync(file, { force: true });
    if (!take()) return null;
  }
  let held = true;
  return () => {
    if (held) fs.rmSync(file, { force: true });
    held = false;
  };
}

export interface ReleaseResult extends ResourceResult {
  workerId: string;
  taskId: string;
  branchName?: string | null;
  headSha?: string;
}

/** The worker has stopped without a result anyone will use: it failed or was stopped, or its task was dropped. */
function isAbandoned(store: WorkstreamStore, meta: WorkerRunMeta): boolean {
  const task = store.readTask(meta.taskId);
  // A record that exists but cannot be read proves nothing.
  if (!task && fs.existsSync(store.taskDir(meta.taskId))) return false;
  // The ID of a deleted task can be given out again.
  if (task && (task.taskSource !== meta.taskSource || task.createdAt > meta.createdAt)) return false;
  const dropped = !task || task.status === 'canceled';
  if (!dropped && task.status !== 'done') return false;
  return meta.status === 'failed' || meta.status === 'interrupted' || (dropped && meta.status === 'completed');
}

/** Workers of closed tasks whose directory is still there. Until its task closes, a worker may be resumed. */
export function listAbandonedWorktrees(store: WorkstreamStore): string[] {
  return store.listWorkers()
    .filter((meta) => meta.branchName && /^wrk_[\w-]+$/.test(meta.workerId) &&
      fs.existsSync(path.join(store.worktreesDir, meta.workerId)) && isAbandoned(store, meta))
    .map((meta) => meta.workerId);
}

const trashPath = (store: WorkstreamStore, workerId: string) => path.join(store.worktreesDir, TRASH_PREFIX + workerId);

/**
 * Drops the registration of a directory that is gone. Its branch stays. Git checks nothing but a lock
 * here, so refuse when the registration is the last trace of a detached HEAD or of submodule commits.
 */
function unregisterMissing(store: WorkstreamStore, workerId: string): void {
  const root = resolveWorkerRepoRoot(store.workspaceRoot, store.readWorkerMeta(workerId)?.targetRepo);
  const wt = path.join(store.worktreesDir, workerId);
  const real = path.join(fs.realpathSync(store.worktreesDir), workerId);
  const record = registry(root).find((r) => r[0] === `worktree ${real}`);
  if (fs.existsSync(wt) || !record) return;
  const common = git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const gitDir = fs.readdirSync(path.join(common, 'worktrees'))
    .map((name) => path.join(common, 'worktrees', name))
    .find((dir) => fs.readFileSync(path.join(dir, 'gitdir'), 'utf8').trim() === path.join(real, '.git'));
  if (!record.includes(`branch refs/heads/ws/${workerId}`) || !gitDir || hasSubmoduleRepos(gitDir)) {
    throw new Error('Registration may hold unique commits');
  }
  git(root, 'worktree', 'remove', wt);
}

/** The caller holds the worker's lock. */
async function emptyTrash(store: WorkstreamStore, workerId: string): Promise<void> {
  unregisterMissing(store, workerId);
  await fs.promises.rm(trashPath(store, workerId), { recursive: true, force: true });
}

/** Completes releases that a server did not live to finish. */
export async function finishReleases(store: WorkstreamStore): Promise<void> {
  if (!fs.existsSync(store.worktreesDir)) return;
  for (const entry of fs.readdirSync(store.worktreesDir)) {
    const workerId = entry.startsWith(TRASH_PREFIX) ? entry.slice(TRASH_PREFIX.length) : '';
    if (!/^wrk_[\w-]+$/.test(workerId)) continue;
    let unlock: (() => void) | null = null;
    try {
      unlock = lockWorktree(store.workerRunDir(workerId));
      if (unlock) await emptyTrash(store, workerId);
    } catch {
      // The next pass tries again. Nothing uses this directory meanwhile.
    } finally {
      unlock?.();
    }
  }
}

/**
 * Removes the directory of an abandoned worker and keeps its branch, so that no commit is lost and
 * `restoreWorktree` can bring the directory back.
 */
export async function releaseAbandonedWorktree(
  store: WorkstreamStore,
  workerId: string,
  busy: (workerId: string) => boolean,
  now = Date.now()
): Promise<ReleaseResult> {
  const result: ReleaseResult = { workerId, taskId: '', status: 'blocked' };
  const blocked = (reason: string): ReleaseResult => ({ ...result, status: 'blocked', reason });
  let step = 'lock worker';
  let unlock: (() => void) | null = null;
  try {
    unlock = lockWorktree(store.workerRunDir(workerId));
    if (!unlock) return blocked('Worker is being resumed or released');
    step = 'inspect worker';
    const meta = store.requireActiveWorker(workerId);
    const wt = path.join(store.worktreesDir, workerId);
    const ref = `refs/heads/ws/${workerId}`;
    Object.assign(result, { taskId: meta.taskId, branchName: meta.branchName });
    if (meta.workerId !== workerId || `refs/heads/${meta.branchName}` !== ref || meta.worktreePath !== wt) {
      return blocked('Worker identity mismatch');
    }
    if (!isAbandoned(store, meta)) return blocked('Worker may still be resumed');
    if (busy(workerId) || pidMayBeAlive(meta.pid)) return blocked('Worker not idle');
    // Stopping a native subagent only changes the record. The host may still run it.
    if (isNativeWorker(meta) && meta.status === 'interrupted') return blocked('Native subagent may still run');
    if (store.listWorkers().some((w) => w.taskId === meta.taskId && ['running', 'pending', 'waiting'].includes(w.status))) {
      return blocked('Another worker of the task is active');
    }
    const lastChange = Math.max(Date.parse(meta.updatedAt), Date.parse(meta.finishedAt ?? meta.updatedAt));
    if (!(now - lastChange >= RELEASE_GRACE_MS)) return blocked('Worker ended recently');

    step = 'verify worktree';
    const root = resolveWorkerRepoRoot(store.workspaceRoot, meta.targetRepo);
    const headSha = git(root, 'rev-parse', '--verify', ref).trim();
    result.headSha = headSha;
    const obstacle = worktreeObstacle(store, workerId, ref, headSha, DISPOSABLE, meta.targetRepo);
    if (obstacle) return blocked(obstacle);

    step = 'remove worktree';
    const real = fs.realpathSync(wt);
    // Deleting files takes time and can be cut short. A half-deleted directory without
    // its .git file would send the worker's Git commands to the main checkout, so
    // the whole directory leaves the worker's path in one step first.
    fs.renameSync(wt, trashPath(store, workerId));
    await emptyTrash(store, workerId);
    if (fs.existsSync(wt) || registry(root).some((r) => r[0] === `worktree ${real}`)) {
      throw new Error('Removal not confirmed');
    }
    store.appendWorkerEvent(workerId, { type: 'worktree_released', branch: meta.branchName, headSha });
    return { ...result, status: 'removed' };
  } catch {
    return { ...result, status: 'failed', reason: `Could not ${step}` };
  } finally {
    unlock?.();
  }
}

/**
 * Checks the worker's branch out again at its old path, where the CLI session expects it. An existing
 * directory must be a checkout of its own. Which branch it is on is up to its worker and the user.
 */
export function restoreWorktree(store: WorkstreamStore, { workerId, branchName, worktreePath, targetRepo }: WorkerRunMeta): void {
  if (!branchName || !worktreePath) return;
  if (branchName !== `ws/${workerId}` || worktreePath !== path.join(store.worktreesDir, workerId)) return;
  const root = resolveWorkerRepoRoot(store.workspaceRoot, targetRepo);
  if (fs.existsSync(worktreePath)) {
    let top: string | null = null;
    try {
      top = fs.realpathSync(git(worktreePath, 'rev-parse', '--show-toplevel').trim());
    } catch { /* Not a usable checkout. */ }
    if (top === fs.realpathSync(worktreePath)) return;
    throw new Error(
      `The directory of ${workerId} is no longer a Git worktree, so its commands would reach the main checkout. ` +
        `Save what you need from ${worktreePath}, delete it and resume again to restore ${branchName}.`
    );
  }
  try {
    unregisterMissing(store, workerId);
    git(root, 'worktree', 'add', worktreePath, branchName);
  } catch {
    throw new Error(`The worktree of ${workerId} is gone and could not be restored from ${branchName}. Start a new worker instead.`);
  }
}
