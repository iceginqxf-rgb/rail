import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { TaskStatus } from '../../core/server/task-status.js';
import type { WorkerRunMeta } from '../../core/server/types.js';
import { WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import { lockWorktree } from '../../core/server/workers/worktree-release.js';

const LATER = 11 * 60 * 1000;

async function fixture(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-release-')));
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(root, '.gitignore'), '.env\nnode_modules\ndist/\n.workstream/\ndata/\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'init');

  // A CLI that runs until it is stopped, in the directory it is given.
  t.mock.method(WORKER_ADAPTERS.pi, 'detect', () => ({ available: true }));
  const idle = ({ worktreePath }: { worktreePath: string }) => ({
    command: process.execPath, cwd: worktreePath, args: ['-e', 'setTimeout(() => {}, 30000)'],
  });
  t.mock.method(WORKER_ADAPTERS.pi, 'buildStartCommand', idle);
  t.mock.method(WORKER_ADAPTERS.pi, 'buildResumeCommand', idle);

  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(root, 'data') });
  store.initializeProject('release');
  const runner = new WorkerRunner(store);
  const task = store.createTask({ title: 'task', status: 'in_progress' });
  const spawn = async (over: Partial<WorkerRunMeta> = {}) => {
    const meta = await runner.spawnWorker({ taskId: task.id, title: 'w', provider: 'antigravity', prompt: 'p' });
    const ended: WorkerRunMeta = {
      ...meta, provider: 'pi', sessionId: 'sess-1', status: 'failed', finishedAt: new Date().toISOString(), ...over,
    };
    store.saveWorkerMeta(ended);
    return { ...ended, wt: meta.worktreePath!, branch: meta.branchName! };
  };
  const close = (status: TaskStatus) => store.updateTask(task.id, { status });
  const release = (now = Date.now() + LATER) => runner.releaseAbandonedWorktrees(now);
  t.after(async () => {
    const { stoppingWorkers } = runner as unknown as { stoppingWorkers: Map<string, { closed: Promise<boolean> }> };
    for (const { workerId } of store.listWorkers()) {
      if (!runner.isWorkerProcessRunning(workerId)) continue;
      runner.interruptWorker(workerId);
      await stoppingWorkers.get(workerId)?.closed;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, git, store, runner, task, spawn, close, release };
}

describe('release of abandoned worktrees', () => {
  it('waits for the task to close, removes only the directory and keeps the branch', async t => {
    const f = await fixture(t);
    const failed = await f.spawn();
    const stopped = await f.spawn({ status: 'interrupted' });
    const completed = await f.spawn({ status: 'completed' });
    fs.writeFileSync(path.join(failed.wt, 'work.txt'), 'unpushed');
    f.git('-C', failed.wt, 'add', '.');
    f.git('-C', failed.wt, 'commit', '-qm', 'unpushed');
    const sha = f.git('rev-parse', failed.branch);

    assert.deepEqual(await f.release(), []);
    f.close('done');
    const early = await f.release(Date.now());
    assert.deepEqual(early.map(r => r.reason), ['Worker ended recently', 'Worker ended recently']);

    const results = await f.release();
    assert.deepEqual(results.map(r => r.status), ['removed', 'removed']);
    assert.equal(fs.existsSync(failed.wt), false);
    assert.equal(fs.existsSync(stopped.wt), false);
    assert.ok(fs.existsSync(completed.wt), 'A completed result is not abandoned when its task is done');
    assert.equal(f.git('rev-parse', failed.branch), sha);
    assert.equal(f.git('show', `${failed.branch}:work.txt`), 'unpushed');
    assert.match(f.store.readWorkerLogs(failed.workerId).join('\n'), /"worktree_released"/);
    assert.deepEqual(await f.release(), []);
  });

  it('includes completed workers when the task is canceled or deleted, but not when it is unreadable or replaced', async t => {
    const f = await fixture(t);
    const canceled = await f.spawn({ status: 'completed' });
    f.close('canceled');
    assert.deepEqual((await f.release()).map(r => r.status), ['removed']);
    assert.equal(fs.existsSync(canceled.wt), false);

    const w = await f.spawn();
    const file = f.store.taskJsonPath(f.task.id);
    const record = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, '{broken');
    assert.deepEqual(await f.release(), []);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(record), createdAt: new Date(Date.now() + 1000).toISOString() }));
    assert.deepEqual(await f.release(), []);
    assert.ok(fs.existsSync(w.wt));
    f.store.deleteTask(f.task.id);
    assert.deepEqual((await f.release()).map(r => r.status), ['removed']);
  });

  it('keeps every directory that may be in use', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.close('canceled');
    const { wt, branch: _, ...meta } = w;
    const reason = async () => {
      const results = await f.release();
      assert.ok(fs.existsSync(wt));
      return results[0]?.reason;
    };
    for (const status of ['running', 'pending', 'waiting'] as const) {
      f.store.saveWorkerMeta({ ...meta, status });
      assert.equal(await reason(), undefined);
    }
    f.store.saveWorkerMeta({ ...meta, pid: process.pid });
    assert.equal(await reason(), 'Worker not idle');
    f.store.saveWorkerMeta({ ...meta, provider: 'antigravity', status: 'interrupted' });
    assert.equal(await reason(), 'Native subagent may still run');
    f.store.saveWorkerMeta(meta);
    const running = t.mock.method(f.runner, 'isWorkerProcessRunning', () => true);
    assert.equal(await reason(), 'Worker not idle');
    running.mock.restore();
    const unlock = lockWorktree(f.store.workerRunDir(w.workerId))!;
    assert.equal(await reason(), 'Worker is being resumed or released');
    unlock();
    const sibling = await f.spawn({ status: 'running' });
    assert.equal(await reason(), 'Another worker of the task is active');
    f.store.saveWorkerMeta({ ...f.store.requireActiveWorker(sibling.workerId), status: 'failed' });
    assert.deepEqual((await f.release()).map(r => r.status), ['removed', 'removed']);
  });

  it('keeps uncommitted and ignored files, but not installed packages or build output', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.close('done');
    const blocked = async () => {
      const [result] = await f.release();
      assert.equal(result.status, 'blocked');
      assert.match(result.reason!, /contains changes/);
    };
    for (const file of ['untracked', '.env', '.gitignore']) {
      const before = file === '.gitignore' ? fs.readFileSync(path.join(w.wt, file)) : null;
      fs.writeFileSync(path.join(w.wt, file), 'keep');
      await blocked();
      assert.equal(fs.readFileSync(path.join(w.wt, file), 'utf8'), 'keep');
      if (before) fs.writeFileSync(path.join(w.wt, file), before);
      else fs.unlinkSync(path.join(w.wt, file));
    }
    fs.symlinkSync(f.root, path.join(w.wt, 'node_modules'));
    await blocked();
    fs.unlinkSync(path.join(w.wt, 'node_modules'));

    for (const dir of ['node_modules/pkg', 'dist', 'ui/node_modules/pkg']) {
      fs.mkdirSync(path.join(w.wt, dir), { recursive: true });
      fs.writeFileSync(path.join(w.wt, dir, 'index.js'), '');
    }
    assert.deepEqual((await f.release()).map(r => r.status), ['removed']);
    assert.equal(fs.existsSync(w.wt), false);
  });

  it('keeps submodules and their unpushed commits, also when the directory was deleted by hand', async t => {
    const f = await fixture(t);
    const source = path.join(f.root, 'data', 'source');
    fs.mkdirSync(source, { recursive: true });
    f.git('init', '-q', '-b', 'main', source);
    const id = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false'];
    f.git('-C', source, ...id, 'commit', '-q', '--allow-empty', '-m', 'source');
    const file = ['-c', 'protocol.file.allow=always'];
    f.git(...file, 'submodule', 'add', '-q', source, 'sub');
    f.git('commit', '-qm', 'add submodule');
    const w = await f.spawn();
    const untouched = await f.spawn();
    const sub = path.join(w.wt, 'sub');
    f.git('-C', w.wt, ...file, 'submodule', 'update', '-q', '--init');
    f.git('-C', sub, ...id, 'commit', '-q', '--allow-empty', '-m', 'unpushed');
    const sha = f.git('-C', sub, 'rev-parse', 'HEAD');
    f.git('-C', w.wt, 'commit', '-qam', 'move submodule');
    f.close('done');

    assert.deepEqual((await f.release()).map(r => r.reason),
      ['Worktree contains submodules', 'Worktree contains submodules']);
    assert.ok(fs.existsSync(untouched.wt));
    assert.equal(f.git('-C', sub, 'cat-file', '-t', sha), 'commit');

    const modules = path.join(f.git('-C', w.wt, 'rev-parse', '--absolute-git-dir'), 'modules/sub');
    fs.rmSync(w.wt, { recursive: true });
    await assert.rejects(f.runner.resumeWorker(w.workerId, 'continue'), /could not be restored/);
    assert.equal(execFileSync('git', ['--git-dir', modules, '--work-tree', f.root, 'cat-file', '-t', sha], { encoding: 'utf8' }).trim(), 'commit');
  });

  it('keeps a directory on another branch, detached or locked', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.close('done');
    for (const [enter, leave] of [
      [['switch', '-qc', 'other'], ['switch', '-q', w.branch]],
      [['checkout', '-q', '--detach'], ['switch', '-q', w.branch]],
      [['worktree', 'lock', w.wt], ['worktree', 'unlock', w.wt]],
    ]) {
      f.git('-C', w.wt, ...enter);
      assert.deepEqual((await f.release()).map(r => r.reason), ['Registration, branch or HEAD mismatch']);
      f.git('-C', w.wt, ...leave);
    }
    assert.deepEqual((await f.release()).map(r => r.status), ['removed']);
  });
});

