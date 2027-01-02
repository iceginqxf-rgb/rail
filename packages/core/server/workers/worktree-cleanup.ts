import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { WorkstreamStore } from '../storage.js';
import { resolveWorkerRepoRoot } from '../workstreams.js';

export interface MergedHead {
  headRefName?: string;
  headSha?: string;
}

export interface ResourceResult {
  status: 'removed' | 'skipped' | 'blocked' | 'failed';
  reason?: string;
}

export interface CleanupResult extends MergedHead {
  taskId: string;
  workerId?: string;
  worktree: ResourceResult;
  branch: ResourceResult;
  recoveryRef?: string;
}

export function pidMayBeAlive(pid?: number | null): boolean {
  if (pid == null) return false;
  if (!Number.isSafeInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
});

export const registry = (root: string) => git(root, 'worktree', 'list', '--porcelain', '-z')
  .split('\0\0').map((record) => record.split('\0'));

/** Submodules of a worktree keep their repositories, with any unpushed commits, in its Git directory. */
export function hasSubmoduleRepos(gitDir: string): boolean {
  const modules = path.join(gitDir, 'modules');
  return fs.existsSync(modules) && fs.readdirSync(modules).length > 0;
}

/**
 * Why the worker's directory must stay, or null when it is the registered checkout of `ref` at
 * `headSha` and holds nothing else. Ignored directories named in `disposable` do not count.
 */
export function worktreeObstacle(
  store: WorkstreamStore, workerId: string, ref: string, headSha: string,
  disposable: readonly string[] = [], targetRepo?: string | null
): string | null {
  const metaTarget = targetRepo !== undefined ? targetRepo : store.readWorkerMeta(workerId)?.targetRepo;
  const root = resolveWorkerRepoRoot(store.workspaceRoot, metaTarget);
  const wt = path.join(store.worktreesDir, workerId);
  const real = fs.realpathSync(wt);
  if (real !== path.join(fs.realpathSync(store.worktreesDir), workerId) ||
      fs.lstatSync(wt).isSymbolicLink()) return 'Unexpected real path';
  const common = (cwd: string) => fs.realpathSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
  const records = registry(root).filter((r) => r.includes(`branch ${ref}`));
  if (records.length !== 1 || records[0][0] !== `worktree ${real}` ||
      !records[0].includes(`HEAD ${headSha}`) || records[0].some((f) => /^locked|^prunable/.test(f)) ||
      common(root) !== common(wt) || fs.realpathSync(git(wt, 'rev-parse', '--show-toplevel').trim()) !== real ||
      git(wt, 'symbolic-ref', 'HEAD').trim() !== ref) return 'Registration, branch or HEAD mismatch';
  const gitDir = fs.realpathSync(git(wt, 'rev-parse', '--absolute-git-dir').trim());
  if (path.dirname(gitDir) !== path.join(common(root), 'worktrees') ||
      fs.realpathSync(fs.readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trim()) !== path.join(real, '.git')) {
    return 'Worktree Git directory mismatch';
  }
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'index.lock']
    .some((name) => fs.existsSync(path.join(gitDir, name)))) return 'Git operation in progress';
  // `git worktree remove` has the same rule, but cannot apply it once a release has moved the directory.
  if (hasSubmoduleRepos(gitDir) || git(wt, 'ls-files', '-s', '-z').split('\0').some((line) => line.startsWith('160000 '))) {
    return 'Worktree contains submodules';
  }
  // Only a real directory is listed with a trailing slash. A symlink is not.
  const isDisposable = (entry: string) =>
    entry.startsWith('! ') && entry.endsWith('/') && disposable.includes(path.basename(entry.slice(2)));
  if (git(wt, 'ls-files', '-v', '-z').split('\0').some((line) => line && !line.startsWith('H ')) ||
      git(wt, 'status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none')
        .split('\0').some((entry) => entry && !isDisposable(entry))) {
    return 'Worktree contains changes, ignored files or special index entries';
  }
  return null;
}

