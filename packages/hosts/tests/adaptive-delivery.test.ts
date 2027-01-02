import './fixtures/npm-environment.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GitHubProjectSync } from '../../core/server/github/github-sync';
import { createSshHostResolver } from '../../core/server/github/remote-url';
import { WorkstreamStore } from '../../core/server/storage';
import type { WorkerRunMeta as ServerWorkerRunMeta, WorkerRole } from '../../core/server/types';
import { WORKER_ADAPTERS } from '../../core/server/workers/adapters';
import { detectWorkspaceCapabilities } from '../../core/server/workers/capabilities';
import {
  createDefaultMergePipelineDeps,
  runMergeAndVerifyPipeline,
} from '../../core/server/workers/merge-pipeline';
import { claimServer, clearServer, hasLiveInterruptedCli } from '../../core/server/workers/worker-owner';
import { lockWorkspaceWriteSlot } from '../../core/server/workers/workspace-write-slot';
import { buildValidatorPrompt, WorkerRunner } from '../../core/server/workers/runner';
import type { WorkerCliAdapter, WorkerStartParams } from '../../core/server/workers/types';
import type { PendingQuestionSet, TaskRecord, WorkerRunMeta, WorkspaceCapabilities } from '../../ui/types';
import { isAcceptanceAnswer, resolveBackendAction, unhandledAnswers } from '../../ui/utils/inbox-actions';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cleanup: string[] = [];
after(() => {
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commitAll(cwd: string, message: string): void {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-q', '-m', message);
}

function initRepo(dir: string, branch: string): void {
  execFileSync('git', ['init', '-q', '-b', branch, dir], { stdio: 'ignore' });
  // Throwaway fixtures must not depend on the machine's signing or hook setup.
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'no-hooks'));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out');
    await sleep(20);
  }
}

describe('detectWorkspaceCapabilities', () => {
  it('reports a plain folder and a missing folder as having no Git', () => {
    const none = { hasGitRepo: false, hasGitWorktree: false, defaultBranch: null, hasGitHubRemote: false };
    const dir = tmpDir('ws-caps-plain-');
    assert.deepEqual(detectWorkspaceCapabilities(dir), none);
    assert.deepEqual(detectWorkspaceCapabilities(path.join(dir, 'nope')), none);
  });

  it('follows git init, the first commit, and a new remote on the same folder', () => {
    const dir = tmpDir('ws-caps-live-');
    initRepo(dir, 'trunk');
    assert.deepEqual(detectWorkspaceCapabilities(dir), {
      hasGitRepo: true,
      hasGitWorktree: false,
      defaultBranch: 'trunk',
      hasGitHubRemote: false,
    });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    commitAll(dir, 'init');
    assert.equal(detectWorkspaceCapabilities(dir).hasGitWorktree, true);
    git(dir, 'remote', 'add', 'origin', 'https://gitlab.com/o/r.git');
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, false);
    git(dir, 'remote', 'add', 'gh', 'git@github.com:o/r.git');
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, true);
    for (const url of ['https://github.com/o/r', 'ssh://git@ssh.github.com:443/o/r.git']) {
      git(dir, 'remote', 'set-url', 'gh', url);
      assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, true, url);
    }
    git(dir, 'remote', 'set-url', 'gh', 'https://example.com/github.com/r.git');
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, false);
  });

  it('uses the same GitHub rules for capability scans and origin inference', async () => {
    const dir = tmpDir('ws-remotes-');
    initRepo(dir, 'main');
    const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: tmpDir('ws-data-') });
    const sync = new GitHubProjectSync(store);
    const resolveHost = createSshHostResolver(() => `
      Host github-work
        HostName github.com
      Host via-443
        HostName ssh.github.com
      Host github-lab
        HostName gitlab.com
      Host conflict
        HostName github.com
      Host conflict
        HostName example.com
    `);
    const repo = { owner: 'Org', repo: 'project.v2' };
    git(dir, 'remote', 'add', 'origin', 'https://gitlab.com/o/r.git');
    for (const [url, expected] of [
      ['git@github.com:Org/project.v2.git', repo],
      ['ssh://git@ssh.github.com:443/Org/project.v2.git', repo],
      ['https://github.com/Org/project.v2', repo],
      ['git@github-work:Org/project.v2.git', repo],
      ['ssh://git@github-work:22/Org/project.v2.git', repo],
      ['ssh://via-443:443/Org/project.v2', repo],
      ['https://github-work/Org/project.v2.git', null],
      ['git@github-unknown:Org/project.v2.git', null],
      ['git@github-lab:Org/project.v2.git', null],
      ['git@conflict:Org/project.v2.git', null],
      ['git@gitlab.com:Org/project.v2.git', null],
      ['git@github.com:Org/r (old)/extra.git', null],
      ['https://github.com/Org/r (fetch)/extra.git', null],
      ['ssh://git@github-work:22/Org/r (push)', null],
      ['https://example.com/github.com/Org/project.v2.git', null],
      ['https://example.com/@github.com/Org/project.v2.git', null],
      ['https://github.com.example.com/Org/project.v2.git', null],
      ['https://gitlab.com/Org/project.v2.git', null],
    ] as const) {
      git(dir, 'remote', 'set-url', 'origin', url);
      assert.equal(detectWorkspaceCapabilities(dir, resolveHost).hasGitHubRemote, expected !== null, url);
      assert.deepEqual(await sync.detectRepo(resolveHost), expected, url);
    }

    // A GitHub remote other than origin enables delivery but cannot supply a default repo.
    git(dir, 'remote', 'add', 'upstream', 'git@github-work:Org/project.v2.git');
    assert.equal(detectWorkspaceCapabilities(dir, resolveHost).hasGitHubRemote, true);
    assert.equal(await sync.detectRepo(resolveHost), null);
    git(dir, 'remote', 'remove', 'origin');
    assert.equal(detectWorkspaceCapabilities(dir, resolveHost).hasGitHubRemote, true);
    assert.equal(await sync.detectRepo(resolveHost), null);
  });

  it('recognizes a partial clone on GitHub even when its push URL points to GitLab', async () => {
    const dir = tmpDir('ws-partial-clone-');
    initRepo(dir, 'main');
    const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: tmpDir('ws-data-') });
    const sync = new GitHubProjectSync(store);
    git(dir, 'remote', 'add', 'origin', 'https://github.com/Org/project.v2.git');
    git(dir, 'remote', 'set-url', '--push', 'origin', 'https://gitlab.com/o/r.git');
    git(dir, 'config', 'remote.origin.promisor', 'true');
    for (const filter of ['blob:none', 'tree:0']) {
      git(dir, 'config', 'remote.origin.partialclonefilter', filter);
      assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, true, filter);
      assert.deepEqual(await sync.detectRepo(), { owner: 'Org', repo: 'project.v2' }, filter);
    }

    git(dir, 'remote', 'set-url', 'origin', 'git@github.com:Org/r (fetch) [blob:none]/extra.git');
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, false);
    assert.equal(await sync.detectRepo(), null);
  });

  it('checks the full fetch and push URLs independently when their paths contain parentheses', async () => {
    const dir = tmpDir('ws-push-url-');
    initRepo(dir, 'main');
    const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: tmpDir('ws-data-') });
    const sync = new GitHubProjectSync(store);
    const valid = 'git@github.com:Org/r.git';
    const invalid = 'git@github.com:Org/r (old)/extra.git';
    git(dir, 'remote', 'add', 'origin', invalid);
    git(dir, 'remote', 'set-url', '--push', 'origin', valid);
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, true);
    assert.equal(await sync.detectRepo(), null);

    git(dir, 'remote', 'set-url', '--push', 'origin', invalid);
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, false);
    assert.equal(await sync.detectRepo(), null);

    git(dir, 'remote', 'set-url', 'origin', valid);
    assert.equal(detectWorkspaceCapabilities(dir).hasGitHubRemote, true);
    assert.deepEqual(await sync.detectRepo(), { owner: 'Org', repo: 'r' });
  });

  it('prefers origin/HEAD, then local main, then master, then the current branch', () => {
    const base = tmpDir('ws-caps-default-');
    const origin = path.join(base, 'origin');
    initRepo(origin, 'develop');
    fs.writeFileSync(path.join(origin, 'a.txt'), 'a\n');
    commitAll(origin, 'init');
    const clone = path.join(base, 'clone');
    execFileSync('git', ['clone', '-q', origin, clone], { stdio: 'ignore' });
    git(clone, 'branch', 'main');
    assert.equal(detectWorkspaceCapabilities(clone).defaultBranch, 'develop');
    // A dangling origin/HEAD is ignored.
    git(clone, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/gone');
    assert.equal(detectWorkspaceCapabilities(clone).defaultBranch, 'main');
    git(clone, 'branch', '-m', 'main', 'master');
    assert.equal(detectWorkspaceCapabilities(clone).defaultBranch, 'master');
    git(clone, 'branch', '-D', 'master');
    assert.equal(detectWorkspaceCapabilities(clone).defaultBranch, 'develop');
  });
});

