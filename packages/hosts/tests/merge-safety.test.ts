import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { GitHubProjectSync } from '../../core/server/github/github-sync.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import { createDefaultMergePipelineDeps, runMergeAndVerifyPipeline } from '../../core/server/workers/merge-pipeline.js';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-safety-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(root, 'data') });
  const bind = (repo: string) => store.saveState({
    taskSource: 'github_project',
    githubProject: { enabled: true, owner: 'org', repo, autoSyncOnTaskUpdate: false },
  });
  bind('one');
  const task = store.createTask({ title: 'Review', status: 'in_review' });
  store.updateTask(task.id, {
    addLinks: [{ pr_url: 'https://github.com/org/one/pull/7' }],
    githubIssue: { owner: 'org', repo: 'one', number: 8, url: 'https://github.com/org/one/issues/8' },
  });
  const github = new GitHubProjectSync(store);
  const runner = new WorkerRunner(store);
  const mockGh = (run: (args: string[]) => Promise<string>) => {
    t.mock.method(github as unknown as { runGh: typeof run }, 'runGh', run);
  };
  return { root, store, task, github, runner, mockGh, bind };
}

function withPipelineRepo(deps: ReturnType<typeof createDefaultMergePipelineDeps>, root: string) {
  if (!fs.existsSync(path.join(root, '.git'))) {
    execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'ignore' });
    execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/org/one.git'], { stdio: 'ignore' });
  }
  deps.workspaceRepositories = () => [{
    targetRepo: 'one',
    workspaceRoot: root,
    githubRepo: 'org/one',
    name: 'one',
    path: '.',
  }];
  return deps;
}

const input = { prNumber: 7, expectedRepo: 'org/one' };
const view = {
  state: 'MERGED', isCrossRepository: false, headRefName: 'ws/wrk_one', headRefOid: 'a'.repeat(40),
  headRepository: { id: 'R_one', nameWithOwner: 'org/one' },
};

