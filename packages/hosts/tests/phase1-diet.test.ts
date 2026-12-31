import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { GitHubProjectSync } from '../../core/server/github/github-sync.js';
import { WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { WorkerRunMeta } from '../../core/server/types.js';
import { mergePromptWithPlan, selectWorkersForListing, WorkerRunner } from '../../core/server/workers/runner.js';

const repoRoot = path.resolve(import.meta.dirname, '..');
const watchScript = path.join(repoRoot, 'scripts', 'watch-worker.mjs');

async function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-diet-')));
  try {
    await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeMeta(workerId: string, patch: Partial<WorkerRunMeta> = {}): WorkerRunMeta {
  return {
    workerId,
    taskId: 'TASK-1',
    taskSource: 'native',
    title: workerId,
    role: 'default',
    provider: 'codex',
    model: 'm',
    reasoningEffort: 'high',
    status: 'completed',
    orchestratorNotified: true,
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...patch,
  };
}

function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '']);
  assert.equal(child.status, 0);
  return child.pid;
}

describe('mergePromptWithPlan', () => {
  it('appends the plan under its heading', () => {
    assert.equal(
      mergePromptWithPlan('Do it.', '\n# Plan\nstep 1\n'),
      'Do it.\n\n## Task Plan (plan.md)\n\n# Plan\nstep 1'
    );
  });

  it('returns the prompt unchanged for an empty plan', () => {
    for (const plan of [null, undefined, '', '  \n\t ']) {
      assert.equal(mergePromptWithPlan('Do it.', plan), 'Do it.');
    }
  });

  it('does not append twice', () => {
    const once = mergePromptWithPlan('Do it.', 'step 1');
    assert.equal(mergePromptWithPlan(once, 'step 1'), once);
  });

  it('truncates at maxChars (default 12000) without splitting a surrogate pair', () => {
    const long = mergePromptWithPlan('p', 'a'.repeat(12001));
    assert.ok(long.endsWith(`\n\n${'a'.repeat(12000)}\n...(plan.md truncated)`));
    assert.ok(mergePromptWithPlan('p', 'ab😀cd', 3).endsWith('\n\nab\n...(plan.md truncated)'));
  });
});

describe('selectWorkersForListing', () => {
  const workers = [
    makeMeta('wrk_old', { archived: true }),
    makeMeta('wrk_live'),
    makeMeta('wrk_running', { archived: true, status: 'running' }),
    makeMeta('wrk_pending', { archived: true, status: 'pending' }),
    makeMeta('wrk_waiting', { archived: true, status: 'waiting' }),
    makeMeta('wrk_unacked', { archived: true, orchestratorNotified: false }),
  ];
  const ids = (list: WorkerRunMeta[]) => list.map((w) => w.workerId);

  it('hides only archived, acknowledged, inactive workers by default', () => {
    assert.deepEqual(ids(selectWorkersForListing(workers)), ids(workers).slice(1));
  });

  it('returns everything with includeArchived', () => {
    assert.deepEqual(ids(selectWorkersForListing(workers, { includeArchived: true })), ids(workers));
  });

  it('matches workerId exactly, even when archived', () => {
    assert.deepEqual(ids(selectWorkersForListing(workers, { workerId: 'wrk_old' })), ['wrk_old']);
    assert.deepEqual(selectWorkersForListing(workers, { workerId: 'wrk_ol' }), []);
  });
});