describe('write lock and delivery instructions', () => {
  // Each launched child takes one step: 'hold' stays alive, 'silent' exits without a handoff.
  const CHILD = `
const fs = require('fs');
process.stdout.write(JSON.stringify({ sessionId: 'sess-1' }) + '\\n');
if (process.env.STEP === 'hold') setInterval(() => {}, 1000);
`;
  let steps: Array<'hold' | 'silent'> = [];
  let launches: string[] = [];
  const pi: WorkerCliAdapter = WORKER_ADAPTERS.pi;
  const saved = { detect: pi.detect, start: pi.buildStartCommand, resume: pi.buildResumeCommand };
  const spec = (params: WorkerStartParams) => ({
    command: process.execPath,
    cwd: params.worktreePath,
    env: { STEP: steps.shift() ?? 'hold' },
    args: ['-e', CHILD],
  });
  const runners: Array<{ runner: WorkerRunner; store: WorkstreamStore }> = [];

  before(() => {
    pi.detect = () => ({
      provider: 'pi',
      label: 'Pi CLI (test stub)',
      binary: 'pi',
      available: true,
      path: process.execPath,
      version: 'test',
      suggestedModels: [],
      supportsResume: true,
      supportsOutputSchema: false,
    });
    pi.buildStartCommand = (params) => {
      launches.push(params.prompt);
      return spec(params);
    };
    pi.buildResumeCommand = (params, _sessionId, message) => {
      launches.push(message);
      return spec(params);
    };
  });

  after(() => {
    for (const { runner, store } of runners) {
      for (const w of store.listWorkers()) runner.interruptWorker(w.workerId);
    }
    pi.detect = saved.detect;
    pi.buildStartCommand = saved.start;
    pi.buildResumeCommand = saved.resume;
  });

  function setup(root: string) {
    steps = [];
    launches = [];
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: tmpDir('ws-data-') });
    const task = store.createTask({ title: 'T' });
    const runner = new WorkerRunner(store);
    runners.push({ runner, store });
    const spawn = (role?: WorkerRole) =>
      runner.spawnWorker({
        taskId: task.id,
        title: role ?? 'default',
        prompt: 'Do the thing.',
        role,
        provider: 'pi',
        model: 'm',
        reasoningEffort: 'low',
      });
    return { store, task, runner, spawn };
  }

  const LOCKED = /writing workers run one at a time/;

  it('serializes writers in a plain folder while research and review stay parallel', async () => {
    const { store, runner, spawn } = setup(tmpDir('ws-lock-'));
    const first = await spawn('implementation');
    const before = store.listWorkers().length;
    for (const role of ['implementation', 'verification', 'default', undefined] as const) {
      await assert.rejects(spawn(role), LOCKED);
    }
    await assert.rejects(spawn(), new RegExp(first.workerId));
    assert.equal(store.listWorkers().length, before);
    const research = await spawn('research');
    const review = await spawn('review');
    assert.equal(research.status, 'running');
    assert.equal(review.status, 'running');
    // Readers never hold the slot.
    runner.interruptWorker(first.workerId);
    const second = await spawn('implementation');
    assert.equal(second.status, 'running');
    // Resuming a stopped writer is a dispatch too; steering the holder is not.
    await assert.rejects(runner.resumeWorker(first.workerId, 'more'), LOCKED);
    steps = ['hold'];
    assert.equal((await runner.resumeWorker(second.workerId, 'steer')).status, 'running');
    runner.interruptWorker(second.workerId);
    assert.equal((await runner.resumeWorker(first.workerId, 'more')).status, 'running');
  });

  it('serializes zero-repo writers across streams and keys direct checkouts by shared directory', async () => {
    const root = tmpDir('ws-multi-lock-');
    const data = tmpDir('ws-multi-lock-data-');
    const storeA = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data });
    storeA.initializeProject('A');
    const second = storeA.createWorkstream({ name: 'B' }).stream;
    const storeB = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: data, workstreamId: second.id });
    const runnerA = new WorkerRunner(storeA);
    const runnerB = new WorkerRunner(storeB);
    runners.push({ runner: runnerA, store: storeA }, { runner: runnerB, store: storeB });
    const taskA = storeA.createTask({ title: 'A task' });
    const taskB = storeB.createTask({ title: 'B task' });
    const spawnA = () => runnerA.spawnWorker({
      taskId: taskA.id, title: 'A writer', prompt: 'Write in A.', role: 'implementation',
      provider: 'pi', model: 'm', reasoningEffort: 'low',
    });
    const spawnB = () => runnerB.spawnWorker({
      taskId: taskB.id, title: 'B writer', prompt: 'Write in B.', role: 'implementation',
      provider: 'pi', model: 'm', reasoningEffort: 'low',
    });
    const first = await spawnA();
    assert.equal(first.status, 'running');
    await assert.rejects(spawnB(), /writing workers run one at a time/);
    const now = new Date().toISOString();
    storeB.saveWorkerMeta({
      workerId: 'wrk_resume_b', taskId: taskB.id, taskSource: 'native', title: 'B resume',
      role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', sessionId: 'sess-1',
      status: 'interrupted', worktreePath: root, orchestratorNotified: false, createdAt: now, updatedAt: now,
    });
    await assert.rejects(runnerB.resumeWorker('wrk_resume_b', 'continue'), /writing workers run one at a time/);
    runnerA.interruptWorker(first.workerId);

    const parent = tmpDir('ws-multi-write-dirs-');
    initRepo(path.join(parent, 'api'), 'main');
    initRepo(path.join(parent, 'web'), 'main');
    const multiStore = new WorkstreamStore({ workspaceRoot: parent, pluginDataDir: tmpDir('ws-multi-write-data-') });
    multiStore.initializeProject('Multi');
    const multiTask = multiStore.createTask({ title: 'Multi task' });
    const multiRunner = new WorkerRunner(multiStore);
    runners.push({ runner: multiRunner, store: multiStore });
    const spawnIn = (targetRepo: string) => multiRunner.spawnWorker({
      taskId: multiTask.id, title: `${targetRepo} writer`, prompt: `Write in ${targetRepo}.`,
      role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', targetRepo,
    });
    const api = await spawnIn('api');
    const web = await spawnIn('web');
    assert.equal(api.status, 'running');
    assert.equal(web.status, 'running');
    await assert.rejects(spawnIn('api'), new RegExp(`writing workers run one at a time.*${api.workerId}`));
  });

  it('recovers a dead task lock and releases it even if a task edit fails', () => {
    const { store, task } = setup(tmpDir('ws-task-lock-'));
    const dir = path.join(store.workstreamDir, 'locks', 'task-' + task.id + '.lock');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '2147483647-dead'), JSON.stringify({ pid: 2147483647, createdAt: Date.now() }));
    const old = { session_id: 'old' };
    store.updateTask(task.id, { status: 'in_review', addLinks: [old], fields: { keep: 'yes', remove: 'yes' } });
    assert.ok(!fs.existsSync(dir));
    const fields = Object.fromEntries(Array.from({ length: 25 }, (_, i) => ['field-' + i, i]));
    assert.throws(() => store.updateTask(task.id, { fields }), /24 keys/);
    assert.ok(!fs.existsSync(dir));
    const next = store.updateTask(task.id, {
      startIfTodo: true, removeLinks: [old], addLinks: [{ session_id: 'new' }], fields: { remove: null },
    });
    assert.equal(next.status, 'in_review');
    assert.deepEqual(next.fields, { keep: 'yes' });
    assert.deepEqual(next.links, [...task.links, { session_id: 'new' }]);
  });

  it('shares the write slot through a symlink workspace alias', async () => {
    const real = tmpDir('ws-real-');
    const alias = path.join(tmpDir('ws-alias-'), 'project');
    fs.symlinkSync(real, alias, 'junction');
    const { store, spawn } = setup(alias);
    const holder = await spawn('implementation');
    store.saveWorkerMeta({ ...holder, worktreePath: real });
    await assert.rejects(spawn('implementation'), LOCKED);
  });

  for (const status of ['completed', 'failed', 'interrupted'] as const) {
    it('ignores an unrelated PID reused after an old ' + status + ' writer', async () => {
      const { store, task, spawn } = setup(tmpDir('ws-pid-reuse-'));
      const old = '2025-01-01T00:00:00Z';
      store.saveWorkerMeta({
        workerId: 'wrk_old', taskId: task.id, title: 'old writer', taskSource: 'native', status,
        role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', worktreePath: store.workspaceRoot,
        archived: status !== 'interrupted', orchestratorNotified: true, pid: process.pid,
        createdAt: old, finishedAt: old, updatedAt: new Date().toISOString(),
      });
      assert.equal((await spawn('implementation')).status, 'running');
    });
  }

  it('lets a new writer start when a reconciled writer lost its owner and its PID was reused', async () => {
    const { store, task, spawn } = setup(tmpDir('ws-reconcile-pid-'));
    const old = '2025-01-01T00:00:00Z';
    const workerId = 'wrk_old';
    store.saveWorkerMeta({
      workerId, taskId: task.id, title: 'old writer', taskSource: 'native', status: 'running',
      role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', worktreePath: store.workspaceRoot,
      orchestratorNotified: false, pid: process.pid, createdAt: old, updatedAt: old,
    }, { preserveUpdatedAt: true });
    const marker = path.join(store.workerRunDir(workerId), 'host.pid');
    fs.writeFileSync(marker, '2147483647');
    // The slot check itself lists and reconciles workers before checking for a draining CLI.
    assert.equal((await spawn('implementation')).status, 'running');
    const recovered = store.requireActiveWorker(workerId);
    assert.equal(recovered.status, 'interrupted');
    assert.equal(recovered.failureReason, 'process_exited_unexpectedly');
    assert.equal(recovered.pid, null);
    assert.equal(fs.existsSync(marker), false);
    // Previously reconciled records can still contain the unrelated PID.
    assert.equal(hasLiveInterruptedCli({ ...recovered, pid: process.pid }), false);
  });

  it('keeps the slot for a tracked child after handoff without relying on its saved PID', async () => {
    const { store, spawn } = setup(tmpDir('ws-tracked-'));
    const child = await spawn('implementation');
    store.saveWorkerMeta({ ...child, status: 'completed', finishedAt: new Date().toISOString(), pid: null });
    clearServer(store.workerRunDir(child.workerId));
    await assert.rejects(spawn('implementation'), LOCKED);
  });

  it('keeps the slot for a recent interrupted CLI or a completed writer with a live owner', async () => {
    const { store, task, spawn } = setup(tmpDir('ws-drain-'));
    const now = new Date().toISOString();
    const writer: ServerWorkerRunMeta = {
      workerId: 'wrk_done', taskId: task.id, title: 'writer', taskSource: 'native', status: 'completed',
      role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', worktreePath: store.workspaceRoot,
      orchestratorNotified: true, createdAt: now, updatedAt: now, finishedAt: now,
    };
    store.saveWorkerMeta({ ...writer, status: 'interrupted', pid: process.pid, finishedAt: null });
    await assert.rejects(spawn(), LOCKED);
    store.saveWorkerMeta(writer);
    const dir = store.workerRunDir(writer.workerId);
    claimServer(dir);
    try {
      await assert.rejects(spawn(), LOCKED);
    } finally {
      clearServer(dir);
    }
    // A completed record alone cannot establish that the live PID is its CLI.
    store.saveWorkerMeta({ ...writer, pid: process.pid });
    assert.equal((await spawn()).status, 'running');
  });

  it('holds the write slot lock only during shared writer registration, reclaiming a dead owner', async () => {
    const root = tmpDir('ws-write-slot-');
    const { store, runner, spawn } = setup(root);
    const slot = path.join(store.workstreamDir, 'locks', 'workspace-write-slot.lock');
    fs.mkdirSync(slot, { recursive: true });
    fs.writeFileSync(path.join(slot, '2147483647-dead'), JSON.stringify({ pid: 2147483647, createdAt: Date.now() }));
    const first = await spawn('implementation');
    assert.ok(!fs.existsSync(slot));
    runner.interruptWorker(first.workerId);
    const unlock = await lockWorkspaceWriteSlot(store.workstreamDir);
    try {
      const research = await spawn('research');
      const review = await spawn('review');
      assert.equal(research.status, 'running');
      assert.equal(review.status, 'running');
      initRepo(root, 'main');
      fs.writeFileSync(path.join(root, 'base.txt'), 'base');
      git(root, 'add', 'base.txt');
      git(root, 'commit', '-m', 'base');
      const isolated = await spawn('implementation');
      assert.ok(isolated.branchName);
      assert.equal(isolated.status, 'running');
      assert.ok(fs.existsSync(slot));
    } finally {
      unlock();
    }
    // An old checkout still shares the root even after the first Git commit.
    const resumed = await runner.resumeWorker(first.workerId, 'continue');
    assert.equal(resumed.status, 'running');
    assert.equal(resumed.worktreePath, root);
    assert.ok(!fs.existsSync(slot));
  });

  it('waits for the write slot lock and observes the metadata published by its holder', async () => {
    const { store, task, spawn } = setup(tmpDir('ws-write-wait-'));
    const unlock = await lockWorkspaceWriteSlot(store.workstreamDir);
    const waiting = spawn('implementation');
    try {
      await new Promise(resolve => setTimeout(resolve, 50));
      assert.equal(store.listWorkers().length, 0);
      const now = new Date().toISOString();
      store.saveWorkerMeta({
        workerId: 'wrk_holder', taskId: task.id, title: 'writer', taskSource: 'native', status: 'running',
        role: 'implementation', provider: 'pi', model: 'm', reasoningEffort: 'low', worktreePath: store.workspaceRoot,
        orchestratorNotified: false, createdAt: now, updatedAt: now,
      });
    } finally {
      unlock();
    }
    await assert.rejects(waiting, LOCKED);
    assert.deepEqual(store.listWorkers().map(w => w.workerId), ['wrk_holder']);
    assert.deepEqual(fs.readdirSync(path.join(store.workstreamDir, 'locks')), []);
  });

  it('releases the write slot after a synchronous CLI launch failure', async () => {
    const { store, spawn } = setup(tmpDir('ws-launch-error-'));
    const start = pi.buildStartCommand;
    pi.buildStartCommand = params => ({ ...spec(params), command: 'bad\0command' });
    try {
      await assert.rejects(spawn('implementation'), /null bytes/);
    } finally {
      pi.buildStartCommand = start;
    }
    assert.equal(store.listWorkers()[0].status, 'failed');
    assert.equal((await spawn('implementation')).status, 'running');
  });

  it('serializes writers in an empty repository and unlocks after the first commit', async () => {
    const root = tmpDir('ws-lock-empty-');
    initRepo(root, 'main');
    const { spawn } = setup(root);
    await spawn();
    await assert.rejects(spawn(), LOCKED);
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    commitAll(root, 'init');
    const next = await spawn();
    assert.equal(next.branchName, `ws/${next.workerId}`);
    assert.equal(next.baseCommit, git(root, 'rev-parse', 'HEAD'));
    assert.equal((await spawn()).status, 'running');
  });

  it('keeps the slot for the whole of an automatic retry', async () => {
    const { store, spawn } = setup(tmpDir('ws-lock-retry-'));
    store.initializeProject();
    store.updateProfiles({ delegationMode: 'balanced' });
    steps = ['silent', 'hold'];
    const first = await spawn();
    await waitFor(() => launches.length === 2);
    const meta = store.readWorkerMeta(first.workerId)!;
    assert.equal(meta.autoRetryCount, 1);
    assert.equal(meta.status, 'running');
    await assert.rejects(spawn(), LOCKED);
  });

  it('writes the delivery instruction that matches the live capabilities', async () => {
    const root = tmpDir('ws-brief-');
    const { runner, spawn } = setup(root);
    const brief = async (role?: WorkerRole) => {
      const meta = await spawn(role);
      runner.interruptWorker(meta.workerId);
      return { meta, text: launches.at(-1)! };
    };

    const plain = (await brief()).text;
    assert.match(plain, /## Delivery\n\nNo Git isolation here: edit files directly/);
    assert.match(plain, /List every file you created or changed/);

    initRepo(root, 'trunk');
    fs.writeFileSync(path.join(root, 'a.txt'), 'a\n');
    commitAll(root, 'init');
    const local = await brief();
    assert.ok(local.text.includes(`local branch \`ws/${local.meta.workerId}\``), local.text);
    assert.ok(local.text.includes('do not push or open a PR'));
    assert.ok(local.text.includes(local.meta.worktreePath!));

    git(root, 'remote', 'add', 'origin', 'git@github.com:o/r.git');
    const remote = await brief();
    assert.ok(remote.text.includes(`branch \`ws/${remote.meta.workerId}\``), remote.text);
    assert.match(remote.text, /push it to GitHub, and open a Pull Request against `trunk`/);

    for (const role of ['research', 'review'] as const) {
      assert.doesNotMatch((await brief(role)).text, /## Delivery/);
    }
  });
});

