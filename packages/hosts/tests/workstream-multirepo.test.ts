import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TaskLinkSchema } from '../../core/server/schemas.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { GitHubProjectSync } from '../../core/server/github/github-sync.js';
import type { WorkerRunMeta } from '../../core/server/types.js';
import {
  detectWorkspaceRepos,
  resolveTargetRepo,
  resolveWorkerRepoRoot,
  writeWorkspaceManifest,
} from '../../core/server/workstreams.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import {
  createDefaultMergePipelineDeps,
  runMergeAndVerifyPipeline,
} from '../../core/server/workers/merge-pipeline.js';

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

  it('refuses an ambiguous repository target and lists the unique repository IDs', async (t) => {
    const base = makeDir('ws-target-ambiguous-');
    const root = path.join(base, 'workspace');
    fs.mkdirSync(root);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initCommittedRepo(path.join(root, 'one'), 'git@github.com:acme/widget.git');
    initCommittedRepo(path.join(root, 'two'), 'git@github.com:acme/widget.git');
    assert.throws(
      () => resolveTargetRepo(root, 'acme/widget'),
      /Ambiguous targetRepo "acme\/widget".*widget, widget-2.*unique repository IDs/i
    );

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, 'data') });
    store.initializeProject('Duplicate remotes');
    const task = store.createTask({ title: 'Ambiguous target' });
    const runner = new WorkerRunner(store);
    await assert.rejects(
      runner.spawnWorker({
        taskId: task.id, title: 'impl', provider: 'antigravity', prompt: 'Implement.',
        targetRepo: 'acme/widget',
      }),
      /Ambiguous targetRepo "acme\/widget".*widget, widget-2/i
    );
    assert.equal(store.listAllWorkers().length, 0);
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

  it('verifies a PR in its expected repository rather than an arbitrary worker repository', async (t) => {
    const { base, root, data } = makeMultiWorkspace('ws-merge-target-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Multi');
    const task = store.createTask({ title: 'Ship web' });
    const meta = (workerId: string, targetRepo: string, createdAt: string): WorkerRunMeta => ({
      workerId, taskId: task.id, taskSource: 'native', title: 'Ship web', role: 'implementation',
      provider: 'antigravity', model: 'inherit', reasoningEffort: 'high', status: 'completed',
      targetRepo, branchName: `ws/${workerId}`, worktreePath: path.join(store.worktreesDir, workerId),
      orchestratorNotified: false, createdAt, updatedAt: createdAt,
    });
    // The API worker is newest, so the old "first writing worker" selection picked it.
    store.saveWorkerMeta(meta('wrk_web', 'web', '2026-01-01T00:00:00.000Z'));
    store.saveWorkerMeta(meta('wrk_api', 'api', '2026-01-02T00:00:00.000Z'));

    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    const commands: string[] = [];
    deps.mergePullRequest = async ({ prNumber }) => ({
      merged: true, headRefName: 'ws/wrk_web', headSha: 'a'.repeat(40), taskId: task.id, prNumber,
    } as never);
    deps.cleanupWorktreesForTask = (taskId) => ({
      taskId, worktree: { status: 'removed' }, branch: { status: 'removed' },
    });
    deps.runCommand = async (command, args, { cwd }) => {
      commands.push(`${path.basename(cwd)}:${command} ${args.join(' ')}`);
      if (command === 'git' && args[0] === 'rev-parse' && args.includes('HEAD')) {
        return { exitCode: 0, stdout: args.includes('--short') ? 'abc1234\n' : 'abc1234deadbeef\n', stderr: '' };
      }
      return { exitCode: 0, stdout: 'ok', stderr: '' };
    };
    deps.readFile = (filePath) => path.basename(filePath) === 'package.json'
      ? JSON.stringify({ scripts: { test: 'node test.js' } })
      : null;
    deps.fileExists = (filePath) => path.basename(filePath) === 'package.json';

    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/web', prNumbers: [42] });
    assert.equal(result.ok, true, result.error ?? '');
    assert.equal(result.baseBranch, 'main');
    assert.ok(commands.some((line) => line === 'web:git checkout main'), commands.join('\n'));
    assert.ok(commands.some((line) => line === 'web:git pull --ff-only origin main'), commands.join('\n'));
    assert.ok(commands.some((line) => line === 'web:npm run test'), commands.join('\n'));
    assert.ok(!commands.some((line) => line.startsWith('api:')), commands.join('\n'));
  });

  it('fails multi-repo PR verification when no unique repository matches expectedRepo and linked workers', async (t) => {
    const { base, root, data } = makeMultiWorkspace('ws-merge-ambiguous-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Multi');
    const task = store.createTask({ title: 'Ship api under web PR' });
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/acme/web/pull/7' }] });
    const createdAt = '2026-01-01T00:00:00.000Z';
    store.saveWorkerMeta({
      workerId: 'wrk_api', taskId: task.id, taskSource: 'native', title: task.title, role: 'implementation',
      provider: 'antigravity', model: 'inherit', reasoningEffort: 'high', status: 'completed',
      targetRepo: 'api', branchName: 'ws/wrk_api', worktreePath: path.join(store.worktreesDir, 'wrk_api'),
      orchestratorNotified: false, createdAt, updatedAt: createdAt,
    });

    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    const commands: string[] = [];
    let mergeCalls = 0;
    let cleanupCalls = 0;
    deps.mergePullRequest = async ({ prNumber }) => {
      mergeCalls += 1;
      return { merged: true, headRefName: 'ws/wrk_api', headSha: 'a'.repeat(40), taskId: task.id, prNumber } as never;
    };
    deps.cleanupWorktreesForTask = (taskId) => {
      cleanupCalls += 1;
      return { taskId, worktree: { status: 'removed' }, branch: { status: 'removed' } };
    };
    deps.runCommand = async (command, args, { cwd }) => {
      commands.push(`${path.basename(cwd)}:${command} ${args.join(' ')}`);
      return { exitCode: 0, stdout: 'ok', stderr: '' };
    };

    const mismatch = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(mismatch.ok, false);
    assert.match(mismatch.error!, /resolves to web.*linked worker targets api/i);
    assert.equal(mergeCalls, 0);
    assert.equal(cleanupCalls, 0);
    assert.equal(commands.length, 0);

    mergeCalls = 0;
    cleanupCalls = 0;
    const unknown = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/unknown', prNumbers: [8] });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error!, /unique workspace repository/i);
    assert.equal(mergeCalls, 0);
    assert.equal(cleanupCalls, 0);
    assert.equal(commands.length, 0);
  });

  it('refuses PR merges with zero local repositories or only an unrelated checkout', async (t) => {
    const base = makeDir('ws-merge-guard-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const emptyRoot = path.join(base, 'empty');
    fs.mkdirSync(emptyRoot);
    const emptyStore = new WorkstreamStore({ workspaceRoot: emptyRoot, pluginDataDir: path.join(base, 'data-empty') });
    const emptyDeps = createDefaultMergePipelineDeps({
      store: emptyStore,
      runner: new WorkerRunner(emptyStore),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    let mergeCalls = 0;
    const commands: string[] = [];
    emptyDeps.mergePullRequest = async () => {
      mergeCalls += 1;
      throw new Error('must not merge without a matching checkout');
    };
    emptyDeps.runCommand = async (command, args) => {
      commands.push(`${command} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const zero = await runMergeAndVerifyPipeline(emptyDeps, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(zero.ok, false);
    assert.match(zero.error!, /unique workspace repository.*no local workspace checkout.*remote-only/i);
    assert.equal(mergeCalls, 0);
    assert.equal(commands.length, 0);

    const pureRemote = await runMergeAndVerifyPipeline({
      ...emptyDeps,
      workspaceRepositories: () => [{
        targetRepo: 'web',
        workspaceRoot: '',
        githubRepo: 'acme/web',
        name: 'web',
        path: '',
      }],
    }, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(pureRemote.ok, false);
    assert.match(pureRemote.error!, /no local workspace checkout.*remote-only/i);
    assert.equal(mergeCalls, 0);
    assert.equal(commands.length, 0);

    const unrelatedRoot = path.join(base, 'unrelated-workspace');
    fs.mkdirSync(unrelatedRoot);
    initCommittedRepo(path.join(unrelatedRoot, 'other'), 'git@github.com:acme/other.git');
    const unrelatedStore = new WorkstreamStore({
      workspaceRoot: unrelatedRoot,
      pluginDataDir: path.join(base, 'data-unrelated'),
    });
    const unrelatedDeps = createDefaultMergePipelineDeps({
      store: unrelatedStore,
      runner: new WorkerRunner(unrelatedStore),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    unrelatedDeps.mergePullRequest = async () => {
      mergeCalls += 1;
      throw new Error('must not merge into an unrelated checkout');
    };
    unrelatedDeps.runCommand = async (command, args) => {
      commands.push(`${command} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const oneUnrelated = await runMergeAndVerifyPipeline(unrelatedDeps, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(oneUnrelated.ok, false);
    assert.match(oneUnrelated.error!, /unique workspace repository.*Available local repositories: other/i);
    assert.equal(mergeCalls, 0);
    assert.equal(commands.length, 0);
  });

  it('refuses same-name unbound checkouts and legacy placeholder paths before merging', async (t) => {
    const base = makeDir('ws-merge-placeholder-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const manifest = (root: string, repoPath: string) => writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Placeholder',
      repos: [{
        id: 'web', name: 'web', path: repoPath,
        github: { owner: 'acme', repo: 'web', provider: 'github' },
      }],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default', name: 'Default',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    const run = async (root: string, name: string) => {
      const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, `data-${name}`) });
      store.initializeProject(name);
      const deps = createDefaultMergePipelineDeps({
        store,
        runner: new WorkerRunner(store),
        github: { mergePullRequest: async () => ({ merged: true }) } as never,
      });
      let mergeCalls = 0;
      const commands: string[] = [];
      deps.mergePullRequest = async () => {
        mergeCalls += 1;
        throw new Error('must not merge without a real matching checkout');
      };
      deps.runCommand = async (command, args) => {
        commands.push(`${command} ${args.join(' ')}`);
        return { exitCode: 0, stdout: '', stderr: '' };
      };
      const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/web', prNumbers: [7] });
      assert.equal(result.ok, false);
      assert.match(result.error!, /unique workspace repository.*no local workspace checkout/i);
      assert.equal(mergeCalls, 0);
      assert.equal(commands.length, 0);
    };

    // A real checkout with the same short name but no GitHub identity must not match by name.
    const unboundRoot = path.join(base, 'unbound');
    fs.mkdirSync(unboundRoot);
    initCommittedRepo(path.join(unboundRoot, 'web'));
    await run(unboundRoot, 'unbound');

    // Legacy placeholder paths are rejected whether the directory is missing or not a Git checkout.
    const missingRoot = path.join(base, 'missing');
    fs.mkdirSync(missingRoot);
    manifest(missingRoot, 'missing');
    await run(missingRoot, 'missing');

    const plainRoot = path.join(base, 'plain');
    fs.mkdirSync(path.join(plainRoot, 'web'), { recursive: true });
    manifest(plainRoot, 'web');
    await run(plainRoot, 'plain');
  });

  it('refuses a stale gitdir pointer before merging', async (t) => {
    const base = makeDir('ws-merge-stale-gitdir-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const root = path.join(base, 'workspace');
    fs.mkdirSync(path.join(root, 'web'), { recursive: true });
    fs.writeFileSync(path.join(root, 'web', '.git'), 'gitdir: /nonexistent/worktree-gitdir\n');
    writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Stale gitdir',
      repos: [{
        id: 'web', name: 'web', path: 'web',
        github: { owner: 'acme', repo: 'web', provider: 'github' },
      }],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default', name: 'Default',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, 'data') });
    store.initializeProject('Stale gitdir');
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    let mergeCalls = 0;
    const commands: string[] = [];
    deps.mergePullRequest = async () => {
      mergeCalls += 1;
      throw new Error('must not merge with a stale gitdir pointer');
    };
    deps.runCommand = async (command, args) => {
      commands.push(`${command} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(result.ok, false);
    assert.match(result.error!, /unique workspace repository.*no local workspace checkout/i);
    assert.equal(mergeCalls, 0);
    assert.equal(commands.length, 0);
  });

  it('refuses a manifest binding that conflicts with the real origin before merging', async (t) => {
    const base = makeDir('ws-merge-origin-conflict-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const root = path.join(base, 'workspace');
    fs.mkdirSync(root);
    initCommittedRepo(path.join(root, 'web'), 'https://github.com/acme/other.git');
    writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Origin conflict',
      repos: [{
        id: 'web', name: 'web', path: 'web',
        github: { owner: 'acme', repo: 'web', provider: 'github' },
      }],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default', name: 'Default',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, 'data') });
    store.initializeProject('Origin conflict');
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    let mergeCalls = 0;
    const commands: string[] = [];
    deps.mergePullRequest = async () => {
      mergeCalls += 1;
      throw new Error('must not merge when manifest binding conflicts with origin');
    };
    deps.runCommand = async (command, args) => {
      commands.push(`${command} ${args.join(' ')}`);
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'acme/web', prNumbers: [7] });
    assert.equal(result.ok, false);
    assert.match(result.error!, /unique workspace repository.*no local workspace checkout/i);
    assert.equal(mergeCalls, 0);
    assert.equal(commands.length, 0);
  });

  it('matches a real Git checkout by its origin when the manifest has no GitHub binding', async (t) => {
    const base = makeDir('ws-merge-origin-');
    const root = path.join(base, 'workspace');
    fs.mkdirSync(root);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initCommittedRepo(path.join(root, 'web'), 'https://github.com/acme/origin.git');
    writeWorkspaceManifest(root, {
      schemaVersion: 2,
      name: 'Origin',
      repos: [{ id: 'web', name: 'web', path: 'web' }],
      activeWorkstreamId: 'ws_default',
      streams: [{
        id: 'ws_default', name: 'Default',
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, 'data') });
    store.initializeProject('Origin');
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true }) } as never,
    });
    const commands: string[] = [];
    deps.mergePullRequest = async () => ({
      merged: true, headRefName: 'ws/wrk_web', headSha: 'a'.repeat(40), taskId: null,
    } as never);
    deps.runCommand = async (command, args, { cwd }) => {
      commands.push(`${path.basename(cwd)}:${command} ${args.join(' ')}`);
      return {
        exitCode: 0,
        stdout: args.includes('--short') ? 'abc1234\n' : '',
        stderr: '',
      };
    };
    const result = await runMergeAndVerifyPipeline(deps, {
      expectedRepo: 'acme/origin', prNumbers: [7], verify: false,
    });
    assert.equal(result.ok, true, result.error ?? '');
    assert.ok(commands.length > 0);
    assert.ok(commands.every((line) => line.startsWith('web:')), commands.join('\n'));
  });

  it('resolves an expected GitHub repository from an unbound multi-repo parent', async (t) => {
    const { base, root, data } = makeMultiWorkspace('ws-merge-prrepo-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    store.initializeProject('Multi');
    const github = new GitHubProjectSync(store);
    assert.deepEqual(await github.prRepo('acme/web'), { owner: 'acme', repo: 'web' });
    assert.deepEqual(await github.prRepo('acme/api'), { owner: 'acme', repo: 'api' });
    assert.equal(await github.prRepo('acme/unknown'), null);
    assert.equal(await github.prRepo(), null);

    const calls: string[][] = [];
    const head = 'a'.repeat(40);
    t.mock.method(github as unknown as { runGh: (args: string[]) => Promise<string> }, 'runGh', async (args: string[]) => {
      calls.push(args);
      if (args[1] === 'merge') return '';
      if (args[1] === 'view') {
        return JSON.stringify({
          state: 'MERGED', headRefName: 'ws/wrk_web', headRefOid: head, isCrossRepository: false,
          headRepository: { id: 'R_web', nameWithOwner: 'acme/web' }, body: '',
          closingIssuesReferences: [], url: 'https://github.com/acme/web/pull/3',
        });
      }
      throw new Error('unexpected gh ' + args.join(' '));
    });
    const result = await github.mergePullRequest({
      prNumber: 3, expectedRepo: 'acme/web', expectedHeadOid: head, deleteBranch: false,
    });
    assert.equal(result.merged, true);
    assert.ok(calls.some((args) => args[1] === 'merge' && args.includes('acme/web')));
    await assert.rejects(
      github.mergePullRequest({ prNumber: 3, expectedRepo: 'acme/unknown', deleteBranch: false }),
      /Could not infer GitHub owner\/repo/
    );
  });
});