describe('PR confirmation and repository isolation', () => {
  for (const state of ['OPEN', 'QUEUED', 'CLOSED', undefined, 'read error']) {
    it(`does not finalize or clean on ${state}`, async (t) => {
      const f = fixture(t);
      const calls: string[] = [];
      f.mockGh(async args => {
        calls.push(args.join(' '));
        if (args[1] === 'merge') return '';
        if (state === 'read error') throw new Error('offline');
        return JSON.stringify({ ...view, state });
      });
      const archive = t.mock.method(f.store, 'archiveTerminalWorkersForTask');
      const cleanup = t.mock.method(f.runner, 'cleanupWorktreesForTask');
      const result = await runMergeAndVerifyPipeline(withPipelineRepo(createDefaultMergePipelineDeps(f), f.root), {
        expectedRepo: input.expectedRepo, prNumbers: [7, 9],
      });
      assert.equal(result.ok, false);
      assert.match(result.error!, /not confirmed|Could not verify/);
      assert.deepEqual(result.mergedPrs, []);
      assert.deepEqual(result.cleanedTaskIds, []);
      assert.equal(f.store.readTask(f.task.id)?.status, 'in_review');
      assert.equal(archive.mock.callCount(), 0);
      assert.equal(cleanup.mock.callCount(), 0);
      assert.equal(calls.length, 2);
      assert.doesNotMatch(calls.join(' '), /delete-branch|issue|DELETE/);
    });
  }

  for (const fallback of [false, true]) {
    it('pins the reviewed commit and rejects a remote push via ' + (fallback ? 'REST' : 'gh'), async t => {
      const f = fixture(t);
      const calls: string[][] = [];
      let remote = view.headRefOid;
      f.mockGh(async args => {
        calls.push(args);
        if (args[1] === 'list') {
          assert.match(args.join(' '), /headRefOid/);
          return JSON.stringify([{ number: 7, state: 'OPEN', headRefOid: remote }]);
        }
        if (args[1] === 'merge') {
          const expected = args[args.indexOf('--match-head-commit') + 1];
          assert.equal(expected, view.headRefOid);
          if (fallback) throw new Error('TLS timeout');
          if (expected !== remote) throw new Error('Head changed');
          return '';
        }
        if (args.includes('PUT')) {
          assert.ok(args.includes('sha=' + view.headRefOid));
          if (!args.includes('sha=' + remote)) throw new Error('Head changed (HTTP 409)');
          return '';
        }
        if (args.includes('.merged')) return 'false';
        throw new Error('Unexpected command ' + args.join(' '));
      });
      const { prs } = await f.github.listPullRequests();
      assert.equal(prs[0].headRefOid, view.headRefOid);
      remote = 'b'.repeat(40); // push after review
      await assert.rejects(f.github.mergePullRequest({ ...input, expectedHeadOid: prs[0].headRefOid }), /Head changed/);
      assert.equal(calls.filter(a => a.includes('PUT')).length, Number(fallback));
      assert.equal(f.store.readTask(f.task.id)?.status, 'in_review');
      assert.ok(!calls.some(args => args.includes('close') || args.includes('graphql')));
    });
  }

  it('does not finalize a different head even when GitHub reports MERGED', async t => {
    const f = fixture(t);
    f.mockGh(async args => args[1] === 'view' ? JSON.stringify(view) : '');
    const result = await f.github.mergePullRequest({ ...input, expectedHeadOid: 'b'.repeat(40) });
    assert.equal(result.merged, false);
    assert.equal(f.store.readTask(f.task.id)?.status, 'in_review');
  });

  it('confirms the head, closes the issue and reports a successful conditional deletion', async t => {
    const f = fixture(t);
    const calls: string[] = [];
    f.mockGh(async args => {
      calls.push(args.join(' '));
      if (args[0] === 'issue') return 'OPEN';
      if (args[1] === 'view') return JSON.stringify(view);
      if (args[1] === 'graphql') return JSON.stringify({ data: { updateRefs: { clientMutationId: null } } });
      return '';
    });
    const result = await f.github.mergePullRequest({ ...input, expectedHeadOid: view.headRefOid });
    assert.ok(result.merged);
    assert.equal(result.headRefName, view.headRefName);
    assert.equal(result.headSha, view.headRefOid);
    assert.equal(result.issueClosed, true);
    assert.equal(result.remoteBranch.status, 'removed');
    assert.equal(f.store.readTask(f.task.id)?.status, 'done');
    assert.ok(calls.some(c => c.startsWith('issue close 8')));
    assert.ok(!calls.some(c => c.includes('DELETE')));
  });

  it('protects a push between the merged-head read and atomic deletion, without retry or REST fallback', async t => {
    const f = fixture(t);
    let remote = view.headRefOid;
    const newer = 'b'.repeat(40);
    const calls: string[][] = [];
    f.mockGh(async args => {
      calls.push(args);
      if (args[0] === 'pr' && args[1] === 'view') {
        const observed = JSON.stringify({ ...view, headRefOid: remote });
        remote = newer;
        return observed;
      }
      if (args[1] === 'graphql') {
        if (!args.includes('sha=' + remote)) throw new Error('GraphQL: beforeOid mismatch');
        remote = '';
      }
      if (args.includes('DELETE') || args.includes('--delete-branch')) remote = '';
      return '';
    });
    const deps = withPipelineRepo(createDefaultMergePipelineDeps(f), f.root);
    deps.capabilities = () => ({ hasGitRepo: true, hasGitWorktree: true, hasGitHubRemote: true, defaultBranch: null });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'org/one', prNumbers: [7] });
    assert.deepEqual(result.mergedPrs, [7]);
    assert.equal(result.remoteBranches[0].status, 'skipped');
    assert.match(result.remoteBranches[0].reason!, /Conditional deletion/);
    assert.equal(remote, newer);
    const mutations = calls.filter(args => args[1] === 'graphql');
    assert.equal(mutations.length, 1);
    const mutation = mutations[0];
    assert.ok(mutation.includes('repo=R_one'));
    assert.ok(mutation.includes('ref=refs/heads/ws/wrk_one'));
    assert.ok(mutation.includes('sha=' + view.headRefOid));
    assert.match(mutation.join(' '), /updateRefs.*repositoryId: \$repo[\s\S]*name: \$ref, beforeOid: \$sha, afterOid: "0{40}"/);
    assert.doesNotMatch(calls.flat().join(' '), /DELETE|--delete-branch|git\/ref/);
  });

  it('skips deletion when unsupported, missing identity or not requested', async t => {
    const f = fixture(t);
    const calls: string[][] = [];
    let response: unknown = view;
    f.mockGh(async args => {
      calls.push(args);
      if (args[1] === 'view') return JSON.stringify(response);
      if (args[1] === 'graphql') return JSON.stringify({ errors: [{ message: 'unsupported mutation' }] });
      return '';
    });
    for (const [card, deleteBranch] of [
      [view, true], [view, false], [{ ...view, headRepository: null }, true],
      [{ ...view, headRepository: { id: 'R_two', nameWithOwner: 'org/two' } }, true],
      [{ ...view, headRefOid: 'short' }, true],
    ] as const) {
      response = card;
      const result = await f.github.mergePullRequest({ ...input, deleteBranch });
      assert.ok(result.merged);
      assert.equal(result.remoteBranch.status, 'skipped');
      assert.ok(result.remoteBranch.reason);
    }
    assert.equal(calls.filter(args => args[1] === 'graphql').length, 1);
    assert.doesNotMatch(calls.flat().join(' '), /DELETE|--delete-branch/);
  });

  it('rejects a stale PR number before merge and never returns another repository on error', async t => {
    const f = fixture(t);
    const calls: string[] = [];
    f.mockGh(async args => {
      calls.push(args.join(' '));
      if (args.includes('org/two')) throw new Error('offline');
      return '[{"number":7,"title":"one"}]';
    });
    assert.equal((await f.github.listPullRequests()).prs[0].title, 'one');
    f.bind('two');
    await assert.rejects(f.github.listPullRequests(), /offline/);
    await assert.rejects(f.github.mergePullRequest(input), /repository changed/);
    assert.equal(calls.length, 2);
  });

  it('rejects late lists after rebinding and preserves the new cache', async t => {
    const f = fixture(t);
    let finish!: (value: string) => void;
    const slow = new Promise<string>(resolve => { finish = resolve; });
    f.mockGh(async args => args.includes('org/one') ? slow : '[{"number":7,"title":"two"}]');
    const old = f.github.listPullRequests();
    await new Promise(resolve => setImmediate(resolve));
    f.bind('two');
    const fresh = await f.github.listPullRequests();
    finish('[{"number":7,"title":"one"}]');
    await assert.rejects(old, /changed/);
    assert.deepEqual(await f.github.listPullRequests(), fresh);
    assert.equal(fresh.prs[0].title, 'two');
  });

  it('requires every check to explicitly succeed', async t => {
    const f = fixture(t);
    const pass = { conclusion: 'SUCCESS', status: 'COMPLETED' };
    const checks = [
      [], [pass, { state: 'SUCCESS' }], [pass, { conclusion: 'ACTION_REQUIRED' }],
      [{ conclusion: 'CANCELLED' }], [{ status: 'QUEUED' }], [pass, { state: 'FUTURE' }],
      [{}], [{ status: 'IN_PROGRESS', conclusion: 'SUCCESS' }], [{ conclusion: 'NEUTRAL' }],
    ];
    f.mockGh(async () => JSON.stringify(checks.map(statusCheckRollup => ({ statusCheckRollup }))));
    assert.deepEqual((await f.github.listPullRequests()).prs.map(p => p.ciStatus),
      ['none', 'pass', 'fail', 'fail', 'pending', 'pending', 'pending', 'pending', 'pending']);
  });

  it('isolates concurrent owners, falls back to default auth, and stops after two token failures', async t => {
    const f = fixture(t);
    const vars = ['PATH', 'GH_TOKEN', 'GITHUB_TOKEN'];
    const before = vars.map(key => process.env[key]);
    t.after(() => vars.forEach((key, i) => {
      if (before[i] === undefined) delete process.env[key];
      else process.env[key] = before[i];
    }));
    fs.writeFileSync(path.join(f.root, 'gh'), `#!/bin/sh
if [ "$1" = auth ]; then
  [ -z "$GH_TOKEN$GITHUB_TOKEN" ] || exit 1
  case "$4" in
    one|two) echo "mock-$4" ;;
    "") [ ! -f "${f.root}/offline" ] && echo default ;;
    *) exit 1 ;;
  esac
else
  echo "$GH_TOKEN$GITHUB_TOKEN" >> calls
  echo "$GH_TOKEN"
fi
`, { mode: 0o755 });
    process.env.PATH = f.root;
    process.env.GH_TOKEN = 'parent';
    process.env.GITHUB_TOKEN = 'other-parent';
    const run = (owner: string) => (f.github as unknown as {
      runGhOnce(args: string[], owner: string): Promise<string>;
    }).runGhOnce(['pr', 'list'], owner);
    assert.deepEqual(await Promise.all(['one', 'two', 'unknown'].map(run)), ['mock-one', 'mock-two', 'default']);
    fs.writeFileSync(path.join(f.root, 'offline'), '');
    await assert.rejects(run('unknown'), /authentication failed/);
    assert.deepEqual(fs.readFileSync(path.join(f.root, 'calls'), 'utf8').trim().split('\n').sort(),
      ['default', 'mock-one', 'mock-two']);
    assert.equal(process.env.GH_TOKEN, 'parent');
  });
});