/** Never enumerate siblings. A branch name alone cannot prove which revision was delivered. */
export function cleanupMergedHead(
  store: WorkstreamStore,
  taskId: string,
  { headRefName, headSha }: MergedHead,
  busy: (workerId: string) => boolean
): CleanupResult {
  const workerId = /^ws\/(wrk_[\w-]+)$/.exec(headRefName ?? '')?.[1];
  const result: CleanupResult = {
    taskId, workerId, headRefName, headSha,
    worktree: { status: 'skipped', reason: 'No exact merged worker head' },
    branch: { status: 'skipped', reason: 'Worktree not removed' },
  };
  if (!workerId || !headSha || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(headSha)) return result;
  const wt = path.join(store.worktreesDir, workerId);
  const root = resolveWorkerRepoRoot(store.workspaceRoot, store.readWorkerMeta(workerId)?.targetRepo);
  const ref = `refs/heads/${headRefName}`;
  const blocked = (reason: string) => {
    result.worktree = { status: 'blocked', reason };
    return result;
  };
  let step = 'inspect worker';
  try {
    const meta = store.readWorkerMeta(workerId);
    if (!meta || meta.taskId !== taskId || meta.taskSource !== store.getTaskSource()) return result;
    if (meta.workerId !== workerId || meta.branchName !== headRefName || meta.worktreePath !== wt) {
      return blocked('Worker identity mismatch');
    }
    if (meta.status !== 'completed' || busy(workerId) || pidMayBeAlive(meta.pid)) return blocked('Worker not idle');
    step = 'verify worktree';
    const obstacle = worktreeObstacle(store, workerId, ref, headSha, [], meta.targetRepo);
    if (obstacle) return blocked(obstacle);
    const real = fs.realpathSync(wt);
    const latest = store.requireActiveWorker(workerId);
    if (latest.updatedAt !== meta.updatedAt || latest.status !== 'completed' || busy(workerId) ||
        latest.taskId !== taskId || latest.worktreePath !== wt || latest.branchName !== headRefName ||
        pidMayBeAlive(latest.pid) || fs.realpathSync(wt) !== real ||
        git(wt, 'symbolic-ref', 'HEAD').trim() !== ref || git(wt, 'rev-parse', 'HEAD').trim() !== headSha) {
      return blocked('Worker or HEAD changed');
    }

    step = 'remove worktree';
    git(root, 'worktree', 'remove', wt);
    const remaining = registry(root);
    if (fs.existsSync(wt) || remaining.some((r) => r[0] === `worktree ${real}`)) {
      throw new Error('Removal not confirmed');
    }
    result.worktree = { status: 'removed' };
    step = 'retire branch';
    if (remaining.some((r) => r.includes(`branch ${ref}`)) || git(root, 'rev-parse', ref).trim() !== headSha) {
      result.branch = { status: 'blocked', reason: 'Branch in use or changed' };
      return result;
    }
    // Squash/rebase may leave the original commits unreachable. Preserve them and
    // delete only the exact old tip in one transaction, without following symrefs.
    const recoveryRef = `refs/workstream/merged/${workerId}/${headSha}`;
    execFileSync('git', ['-C', root, 'update-ref', '--no-deref', '--stdin'], {
      input: `create ${recoveryRef} ${headSha}\ndelete ${ref} ${headSha}\n`,
      stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000,
    });
    result.recoveryRef = recoveryRef;
    if (git(root, 'for-each-ref', '--format=%(refname)', ref).trim() ||
        git(root, 'rev-parse', recoveryRef).trim() !== headSha) throw new Error('Ref change not confirmed');
    result.branch = { status: 'removed' };
  } catch {
    const resource = result.worktree.status === 'removed' ? 'branch' : 'worktree';
    result[resource] = { status: 'failed', reason: `Could not ${step}` };
  }
  return result;
}