describe('resuming a released worker', () => {
  it('restores the directory with its commits at the same path', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    fs.writeFileSync(path.join(w.wt, 'work.txt'), 'kept');
    f.git('-C', w.wt, 'add', '.');
    f.git('-C', w.wt, 'commit', '-qm', 'work');
    f.close('canceled');
    await f.release();
    assert.equal(fs.existsSync(w.wt), false);

    const resumed = await f.runner.resumeWorker(w.workerId, 'continue');
    assert.equal(resumed.status, 'running');
    assert.equal(fs.readFileSync(path.join(w.wt, 'work.txt'), 'utf8'), 'kept');
    assert.equal(f.git('-C', w.wt, 'symbolic-ref', '--short', 'HEAD'), w.branch);
    assert.equal(fs.existsSync(path.join(f.store.workerRunDir(w.workerId), 'worktree.lock')), false);
    assert.deepEqual(await f.release(), []);
  });

  it('survives a release and a resume at the same time', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.close('canceled');
    const releasing = f.release();
    while (fs.existsSync(w.wt)) await new Promise(resolve => setImmediate(resolve));
    const resumed = f.runner.resumeWorker(w.workerId, 'continue');
    assert.deepEqual((await releasing).map(r => r.status), ['removed']);
    assert.equal((await resumed).status, 'running');
    assert.ok(fs.existsSync(path.join(w.wt, '.gitignore')));
  });

  it('refuses when the branch is gone, and leaves the record as it was', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.close('canceled');
    await f.release();
    f.git('branch', '-D', w.branch);
    const before = f.store.requireActiveWorker(w.workerId);
    await assert.rejects(f.runner.resumeWorker(w.workerId, 'continue'), /could not be restored/);
    assert.deepEqual(f.store.requireActiveWorker(w.workerId), before);
  });

  it('refuses a leftover directory whose Git commands would reach the main checkout', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    fs.mkdirSync(path.join(w.wt, 'node_modules'));
    fs.rmSync(path.join(w.wt, '.git'));
    assert.equal(f.git('-C', w.wt, 'rev-parse', '--show-toplevel'), f.root);
    const before = f.store.requireActiveWorker(w.workerId);
    await assert.rejects(f.runner.resumeWorker(w.workerId, 'continue'), /no longer a Git worktree/);
    assert.deepEqual(f.store.requireActiveWorker(w.workerId), before);
    f.close('canceled');
    assert.notEqual((await f.release())[0].status, 'removed');
    assert.ok(fs.existsSync(w.wt), 'Unknown leftovers are kept');
    fs.rmSync(w.wt, { recursive: true });
    assert.equal((await f.runner.resumeWorker(w.workerId, 'continue')).status, 'running');
    assert.equal(f.git('-C', w.wt, 'symbolic-ref', '--short', 'HEAD'), w.branch);
  });

  it('resumes in a directory that was switched to another branch', async t => {
    const f = await fixture(t);
    const w = await f.spawn();
    f.git('-C', w.wt, 'switch', '-qc', 'other');
    assert.equal((await f.runner.resumeWorker(w.workerId, 'continue')).status, 'running');
    assert.equal(f.git('-C', w.wt, 'symbolic-ref', '--short', 'HEAD'), 'other');
  });

  for (const next of ['release', 'resume'] as const) {
    it(`recovers from a release that was cut short (${next})`, async t => {
      const f = await fixture(t);
      const w = await f.spawn();
      f.close('canceled');
      // Moved away and partly deleted, but still registered.
      const trash = path.join(f.store.worktreesDir, `.released-${w.workerId}`);
      fs.renameSync(w.wt, trash);
      fs.rmSync(path.join(trash, '.git'));
      if (next === 'resume') {
        assert.equal((await f.runner.resumeWorker(w.workerId, 'continue')).status, 'running');
        assert.equal(f.git('-C', w.wt, 'rev-parse', '--show-toplevel'), w.wt);
      }
      await f.release();
      assert.equal(fs.existsSync(trash), false);
      assert.equal(fs.existsSync(w.wt), next === 'resume');
      assert.equal(f.git('worktree', 'list', '--porcelain').includes(w.wt), next === 'resume');
      assert.ok(f.git('rev-parse', w.branch));
    });
  }

  it('takes over a lock only from a process that has ended', async t => {
    const f = await fixture(t);
    const { workerId } = await f.spawn();
    const dir = f.store.workerRunDir(workerId);
    const unlock = lockWorktree(dir)!;
    assert.equal(lockWorktree(dir), null);
    unlock();
    const { pid } = spawnSync(process.execPath, ['-e', '']);
    fs.writeFileSync(path.join(dir, 'worktree.lock'), String(pid));
    const again = lockWorktree(dir);
    assert.ok(again);
    again();
  });
});
