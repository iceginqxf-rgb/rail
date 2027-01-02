import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TaskLinkSchema } from '../../core/server/schemas.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import {
  detectWorkspaceRepos,
  resolveTargetRepo,
  resolveWorkerRepoRoot,
} from '../../core/server/workstreams.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

function initCommittedRepo(dir: string, remote?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
  git(dir, 'add', 'README.md');
  git(dir, 'commit', '-qm', 'init');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
}

function makeMultiWorkspace(prefix: string) {
  const base = makeDir(prefix);
  const root = path.join(base, 'workspace');
  const data = path.join(base, 'plugin-data');
  fs.mkdirSync(root);
  initCommittedRepo(path.join(root, 'web'), 'git@github.com:acme/web.git');
  initCommittedRepo(path.join(root, 'api'), 'git@github.com:acme/api.git');
  return { base, root, data };
}

describe('multi-repo target dispatch and task links', () => {
  it('resolves 0, 1 and many repositories with clear multi-repo errors', (t) => {
    const base = makeDir('ws-target-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const empty = path.join(base, 'empty');
    fs.mkdirSync(empty);
    const zero = resolveTargetRepo(empty, undefined);
    assert.equal(zero.direct, true);
    assert.equal(zero.repo, null);
    assert.equal(zero.repoRoot, empty);

    const single = path.join(base, 'solo');
    initCommittedRepo(single, 'git@github.com:acme/solo.git');
    const one = resolveTargetRepo(single, undefined);
    assert.equal(one.direct, false);
    assert.equal(one.repo?.id, 'solo');
    assert.equal(one.repoRoot, single);
    assert.equal(one.capabilities.hasGitWorktree, true);

    const { base: multiBase, root: multi } = makeMultiWorkspace('ws-target-multi-');
    t.after(() => fs.rmSync(multiBase, { recursive: true, force: true }));
    assert.deepEqual(detectWorkspaceRepos(multi).map(repo => repo.id), ['api', 'web']);
    assert.throws(() => resolveTargetRepo(multi, undefined), /2 repositories.*Available repositories:.*api.*web/i);
    const readOnly = resolveTargetRepo(multi, undefined, { readOnly: true });
    assert.equal(readOnly.direct, true);
    assert.equal(readOnly.repoRoot, multi);
    const byName = resolveTargetRepo(multi, 'web');
    assert.equal(byName.repo?.id, 'web');
    assert.equal(byName.repoRoot, path.join(multi, 'web'));
    assert.equal(resolveTargetRepo(multi, 'acme/api').repo?.id, 'api');
    assert.equal(resolveTargetRepo(multi, 'api').repo?.id, 'api');
    assert.throws(() => resolveTargetRepo(multi, 'missing'), /Unknown targetRepo.*Available repositories:.*api.*web/i);
    assert.equal(resolveWorkerRepoRoot(multi, 'api'), path.join(multi, 'api'));
  });

  it('records targetRepo and creates worktrees in the selected repository', async (t) => {
    const { base, root, data } = makeMultiWorkspace('ws-worker-multi-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Multi');
    const runner = new WorkerRunner(store);

    const task = store.createTask({ title: 'Implement web feature' });
    await assert.rejects(
      runner.spawnWorker({
        taskId: task.id, title: 'impl', provider: 'antigravity', prompt: 'Implement the feature.',
      }),
      /2 repositories.*Available repositories:.*api.*web/i
    );
    const web = await runner.spawnWorker({
      taskId: task.id, title: 'impl', provider: 'antigravity', prompt: 'Implement the feature.',
      targetRepo: 'web',
    });
    assert.equal(web.targetRepo, 'web');
    assert.equal(web.worktreePath, path.join(store.worktreesDir, web.workerId));
    assert.equal(web.branchName, `ws/${web.workerId}`);
    assert.match(git(path.join(root, 'web'), 'worktree', 'list', '--porcelain'), new RegExp(web.worktreePath!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(git(path.join(root, 'api'), 'worktree', 'list', '--porcelain'), new RegExp(web.workerId));
    const saved = JSON.parse(fs.readFileSync(path.join(store.runsDir, web.workerId, 'meta.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(saved.targetRepo, 'web');

    const research = await runner.spawnWorker({
      taskId: task.id, title: 'research', role: 'research', provider: 'antigravity', prompt: 'Research the feature.',
    });
    assert.equal(research.targetRepo, null);
    assert.equal(research.worktreePath, root);
    assert.equal(research.branchName, null);

    const links = [
      { pr_url: 'https://github.com/other/repo/pull/12', repo: 'other/repo' },
      { issue: { owner: 'other', repo: 'repo', number: 3, url: 'https://github.com/other/repo/issues/3' } },
    ];
    assert.deepEqual(links.map(link => TaskLinkSchema.parse(link)), links);
    const linked = store.updateTask(task.id, { addLinks: links });
    assert.ok(linked.links.some(link => 'pr_url' in link && link.pr_url.includes('/other/repo/pull/12')));
    assert.ok(linked.links.some(link => 'issue' in link && link.issue.owner === 'other' && link.issue.repo === 'repo'));
  });

  it('uses the only repository by default and runs directly with zero repositories', async (t) => {
    const base = makeDir('ws-worker-single-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const singleRoot = path.join(base, 'solo');
    initCommittedRepo(singleRoot, 'git@github.com:acme/solo.git');
    const singleStore = new WorkstreamStore({ workspaceRoot: singleRoot, pluginDataDir: path.join(base, 'data-single') });
    singleStore.initializeProject('Solo');
    const singleTask = singleStore.createTask({ title: 'Solo task' });
    const single = await new WorkerRunner(singleStore).spawnWorker({
      taskId: singleTask.id, title: 'impl', provider: 'antigravity', prompt: 'Implement in the only repository.',
    });
    assert.equal(single.targetRepo, 'solo');
    assert.equal(single.worktreePath, path.join(singleStore.worktreesDir, single.workerId));
    assert.match(git(singleRoot, 'worktree', 'list', '--porcelain'), new RegExp(single.worktreePath!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

    const emptyRoot = path.join(base, 'empty');
    fs.mkdirSync(emptyRoot);
    const emptyStore = new WorkstreamStore({ workspaceRoot: emptyRoot, pluginDataDir: path.join(base, 'data-empty') });
    emptyStore.initializeProject('Empty');
    const emptyTask = emptyStore.createTask({ title: 'No repo task' });
    const direct = await new WorkerRunner(emptyStore).spawnWorker({
      taskId: emptyTask.id, title: 'impl', provider: 'antigravity', prompt: 'Work directly in the workspace.',
    });
    assert.equal(direct.targetRepo, null);
    assert.equal(direct.worktreePath, emptyRoot);
    assert.equal(direct.branchName, null);
    assert.equal(fs.existsSync(path.join(emptyStore.worktreesDir, direct.workerId)), false);
  });
});