describe('WorkerRunner plan inlining and worktree cleanup', () => {
  async function closeAfterAcknowledgement(
    t: TestContext,
    replacement: 'unchanged' | 'partial' | 'changed details',
    successState: 'success' | 'failure' = 'success'
  ) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-submit-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
    const task = store.createTask({ title: 'early handoff' });
    const runner = new WorkerRunner(store);
    t.mock.method(WORKER_ADAPTERS.pi, 'detect', () => ({ provider: 'pi', available: true, suggestedModels: [] }));
    // A CLI can overwrite the MCP record with its final bare JSON payload.
    const script = `
      const fs = require('node:fs');
      const file = process.argv[1];
      const timeout = setTimeout(() => process.exit(1), 5000);
      const timer = setInterval(() => {
        if (!fs.existsSync(file + '.ready')) return;
        clearInterval(timer);
        clearTimeout(timeout);
        const { workerId, taskId, timestamp, ...payload } = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (process.argv[2] === 'partial') {
          payload.successState = 'partial';
          payload.handoff.salientSummary = 'Further work needed.';
        }
        if (process.argv[2] === 'changed details') payload.handoff.whatWasLeftUndone = 'Check the final build.';
        fs.writeFileSync(file, JSON.stringify(payload));
        console.log(JSON.stringify({type: 'session', id: 'late-session'}));
        if (payload.successState === 'failure') process.exitCode = 1;
      }, 10);
    `;
    t.mock.method(WORKER_ADAPTERS.pi, 'buildStartCommand', ({ handoffOutputPath }: { handoffOutputPath: string }) => ({
      command: process.execPath, cwd: dir, args: ['-e', script, handoffOutputPath, replacement],
    }));
    const worker = await runner.spawnWorker({
      taskId: task.id, title: 'research', prompt: 'Research this task.', provider: 'pi', role: 'research',
    });
    // submit_handoff can finish and be acknowledged before the CLI closes.
    const { workerId } = worker;
    const { file } = runner.submitHandoff({
      workerId, taskId: task.id, timestamp: new Date().toISOString(), successState, returnToOrchestrator: false,
      handoff: {
        whatWasImplemented: 'Completed research and delivered the result before the CLI stopped.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [], salientSummary: 'Ready for implementation.',
      },
    });
    const ack = store.ackTerminalWorker(workerId);
    assert.equal(ack.orchestratorNotified, true);
    fs.writeFileSync(file + '.ready', '');
    while (runner.isWorkerProcessRunning(workerId)) await new Promise(resolve => setTimeout(resolve, 10));
    const closed = store.requireActiveWorker(workerId);
    assert.equal(closed.exitCode, successState === 'failure' ? 1 : 0);
    assert.equal(closed.sessionId, 'late-session');
    const record = store.readActiveSourceView().handoffs[workerId];
    assert.equal(record?.workerId, workerId);
    assert.equal(record.taskId, task.id);
    return { ack, closed, record, task: store.readTask(task.id)! };
  }

  it('keeps a submitted handoff acknowledged through late CLI activity and close', async (t) => {
    const { ack, closed, record } = await closeAfterAcknowledgement(t, 'unchanged');
    assert.equal(closed.orchestratorNotified, true);
    assert.equal(closed.failureReason, null);
    assert.equal(closed.finishedAt, ack.finishedAt);
    assert.equal(closed.updatedAt, ack.updatedAt);
    assert.equal(record.timestamp, ack.finishedAt);
  });

  it('records process_error when a submitted failure exits without retry', async (t) => {
    const { ack, closed } = await closeAfterAcknowledgement(t, 'unchanged', 'failure');
    assert.equal(closed.status, 'failed');
    assert.equal(closed.failureReason, 'process_error');
    assert.equal(closed.orchestratorNotified, true);
    assert.equal(closed.updatedAt, ack.updatedAt);
  });

  it('surfaces a partial CLI result replacing an acknowledged success', async (t) => {
    const { closed, record, task } = await closeAfterAcknowledgement(t, 'partial');
    assert.equal(record.successState, 'partial');
    assert.equal(closed.status, 'completed');
    assert.equal(closed.orchestratorNotified, false);
    assert.equal(closed.latestActivity, 'Further work needed.');
    assert.equal(task.status, 'in_review');
  });

  it('requires fresh acknowledgement when only handoff details change', async (t) => {
    const { closed, record } = await closeAfterAcknowledgement(t, 'changed details');
    assert.equal(record.successState, 'success');
    assert.equal(record.handoff.whatWasLeftUndone, 'Check the final build.');
    assert.equal(closed.orchestratorNotified, false);
  });

  it('inlines plan.md into the worker brief unless includePlan is false', async () => {
    await withTempDir(async (dir) => {
      const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
      const task = store.createTask({ title: 'T' });
      fs.writeFileSync(store.taskPlanPath(task.id), 'UNIQUE-PLAN-LINE\n', 'utf8');
      const runner = new WorkerRunner(store);
      const base = { taskId: task.id, title: 'w', prompt: 'Implement the thing.', provider: 'antigravity' as const };

      const withPlan = await runner.spawnWorker(base);
      assert.match(withPlan.nativeSubagentBrief ?? '', /## Task Plan \(plan\.md\)\n\nUNIQUE-PLAN-LINE/);

      // Without Git only one writing worker may run at a time.
      runner.interruptWorker(withPlan.workerId);
      const without = await runner.spawnWorker({ ...base, includePlan: false });
      assert.doesNotMatch(without.nativeSubagentBrief ?? '', /UNIQUE-PLAN-LINE/);
    });
  });

  it('removes only finished ws/ worktrees of the given task', async () => {
    await withTempDir((dir) => {
      const git = (...args: string[]) =>
        execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      git('init', '-q', '-b', 'main');
      // An empty tree commit gives HEAD without depending on the machine's git identity.
      const tree = git('hash-object', '-t', 'tree', '-w', '/dev/null').trim();
      const commit = execFileSync('git', ['-C', dir, 'commit-tree', tree, '-m', 'init'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'test',
          GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'test@example.invalid',
          GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || 'test',
          GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || 'test@example.invalid',
        },
      }).trim();
      git('update-ref', 'refs/heads/main', commit);

      const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
      const addWorker = (workerId: string, patch: Partial<WorkerRunMeta> = {}) => {
        const wtPath = path.join(store.worktreesDir, workerId);
        git('worktree', 'add', '-q', '-b', `ws/${workerId}`, wtPath, 'HEAD');
        store.saveWorkerMeta(makeMeta(workerId, { worktreePath: wtPath, branchName: `ws/${workerId}`, ...patch }));
        return wtPath;
      };
      const done = addWorker('wrk_done');
      const running = addWorker('wrk_running', { status: 'running' });
      const pending = addWorker('wrk_pending', { status: 'pending' });
      const other = addWorker('wrk_other', { taskId: 'TASK-2' });
      store.saveWorkerMeta(makeMeta('wrk_main', { worktreePath: dir, branchName: 'main' }));

      const result = new WorkerRunner(store).cleanupWorktreesForTask('TASK-1', { headRefName: 'ws/wrk_done', headSha: commit });

      assert.equal(result.worktree.status, 'removed', JSON.stringify(result));
      assert.equal(result.branch.status, 'removed');
      assert.equal(git('rev-parse', result.recoveryRef!).trim(), commit);
      assert.equal(fs.existsSync(done), false);
      for (const kept of [running, pending, other, dir]) assert.equal(fs.existsSync(kept), true);
      const branches = git('branch', '--format=%(refname:short)').trim().split('\n').sort();
      assert.deepEqual(branches, ['main', 'ws/wrk_other', 'ws/wrk_pending', 'ws/wrk_running']);
    });
  });
});