function repo(t: TestContext) {
  const f = fixture(t);
  const git = (...args: string[]) => execFileSync('git', ['-C', f.root, ...args], {
    encoding: 'utf8', stdio: 'pipe',
  }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', 'https://github.com/org/one.git');
  fs.writeFileSync(path.join(f.root, '.gitignore'), '.env\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'init');
  const spawn = () => f.runner.spawnWorker({
    taskId: f.task.id, title: 'worker', provider: 'antigravity', prompt: 'test',
  });
  return { ...f, git, spawn };
}

describe('worktree lifecycle', () => {
  it('checks the chosen CLI before creating a branch and refuses fallback on add failure', async t => {
    const f = repo(t);
    t.mock.method(WORKER_ADAPTERS.pi, 'detect', () => ({ available: false }));
    const failed = await f.runner.spawnWorker({ taskId: f.task.id, title: 'pi', provider: 'pi', prompt: 'test' });
    assert.equal(failed.failureReason, 'cli_not_found');
    assert.equal(failed.worktreePath, null);
    assert.deepEqual(fs.readdirSync(f.store.worktreesDir), []);
    assert.equal(f.git('branch', '--list', 'ws/*'), '');
    f.git('branch', 'ws'); // Prevent Git from creating refs/heads/ws/<id>.
    await assert.rejects(f.spawn(), /worktree add/);
    assert.ok(!f.store.listWorkers().some(w => w.status === 'running'));
  });

  it('only releases the exact merged revision and counts real removals across a partial batch', async t => {
    const f = repo(t);
    const first = await f.spawn();
    const sibling = await f.spawn();
    for (const w of [first, sibling]) f.store.saveWorkerMeta({ ...w, status: 'completed' });
    const sha = f.git('rev-parse', first.branchName!);
    const deps = createDefaultMergePipelineDeps(f);
    deps.mergePullRequest = async ({ prNumber }) => ({
      taskId: f.task.id, merged: prNumber === 7, reason: 'queued', headSha: sha,
      headRefName: prNumber === 7 ? first.branchName! : sibling.branchName!,
    });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'org/one', prNumbers: [7, 8] });
    assert.equal(result.ok, false);
    assert.deepEqual(result.mergedPrs, [7]);
    assert.deepEqual(result.cleanedTaskIds, [f.task.id]);
    assert.equal(result.cleanupResults[0].branch.status, 'removed');
    assert.equal(fs.existsSync(first.worktreePath!), false);
    assert.equal(f.git('rev-parse', sibling.branchName!), sha);
    assert.ok(fs.existsSync(sibling.worktreePath!));
  });

  it('does not count skipped, blocked or failed worktrees as cleaned', async t => {
    const f = repo(t);
    const w = await f.spawn();
    const deps = createDefaultMergePipelineDeps(f);
    const head = { headRefName: w.branchName!, headSha: f.git('rev-parse', 'HEAD') };
    deps.mergePullRequest = async ({ prNumber }) => ({
      taskId: f.task.id, merged: true, ...(prNumber === 1 ? {} : head),
    });
    // Avoid any network access after the batch.
    deps.capabilities = () => ({ hasGitRepo: true, hasGitWorktree: true, hasGitHubRemote: false, defaultBranch: null });
    const batch = () => runMergeAndVerifyPipeline(deps, { expectedRepo: 'org/one', prNumbers: [1, 2] });
    const active = await batch();
    assert.deepEqual(active.cleanedTaskIds, []);
    assert.deepEqual(active.cleanupResults.map(r => r.worktree.status), ['skipped', 'blocked']);
    f.store.saveWorkerMeta({ ...w, status: 'completed' });
    fs.renameSync(w.worktreePath!, w.worktreePath + '-missing');
    const missing = await batch();
    assert.deepEqual(missing.cleanedTaskIds, []);
    assert.equal(missing.cleanupResults[1].worktree.status, 'failed');
    assert.equal(missing.cleanupResults[1].branch.status, 'skipped');
    assert.equal(f.git('rev-parse', w.branchName!), head.headSha);
    assert.ok(f.git('worktree', 'list', '--porcelain').includes(w.branchName!));
  });

  it('preserves active, waiting, dirty, ignored, moved and symlinked workers', async t => {
    const f = repo(t);
    const w = await f.spawn();
    const wt = w.worktreePath!;
    const head = { headRefName: w.branchName!, headSha: f.git('rev-parse', 'HEAD') };
    const clean = () => f.runner.cleanupWorktreesForTask(f.task.id, head);
    for (const status of ['running', 'pending', 'waiting', 'interrupted', 'failed'] as const) {
      f.store.saveWorkerMeta({ ...w, status });
      assert.equal(clean().worktree.status, 'blocked');
    }
    f.store.saveWorkerMeta({ ...w, status: 'completed', pid: process.pid });
    assert.equal(clean().worktree.status, 'blocked');
    f.store.saveWorkerMeta({ ...w, status: 'completed' });
    assert.equal(f.runner.cleanupWorktreesForTask(f.task.id, {}).worktree.status, 'skipped');
    for (const file of ['untracked', '.env', '.gitignore']) {
      fs.writeFileSync(path.join(wt, file), 'keep');
      assert.equal(clean().worktree.status, 'blocked');
      assert.equal(fs.readFileSync(path.join(wt, file), 'utf8'), 'keep');
      fs.unlinkSync(path.join(wt, file));
    }
    f.git('-C', wt, 'add', '-u');
    assert.equal(clean().worktree.status, 'blocked');
    f.git('-C', wt, 'commit', '-qm', 'later');
    assert.equal(clean().worktree.status, 'blocked');
    const moved = f.git('rev-parse', w.branchName!);
    head.headSha = moved;
    f.git('worktree', 'lock', wt);
    assert.equal(clean().worktree.status, 'blocked');
    f.git('worktree', 'unlock', wt);
    fs.renameSync(wt, wt + '-other');
    fs.symlinkSync(wt + '-other', wt);
    assert.equal(clean().worktree.status, 'blocked');
    assert.equal(f.git('rev-parse', w.branchName!), moved);
    assert.ok(fs.existsSync(wt));
  });
});