describe('validator prompt modes', () => {
  const common = { taskId: 'TASK-3', taskTitle: '整理报告', branchName: 'ws/wrk_a', workerSummary: 'report.md' };

  it('diffs against the default branch when worktrees exist', () => {
    const prompt = buildValidatorPrompt({ ...common, hasGitWorktree: true, baseRef: 'develop' });
    assert.ok(prompt.includes('git diff develop...ws/wrk_a'));
    assert.ok(prompt.includes('VERDICT: PASS') && prompt.includes('VERDICT: REJECT'));
  });

  it('reviews the Handoff file list without git diff when there is no worktree', () => {
    const prompt = buildValidatorPrompt({
      ...common,
      hasGitWorktree: false,
      prUrl: 'https://github.com/o/r/pull/1',
      handoffPath: '/p/.workstream/handoffs/wrk_a.json',
      planContent: '验收标准：包含结论',
    });
    assert.doesNotMatch(prompt, /git diff [^`]*\.\.\.|gh pr diff/);
    for (const part of [
      'do not run `git diff`',
      '/p/.workstream/handoffs/wrk_a.json',
      'lists as created or changed',
      'acceptance criteria in plan.md',
      '验收标准：包含结论',
      'report.md',
      'VERDICT: PASS',
      'VERDICT: REJECT',
    ]) {
      assert.ok(prompt.includes(part), part);
    }
  });
});

describe('task delivery without pull requests', () => {
  function fixture(opts: { git?: boolean; verify?: string } = {}) {
    const root = tmpDir('ws-deliver-');
    if (opts.git !== false) initRepo(root, 'master');
    fs.writeFileSync(path.join(root, 'a.txt'), 'base\n');
    fs.writeFileSync(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: opts.verify ?? 'node -e "console.log(\'suite ok\')"' } })
    );
    // createIfMissing also writes .workstream/ to .git/info/exclude.
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: tmpDir('ws-data-') });
    store.ensureLayout();
    if (opts.git !== false) commitAll(root, 'init');
    const task = store.createTask({ title: '整理报告', status: 'in_review' });
    const ghCalls: string[] = [];
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: {
        mergePullRequest: async () => {
          ghCalls.push('merge');
          return { taskId: null };
        },
        syncTask: async () => {
          ghCalls.push('sync');
        },
      } as never,
    });

    /** A finished worker; with `files`, it gets its own worktree and branch. */
    const worker = (
      id: string,
      files: Record<string, string> = {},
      patch: Partial<ServerWorkerRunMeta> = {},
      commit = true
    ) => {
      let worktreePath = root;
      let branchName: string | null = null;
      let baseCommit: string | null = null;
      if (opts.git !== false) {
        worktreePath = path.join(store.worktreesDir, id);
        branchName = `ws/${id}`;
        baseCommit = git(root, 'rev-parse', 'HEAD');
        git(root, 'worktree', 'add', '-q', '-b', branchName, worktreePath, 'HEAD');
      }
      for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(worktreePath, name), content);
      }
      if (commit && opts.git !== false && Object.keys(files).length > 0) commitAll(worktreePath, `work ${id}`);
      store.saveWorkerMeta({
        workerId: id,
        taskId: task.id,
        taskSource: task.taskSource,
        title: id,
        role: 'implementation',
        provider: 'codex',
        model: 'm',
        reasoningEffort: 'low',
        status: 'completed',
        worktreePath,
        branchName,
        baseCommit,
        orchestratorNotified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        ...patch,
      });
      return { worktreePath, branchName };
    };
    const status = () => store.readTask(task.id)!.status;
    const branches = () => git(root, 'branch', '--format=%(refname:short)').split('\n').sort();
    return { root, store, task, deps, worker, status, branches, ghCalls };
  }

  it('squash-merges the local branch into a non-main default branch, verifies, and marks done', async () => {
    const f = fixture();
    f.worker('wrk_failed', { 'junk.txt': 'x\n' }, { status: 'failed', createdAt: '2026-01-01T00:00:00.000Z' });
    const first = f.worker('wrk_1', { 'one.txt': '1\n' }, { createdAt: '2026-01-02T00:00:00.000Z' });
    f.worker('wrk_review', {}, { role: 'review' });
    git(f.root, 'checkout', '-q', '-b', 'elsewhere');

    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, action: 'local_merge' });
    assert.equal(result.error, null);
    assert.equal(result.ok, true);
    assert.equal(result.mode, 'local_merge');
    assert.equal(result.baseBranch, 'master');
    assert.deepEqual(result.mergedBranches, ['ws/wrk_1']);
    assert.equal(git(f.root, 'symbolic-ref', '--short', 'HEAD'), 'master');
    assert.deepEqual(git(f.root, 'log', '--format=%s', '-2').split('\n'), [`整理报告 (${f.task.id})`, 'init']);
    assert.ok(fs.existsSync(path.join(f.root, 'one.txt')));
    assert.ok(!fs.existsSync(path.join(f.root, 'junk.txt')));
    assert.deepEqual(result.verifyResults, [{ command: 'npm run test', exitCode: 0, summary: 'suite ok' }]);
    assert.equal(f.status(), 'done');
    // Only the delivered branch is gone, including when a sibling has no commits.
    assert.deepEqual(f.branches(), ['elsewhere', 'master', 'ws/wrk_failed', 'ws/wrk_review']);
    assert.ok(!fs.existsSync(first.worktreePath));
    assert.ok(fs.existsSync(path.join(f.store.worktreesDir, 'wrk_failed')));
    assert.deepEqual(f.ghCalls, []);
    assert.match(f.store.getLedger().current, /本地 squash 合并到 master/);
  });

  it('never merges a rejected attempt together with its redo', async () => {
    const f = fixture();
    f.worker('wrk_rejected', { 'bad.txt': 'rejected\n' }, { createdAt: '2026-01-01T00:00:00.000Z' });
    f.worker('wrk_redo', { 'good.txt': 'redo\n' }, { createdAt: '2026-01-02T00:00:00.000Z' });
    const head = git(f.root, 'rev-parse', 'master');

    const unclear = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, action: 'local_merge' });
    assert.equal(unclear.ok, false);
    assert.match(unclear.error!, /More than one worker branch.*ws\/wrk_redo.*ws\/wrk_rejected/);
    assert.equal(git(f.root, 'rev-parse', 'master'), head);
    assert.equal(f.status(), 'in_review');

    const unknown = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, workerId: 'wrk_nope' });
    assert.match(unknown.error!, /wrk_nope is not a completed writing worker/);
    assert.equal(git(f.root, 'rev-parse', 'master'), head);

    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, workerId: 'wrk_redo' });
    assert.equal(result.ok, true, result.error ?? '');
    assert.deepEqual(result.mergedBranches, ['ws/wrk_redo']);
    assert.ok(fs.existsSync(path.join(f.root, 'good.txt')));
    assert.ok(!fs.existsSync(path.join(f.root, 'bad.txt')));
    assert.deepEqual(f.branches(), ['master', 'ws/wrk_rejected']);
    assert.equal(f.status(), 'done');
  });

  it('does not fall back to an older branch when a newer attempt produced nothing mergeable', async () => {
    const older = { createdAt: '2026-01-01T00:00:00.000Z' };
    const newer = { createdAt: '2026-01-02T00:00:00.000Z' };
    const attempts: Array<[string, Record<string, string>, Partial<ServerWorkerRunMeta>, boolean, RegExp]> = [
      ['redo failed', {}, { status: 'failed' }, true, /wrk_redo is a newer attempt/],
      ['redo changed nothing', {}, {}, true, /wrk_redo is a newer attempt/],
      ['redo left work uncommitted', { 'good.txt': 'redo\n' }, {}, false, /More than one worker branch/],
    ];
    for (const [name, files, patch, commit, reason] of attempts) {
      const f = fixture();
      f.worker('wrk_rejected', { 'bad.txt': 'rejected\n' }, older);
      f.worker('wrk_redo', files, { ...newer, ...patch }, commit);
      const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id });
      assert.equal(result.ok, false, name);
      assert.match(result.error!, reason, name);
      assert.ok(!fs.existsSync(path.join(f.root, 'bad.txt')), name);
    }

    // A later verification pass that changes nothing does not supersede the implementation.
    const f = fixture();
    f.worker('wrk_1', { 'one.txt': '1\n' }, older);
    f.worker('wrk_check', {}, { ...newer, role: 'verification' });
    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id });
    assert.deepEqual(result.mergedBranches, ['ws/wrk_1'], result.error ?? '');
  });

  it('does not mark the task done when verification fails', async () => {
    const f = fixture({ verify: 'node -e "process.exit(3)"' });
    f.worker('wrk_1', { 'one.txt': '1\n' });
    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id });
    assert.equal(result.ok, false);
    assert.match(result.error!, /Merged into master, but verification failed: npm run test/);
    assert.equal(f.status(), 'in_review');
    assert.ok(fs.existsSync(path.join(f.root, 'one.txt')));
  });

  it('undoes a conflicting squash and leaves the branch for the worker to fix', async () => {
    const f = fixture();
    f.worker('wrk_1', { 'a.txt': 'worker\n' });
    fs.writeFileSync(path.join(f.root, 'a.txt'), 'master\n');
    commitAll(f.root, 'diverge');
    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id });
    assert.equal(result.ok, false);
    assert.match(result.error!, /git merge --squash ws\/wrk_1 failed/);
    assert.equal(git(f.root, 'status', '--porcelain'), '');
    assert.equal(fs.readFileSync(path.join(f.root, 'a.txt'), 'utf8'), 'master\n');
    assert.equal(f.status(), 'in_review');
    assert.deepEqual(f.branches(), ['master', 'ws/wrk_1']);
  });

  it('refuses to merge when work would be lost or unrelated changes would come along', async () => {
    const refuses = async (f: ReturnType<typeof fixture>, reason: RegExp) => {
      const head = git(f.root, 'rev-parse', 'master');
      const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id });
      assert.equal(result.ok, false);
      assert.match(result.error!, reason);
      assert.equal(git(f.root, 'rev-parse', 'master'), head);
      assert.equal(f.status(), 'in_review');
    };

    const uncommitted = fixture();
    const wt = uncommitted.worker('wrk_1', { 'one.txt': '1\n' }, {}, false).worktreePath;
    await refuses(uncommitted, /uncommitted changes in its worktree/);
    assert.ok(fs.existsSync(path.join(wt, 'one.txt')));

    const dirtyRoot = fixture();
    dirtyRoot.worker('wrk_1', { 'one.txt': '1\n' });
    fs.writeFileSync(path.join(dirtyRoot.root, 'a.txt'), 'local edit\n');
    await refuses(dirtyRoot, /workspace has uncommitted changes/);
    assert.equal(fs.readFileSync(path.join(dirtyRoot.root, 'a.txt'), 'utf8'), 'local edit\n');

    const forked = fixture();
    git(forked.root, 'checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(forked.root, 'feature.txt'), 'f\n');
    commitAll(forked.root, 'feature work');
    forked.worker('wrk_1', { 'one.txt': '1\n' });
    await refuses(forked, /forked from a commit that is not on master/);

    const empty = fixture();
    empty.worker('wrk_1');
    await refuses(empty, /No committed changes/);

    const running = fixture();
    running.worker('wrk_1', { 'one.txt': '1\n' });
    running.worker('wrk_2', {}, { status: 'running' });
    await refuses(running, /wrk_2 is still running/);

    const github = fixture();
    github.worker('wrk_1', { 'one.txt': '1\n' });
    git(github.root, 'remote', 'add', 'origin', 'git@github.com:o/r.git');
    await refuses(github, /GitHub remote/);
  });

  it('accepts a task in a plain folder without merging', async () => {
    const f = fixture({ git: false });
    f.worker('wrk_1', { 'report.md': '# done\n' });
    const stale = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, action: 'local_merge' });
    assert.match(stale.error!, /Git state of the workspace changed/);
    assert.equal(f.status(), 'in_review');

    const result = await runMergeAndVerifyPipeline(f.deps, { taskId: f.task.id, action: 'accept' });
    assert.equal(result.ok, true, result.error ?? '');
    assert.equal(result.mode, 'accept');
    assert.equal(result.headCommit, null);
    assert.deepEqual(result.verifyResults, []);
    assert.equal(f.status(), 'done');
    assert.equal(f.store.readWorkerMeta('wrk_1')!.archived, true);
    assert.match(f.store.getLedger().current, /已验收并标记完成/);
    assert.deepEqual(f.ghCalls, []);
  });

  it('fast-forwards the detected default branch in the pull request path', async () => {
    const base = tmpDir('ws-pr-');
    const origin = path.join(base, 'origin');
    initRepo(origin, 'develop');
    fs.writeFileSync(path.join(origin, 'a.txt'), 'a\n');
    commitAll(origin, 'init');
    const work = path.join(base, 'work');
    execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' });
    execFileSync('git', ['-C', work, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { stdio: 'ignore' });
    execFileSync('git', ['-C', work, 'config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git'], { stdio: 'ignore' });
    fs.writeFileSync(path.join(origin, 'merged.txt'), 'merged\n');
    commitAll(origin, 'merged PR');
    const store = new WorkstreamStore({ workspaceRoot: work, pluginDataDir: tmpDir('ws-data-') });
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true, taskId: null }) } as never,
    });
    deps.workspaceRepositories = () => [{
      targetRepo: 'work',
      workspaceRoot: work,
      githubRepo: 'o/r',
      name: 'work',
      path: '.',
    }];
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(result.ok, true, result.error ?? '');
    assert.equal(result.baseBranch, 'develop');
    assert.ok(fs.existsSync(path.join(work, 'merged.txt')));
    assert.match(store.getLedger().current, /develop is at/);
  });
});

describe('Inbox routing', () => {
  const NO_GIT: WorkspaceCapabilities = {
    hasGitRepo: false,
    hasGitWorktree: false,
    defaultBranch: null,
    hasGitHubRemote: false,
  };
  const LOCAL: WorkspaceCapabilities = { ...NO_GIT, hasGitRepo: true, hasGitWorktree: true, defaultBranch: 'main' };
  const REMOTE: WorkspaceCapabilities = { ...LOCAL, hasGitHubRemote: true };

  const task = (patch: Partial<TaskRecord> = {}) =>
    ({ id: 'TASK-1', title: 't', status: 'in_review', links: [], ...patch }) as unknown as TaskRecord;
  const worker = (patch: Partial<WorkerRunMeta> = {}) =>
    ({ workerId: 'w', taskId: 'TASK-1', role: 'implementation', status: 'completed', branchName: 'ws/w', ...patch }) as WorkerRunMeta;

  function route(
    answer: string,
    capabilities: WorkspaceCapabilities | undefined,
    opts: { task?: Partial<TaskRecord>; workers?: WorkerRunMeta[]; taskId?: string | null; question?: string } = {}
  ) {
    const question = opts.question ?? 'Ship it?';
    const set = {
      id: 'q',
      taskId: opts.taskId === undefined ? 'TASK-1' : opts.taskId,
      questions: [{ header: 'h', question, context: 'c', options: [answer] }],
    } as unknown as PendingQuestionSet;
    return resolveBackendAction(set, [{ header: 'h', question, answer }], {
      tasks: [task(opts.task)],
      workers: opts.workers ?? [worker()],
      capabilities,
    });
  }

  it('local-merges only on wording that is about delivering the branch', () => {
    const merge = { kind: 'local_merge', taskId: 'TASK-1' };
    for (const yes of [
      '合并',
      'Merge (Recommended)',
      '合并 (推荐)',
      '同意合并',
      '验收通过并合并',
      '合并到 main (Recommended)',
      '合并分支',
      '合并 TASK-1',
      'Merge it',
      'Approve and merge',
      'LGTM, squash merge into main',
      'Merge the worker branch',
    ]) {
      assert.deepEqual(route(yes, LOCAL), merge, yes);
    }
    for (const no of [
      '合并章节',
      '合并成一个',
      '合并到一起',
      '合并这两节',
      '合并任务',
      'Merge them into one helper',
      'Merge the two helpers',
      'Fix the bug, then merge',
      'Then merge',
      '修完 bug 然后合并',
      '先修 bug，合并',
    ]) {
      assert.equal(route(no, LOCAL), null, no);
    }
  });

  it('takes a bare "merge" only from a question that asks about delivery', () => {
    for (const question of ['是否接受这次交付？', '是否合并？', 'TASK-1 已完成，是否合并到 main？', 'Merge?']) {
      assert.ok(route('合并', LOCAL, { question }), question);
    }
    for (const question of [
      '这两个函数重复了，怎么处理？',
      '第 2 节和第 3 节要合并吗？',
      'Should we merge the two helpers?',
      'These helpers are duplicated. Merge?',
      '两个 if 分支重复，怎么处理？',
    ]) {
      assert.equal(route('合并', LOCAL, { question }), null, question);
      assert.equal(route('Merge it', LOCAL, { question }), null, question);
    }
  });

  it('takes a bare "merge" from a question that is only about delivery', () => {
    for (const question of [
      '这两条验收标准重复了，怎么处理？',
      '验收标准要合并吗？',
      '交付说明和发布说明重复了，怎么处理？',
      'The two delivery sections overlap. What should we do?',
    ]) {
      assert.equal(route('合并', LOCAL, { question }), null, question);
    }
  });

  it('carries the worker branch the approved answer names', () => {
    const workers = [
      worker({ workerId: 'wrk_redo', branchName: 'ws/wrk_redo' }),
      worker({ workerId: 'wrk_rejected', branchName: 'ws/wrk_rejected' }),
    ];
    const redo = { kind: 'local_merge', taskId: 'TASK-1', workerId: 'wrk_redo' };
    assert.deepEqual(route('合并 ws/wrk_redo', LOCAL, { workers }), redo);
    assert.deepEqual(route('Merge wrk_redo (Recommended)', LOCAL, { workers }), redo);
    assert.equal(route('合并 ws/wrk_other', LOCAL, { workers }), null);
    // Without a named branch the server decides whether the target is unambiguous.
    assert.deepEqual(route('合并', LOCAL, { workers }), { kind: 'local_merge', taskId: 'TASK-1' });
  });

  it('never takes the merge target from the question', () => {
    const workers = [
      worker({ workerId: 'wrk_2', branchName: 'ws/wrk_2' }),
      worker({ workerId: 'wrk_1', branchName: 'ws/wrk_1' }),
    ];
    // The only branch mentioned is the rejected one.
    for (const question of ['ws/wrk_1 审查 REJECT，重做版已 PASS，如何交付？', 'wrk_1 REJECT，是否合并？']) {
      assert.deepEqual(
        route('合并到 main', LOCAL, { workers, question }),
        { kind: 'local_merge', taskId: 'TASK-1' },
        question
      );
    }
  });

  it('still forwards merge wording about other things to the Orchestrator', () => {
    const questions = ['是否合并到 main？', '第 2 节和第 3 节怎么处理？'].map((question) => ({
      header: 'h',
      question,
      context: 'c',
      options: [],
    }));
    const set = { id: 'q', taskId: 'TASK-1', questions } as unknown as PendingQuestionSet;
    const answers = [
      { header: 'h', question: questions[0].question, answer: '合并' },
      { header: 'h', question: questions[1].question, answer: '合并章节' },
    ];
    const context = { tasks: [task()], workers: [worker()], capabilities: LOCAL };
    const action = resolveBackendAction(set, answers, context)!;
    assert.equal(action.kind, 'local_merge');
    assert.deepEqual(unhandledAnswers(action, set, answers, LOCAL), [answers[1]]);
  });

  it('recognizes explicit acceptance only', () => {
    for (const yes of [
      '验收通过 (Recommended)',
      '确认完成',
      '标记为完成',
      '驗收通過',
      'Accept',
      'Accept and mark done (Recommended)',
      'Accept the deliverable',
      'Mark as done',
      'Sign off',
    ]) {
      assert.equal(isAcceptanceAnswer(yes), true, yes);
    }
    for (const no of [
      '验收不通过',
      '暂不验收',
      '修改后验收通过',
      '没有完成',
      '批准方案',
      'Approve the plan',
      'Accept the proposed plan',
      'Do not mark it done',
      "Don't accept",
      'Accept after fixing the typo',
      'Not done',
    ]) {
      assert.equal(isAcceptanceAnswer(no), false, no);
    }
  });

  it('routes by capability', () => {
    assert.deepEqual(route('验收通过', NO_GIT), { kind: 'accept', taskId: 'TASK-1' });
    assert.deepEqual(route('合并 (Recommended)', LOCAL), { kind: 'local_merge', taskId: 'TASK-1' });
    assert.equal(route('合并', NO_GIT), null);
    assert.equal(route('验收通过', LOCAL), null);
    assert.equal(route('合并', REMOTE), null);
    assert.equal(route('合并', undefined), null);
    assert.equal(route('Merge PR #4', REMOTE), null);
    assert.deepEqual(route('Merge PR #4', { ...REMOTE, githubOrigin: 'o/r' }, {
      question: 'Merge https://github.com/o/r/pull/4?',
    }), { kind: 'pr', prNumbers: [4], expectedRepo: 'o/r' });
  });

  it('leaves anything unclear to the Orchestrator', () => {
    assert.equal(route('验收通过', NO_GIT, { taskId: null }), null);
    assert.equal(route('验收通过', NO_GIT, { task: { status: 'in_progress' } }), null);
    // A mutable task link alone cannot establish what an old approval card meant.
    assert.equal(route('合并', LOCAL, { task: { links: [{ pr_url: 'https://github.com/o/r/pull/1' }] } }), null);
    assert.equal(route('验收通过', NO_GIT, { task: { links: [{ pr_url: 'https://github.com/o/r/pull/1' }] } }), null);
    assert.equal(route('合并', LOCAL, { workers: [worker({ branchName: null })] }), null);
    assert.equal(route('合并', LOCAL, { workers: [worker({ role: 'research' })] }), null);
    assert.equal(route('合并', LOCAL, { workers: [worker(), worker({ workerId: 'x', status: 'running' })] }), null);
    assert.equal(route('只合并文档部分', LOCAL), null);
    assert.equal(route('合并 TASK-2', LOCAL), null);
    assert.equal(route('暂不合并', LOCAL), null);
  });
});

describe('MCP server wiring', () => {
  it('reports capabilities, switches validator mode, gates writers, and accepts over MCP', async () => {
    const root = tmpDir('ws-mcp-');
    const dataDir = tmpDir('ws-data-');
    const client = new Client({ name: 'adaptive-test', version: '0.0.0' }, { capabilities: {} });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', import.meta.resolve('tsx'), path.join(repoRoot, '../core/server', 'index.ts')],
        cwd: root,
        stderr: 'pipe',
        env: {
          ...(process.env as Record<string, string>),
          WORKSTREAM_DATA_DIR: dataDir,
          PLUGIN_DATA: dataDir,
        },
      })
    );
    try {
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await client.callTool({ name, arguments: { workspaceRoot: root, ...args } });
        return {
          isError: res.isError === true,
          text: (res.content as Array<{ text?: string }>).map((c) => c.text).join(' '),
          data: res.structuredContent as Record<string, any>,
        };
      };
      await call('open_workstream');
      await call('create_task', { title: '整理报告' });
      const spawn = { taskId: 'TASK-1', title: 'w', prompt: 'Write the report file.', provider: 'antigravity' };
      const first = (await call('spawn_worker', spawn)).data.worker;
      const second = await call('spawn_worker', spawn);
      assert.equal(second.isError, true);
      assert.match(second.text, /writing workers run one at a time/);

      const submitted = await call('submit_handoff', {
        workerId: first.workerId,
        taskId: 'TASK-1',
        successState: 'success',
        returnToOrchestrator: true,
        handoff: {
          whatWasImplemented: 'Created report.md with the findings and the summary table.',
          whatWasLeftUndone: '',
          verification: { commandsRun: [] },
          discoveredIssues: [],
          salientSummary: 'report.md written',
        },
      });
      assert.equal(submitted.isError, false, submitted.text);

      await call('app_update_worker_profile', {
        roleOverrides: { review: { provider: 'antigravity', model: 'm', reasoningEffort: 'low' } },
      });
      const validator = async (prUrl?: string) => {
        const res = await call('spawn_validator', { taskId: 'TASK-1', workerId: first.workerId, prUrl });
        return res.data.worker.nativeSubagentBrief as string;
      };
      const plain = await validator();
      assert.match(plain, /do not run `git diff`/);
      assert.ok(plain.includes(path.join('.workstream', 'handoffs', `${first.workerId}.json`)));
      assert.equal((await call('app_get_snapshot')).data.capabilities.hasGitWorktree, false);

      const accepted = await call('app_merge_and_verify', { taskId: 'TASK-1', action: 'accept' });
      assert.equal(accepted.data.ok, true, accepted.text);
      assert.match(accepted.text, /Accepted TASK-1/);
      const snapshot = (await call('app_get_snapshot')).data;
      assert.equal(snapshot.tasks[0].status, 'done');

      initRepo(root, 'develop');
      fs.writeFileSync(path.join(root, '.gitignore'), '.workstream/\n');
      commitAll(root, 'init');
      assert.equal((await call('app_get_snapshot')).data.capabilities.defaultBranch, 'develop');
      // The implementer ran before Git existed, so there is no branch to diff.
      assert.match(await validator(), /No branch or PR was recorded/);
      const prUrl = ' https://example.org/project/pull/1 ';
      assert.ok((await validator(prUrl)).includes(`- Pull request: ${prUrl} (diff:`));

      const unnamed = await call('app_merge_and_verify', {
        taskId: 'TASK-1',
        action: 'local_merge',
        workerId: 'wrk_nope',
      });
      assert.match(unnamed.data.error, /wrk_nope is not a completed writing worker/);
    } finally {
      await client.close();
    }
  });

  it('keeps the mode reminders free of source-code and PR-only wording', () => {
    const hook = fs.readFileSync(path.join(repoRoot, 'hooks', 'track-workspace.mjs'), 'utf8');
    const messages = hook.slice(hook.indexOf('const MODE_MESSAGES'), hook.indexOf('function isActiveOrchestrator'));
    assert.doesNotMatch(messages, /source-code|every PR|multi-file PRs|code research/i);
  });
});