describe('mergePullRequest REST fallback', () => {
  type Handler = (args: string[]) => string;

  async function merge(handler: Handler): Promise<{ calls: string[]; merged: boolean }> {
    const calls: string[] = [];
    let merged = false;
    await withTempDir(async (dir) => {
      const store = new WorkstreamStore({ workspaceRoot: dir, pluginDataDir: path.join(dir, 'data') });
      store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'o', repo: 'r' } });
      const sync = new GitHubProjectSync(store);
      (sync as unknown as { runGh: (args: string[]) => Promise<string> }).runGh = async (args) => {
        calls.push(args.join(' '));
        return handler(args);
      };
      merged = (await sync.mergePullRequest({ prNumber: 7, expectedRepo: 'o/r' })).merged;
    });
    return { calls, merged };
  }

  const fail = (stderr: string): never => {
    throw Object.assign(new Error('Command failed: gh pr merge 7'), { stderr });
  };
  const head = (isCrossRepository: boolean) => JSON.stringify({
    state: 'MERGED', headRefName: 'feat', headRefOid: 'f'.repeat(40), isCrossRepository,
    headRepository: { id: 'R_1', nameWithOwner: 'o/r' },
  });
  const put = 'api -X PUT repos/o/r/pulls/7/merge -f merge_method=squash';

  it('uses REST for merge after a GraphQL EOF but still requires a conditional ref mutation', async () => {
    const { calls, merged } = await merge((args) => {
      if (args[1] === 'merge') fail('Post "https://api.github.com/graphql": EOF');
      if (args[1] === 'view') return head(false);
      if (args[1] === 'graphql') return JSON.stringify({ data: { updateRefs: { clientMutationId: null } } });
      return '{}';
    });
    assert.equal(merged, true);
    assert.ok(calls.includes(put));
    assert.ok(calls.some(c => c.includes('updateRefs') && c.includes('ref=refs/heads/feat')));
    assert.doesNotMatch(calls.join(' '), /DELETE|--delete-branch/);
  });

  it('skips the PUT when gh already merged, and never deletes a fork head in the base repo', async () => {
    const { calls } = await merge((args) => {
      if (args[1] === 'merge') fail('unexpected EOF');
      if (args[1] === 'repos/o/r/pulls/7') return 'true';
      if (args[1] === 'view') return head(true);
      return '{}';
    });
    assert.equal(calls.includes(put), false);
    assert.doesNotMatch(calls.join(' '), /DELETE|--delete-branch|updateRefs/);
  });

  it('rethrows definitive HTTP errors without touching REST', async () => {
    for (const status of [404, 405, 409, 422]) {
      await assert.rejects(merge((args) => (args[1] === 'merge' ? fail(`GraphQL: nope (HTTP ${status})`) : '{}')));
    }
  });

  it('surfaces the REST error when the PR is still unmerged', async () => {
    await assert.rejects(
      merge((args) => {
        if (args[1] === 'merge') fail('GraphQL: Something went wrong');
        if (args[2] === 'PUT') fail('gh: Pull Request is not mergeable (HTTP 405)');
        return args.at(-1) === '.merged' ? 'false' : head(false);
      }),
      (err: Error & { stderr?: string }) => /HTTP 405/.test(err.stderr ?? '')
    );
  });
});

describe('watch-worker orphan detection', () => {
  function writeMeta(workspace: string, workerId: string, pid: number | null): string {
    const runDir = path.join(workspace, '.workstream', 'runs', workerId);
    fs.mkdirSync(runDir, { recursive: true });
    const file = path.join(runDir, 'meta.json');
    fs.writeFileSync(file, JSON.stringify(makeMeta(workerId, { status: 'running', pid })), 'utf8');
    return file;
  }

  function watch(workspace: string, args: string[]): Promise<{ code: number | null; stdout: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [watchScript, ...args, '--workspace', workspace, '--interval-ms', '50'], {
        stdio: ['ignore', 'pipe', 'inherit'],
        timeout: 10000,
      });
      let stdout = '';
      child.stdout.on('data', (d) => (stdout += d.toString()));
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stdout }));
    });
  }

  it('exits 3 with orphan_dead for a running worker whose pid is gone, leaving meta.json alone', async () => {
    await withTempDir(async (dir) => {
      const file = writeMeta(dir, 'wrk_dead', deadPid());
      const before = fs.readFileSync(file, 'utf8');
      const res = await watch(dir, ['wrk_dead', '--timeout-sec', '30']);
      assert.equal(res.code, 3);
      assert.match(res.stdout, /^STATUS=orphan_dead$/m);
      assert.match(res.stdout, /^FAILURE_REASON=process_exited_unexpectedly$/m);
      assert.equal(fs.readFileSync(file, 'utf8'), before);
    });
  });

  it('exits 3 for a wave containing an orphan', async () => {
    await withTempDir(async (dir) => {
      writeMeta(dir, 'wrk_alive', process.pid);
      writeMeta(dir, 'wrk_dead', deadPid());
      const res = await watch(dir, ['wrk_alive', 'wrk_dead', '--timeout-sec', '30']);
      assert.equal(res.code, 3);
      assert.match(res.stdout, /^WAVE_REASON=orphan_dead$/m);
      assert.match(res.stdout, /^WAVE_FAILED=1$/m);
      assert.match(res.stdout, /^WAVE_RUNNING=1$/m);
      assert.match(res.stdout, /WORKER_ID=wrk_dead\nTASK_ID=TASK-1\nSTATUS=orphan_dead\nFAILURE_REASON=process_exited_unexpectedly/);
    });
  });

  it('keeps the timeout exit code for live or unknown pids', async () => {
    await withTempDir(async (dir) => {
      for (const [workerId, pid] of [['wrk_alive', process.pid], ['wrk_nopid', null]] as const) {
        writeMeta(dir, workerId, pid);
        const res = await watch(dir, [workerId, '--timeout-sec', '0.4']);
        assert.equal(res.code, 2);
        assert.match(res.stdout, /^STATUS=running$/m);
      }
    });
  });
});
