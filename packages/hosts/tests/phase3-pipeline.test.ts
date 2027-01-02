import './fixtures/npm-environment.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { DelegationMode, WorkerFailureReason, WorkerRunMeta } from '../../core/server/types.js';
import { HANDOFF_EXAMPLE, WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import {
  createDefaultMergePipelineDeps,
  detectLockfileInstallCommand,
  runMergeAndVerifyPipeline,
  type CommandResult,
  type MergePipelineDeps,
} from '../../core/server/workers/merge-pipeline.js';
import {
  buildValidatorPrompt,
  getAutoRetryLimit,
  parseValidatorVerdict,
  shouldAutoRetryWorker,
  shouldDeferFailureInSubmitHandoff,
  WorkerRunner,
} from '../../core/server/workers/runner.js';
import type { WorkerCliAdapter, WorkerStartParams } from '../../core/server/workers/types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await sleep(25);
  }
  throw new Error('waitFor timed out');
}

const tmpDirs: string[] = [];
function tmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function workerMeta(patch: Partial<WorkerRunMeta> = {}): WorkerRunMeta {
  return {
    workerId: 'wrk_test',
    taskId: 'TASK-1',
    taskSource: 'native',
    title: 't',
    role: 'implementation',
    provider: 'codex',
    model: 'm',
    reasoningEffort: 'low',
    status: 'running',
    orchestratorNotified: false,
    createdAt: '',
    updatedAt: '',
    ...patch,
  };
}

describe('auto-retry policy', () => {
  it('maps delegation mode to a retry limit', () => {
    assert.equal(getAutoRetryLimit(undefined), 0);
    assert.equal(getAutoRetryLimit('default'), 0);
    assert.equal(getAutoRetryLimit('balanced'), 1);
    assert.equal(getAutoRetryLimit('extreme'), 2);
  });

  it('retries only mechanical failures of eligible workers, up to the limit', () => {
    const mechanical: WorkerFailureReason[] = ['worker_exited_without_handoff', 'invalid_handoff', 'process_error'];
    for (const reason of mechanical) {
      assert.equal(shouldAutoRetryWorker(workerMeta(), reason, 'balanced'), true, reason);
      assert.equal(shouldAutoRetryWorker(workerMeta(), reason, 'extreme'), true, reason);
      assert.equal(shouldAutoRetryWorker(workerMeta(), reason, 'default'), false, reason);
      assert.equal(shouldAutoRetryWorker(workerMeta(), reason, undefined), false, reason);
    }
    for (const reason of ['cli_not_found', 'interrupted', null] as const) {
      assert.equal(shouldAutoRetryWorker(workerMeta(), reason, 'extreme'), false, String(reason));
    }
    for (const patch of [{ role: 'review' }, { provider: 'antigravity' }, { directUserTurn: true }] as const) {
      assert.equal(shouldAutoRetryWorker(workerMeta(patch), 'process_error', 'extreme'), false, JSON.stringify(patch));
    }
    for (const role of ['default', 'research', 'verification'] as const) {
      assert.equal(shouldAutoRetryWorker(workerMeta({ role }), 'process_error', 'balanced'), true, role);
    }
    assert.equal(shouldAutoRetryWorker(workerMeta({ autoRetryCount: 1 }), 'process_error', 'balanced'), false);
    assert.equal(shouldAutoRetryWorker(workerMeta({ autoRetryCount: 1 }), 'process_error', 'extreme'), true);
    assert.equal(shouldAutoRetryWorker(workerMeta({ autoRetryCount: 2 }), 'process_error', 'extreme'), false);
  });
});

describe('shouldDeferFailureInSubmitHandoff', () => {
  const defer = shouldDeferFailureInSubmitHandoff;

  it('defers a running failure while the mode still has a retry left', () => {
    assert.equal(defer(workerMeta({ autoRetryCount: 0 }), 'failure', true, 'balanced'), true);
    assert.equal(defer(workerMeta({ autoRetryCount: 0 }), 'failure', true, 'extreme'), true);
    assert.equal(defer(workerMeta({ autoRetryCount: 1 }), 'failure', true, 'extreme'), true);
  });

  it('records the result immediately otherwise', () => {
    assert.equal(defer(workerMeta(), 'failure', true, 'default'), false);
    assert.equal(defer(workerMeta(), 'failure', true, undefined), false);
    assert.equal(defer(workerMeta({ autoRetryCount: 1 }), 'failure', true, 'balanced'), false);
    assert.equal(defer(workerMeta({ autoRetryCount: 2 }), 'failure', true, 'extreme'), false);
    assert.equal(defer(workerMeta(), 'failure', false, 'extreme'), false);
    assert.equal(defer(workerMeta(), 'success', true, 'extreme'), false);
    assert.equal(defer(workerMeta(), 'partial', true, 'extreme'), false);
    for (const patch of [{ role: 'review' }, { provider: 'antigravity' }, { directUserTurn: true }] as const) {
      assert.equal(defer(workerMeta(patch), 'failure', true, 'extreme'), false, JSON.stringify(patch));
    }
    assert.equal(defer(null, 'failure', true, 'extreme'), false);
  });
});

describe('WorkerRunner auto-retry', () => {
  // Each launched child consumes one step.
  type Step = 'silent' | 'crash' | 'success' | 'failure';
  const CHILD = `
const fs = require('fs');
const step = process.env.STEP;
if (process.env.SESSION) process.stdout.write(JSON.stringify({ sessionId: process.env.SESSION }) + '\\n');
if (step === 'success' || step === 'failure') {
  fs.writeFileSync(process.env.OUT, JSON.stringify({ successState: step, returnToOrchestrator: true, handoff: {
    whatWasImplemented: 'x'.repeat(60), whatWasLeftUndone: '', verification: { commandsRun: [] },
    discoveredIssues: [], salientSummary: 'attempt ended with ' + step } }));
}
process.exitCode = step === 'crash' ? 3 : 0;
`;

  let steps: Step[] = [];
  let sessionId = 'sess-1';
  let launches: Array<{ kind: 'start' | 'resume'; prompt: string }> = [];
  let available = true;
  const pi: WorkerCliAdapter = WORKER_ADAPTERS.pi;
  const saved = { detect: pi.detect, start: pi.buildStartCommand, resume: pi.buildResumeCommand };

  const spec = (params: WorkerStartParams) => ({
    command: process.execPath,
    cwd: params.worktreePath,
    env: { STEP: steps.shift() ?? 'silent', SESSION: sessionId, OUT: params.handoffOutputPath },
    args: ['-e', CHILD],
  });

  before(() => {
    pi.detect = () => ({
      provider: 'pi',
      label: 'Pi CLI (test stub)',
      binary: 'pi',
      available,
      path: process.execPath,
      version: 'test',
      suggestedModels: [],
      supportsResume: true,
      supportsOutputSchema: false,
    });
    pi.buildStartCommand = (params) => {
      launches.push({ kind: 'start', prompt: params.prompt });
      return spec(params);
    };
    pi.buildResumeCommand = (params, _sessionId, message) => {
      launches.push({ kind: 'resume', prompt: message });
      return spec(params);
    };
  });

  after(() => {
    pi.detect = saved.detect;
    pi.buildStartCommand = saved.start;
    pi.buildResumeCommand = saved.resume;
  });

  async function runWorker(mode: DelegationMode, plan: Step[], opts: {
    session?: string;
    onFirstExit?: (store: WorkstreamStore, worker: WorkerRunMeta) => void;
  } = {}) {
    steps = [...plan];
    sessionId = opts.session ?? 'sess-1';
    launches = [];
    available = true;
    const root = tmpDir('ws-retry-');
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(root, 'plugin-data') });
    store.initializeProject();
    store.updateProfiles({ delegationMode: mode });
    const task = store.createTask({ title: 'retry target' });
    const runner = new WorkerRunner(store);
    const statuses: string[] = [];
    const spawned = await runner.spawnWorker({
      taskId: task.id,
      title: 'retry',
      prompt: 'ORIGINAL TASK BRIEF',
      provider: 'pi',
      model: 'test-model',
      reasoningEffort: 'low',
      onStatusChange: (m) => {
        statuses.push(m.status);
        if (m.status === 'running') {
          const current = store.listWorkers().find(w => w.workerId === m.workerId)!;
          assert.equal(current.status, 'running');
          assert.equal(current.pid, null);
          assert.equal(fs.readFileSync(path.join(store.workerRunDir(m.workerId), 'host.pid'), 'utf8'), 'server:' + process.pid);
        }
      },
    });
    opts.onFirstExit?.(store, spawned);
    const read = () => store.readWorkerMeta(spawned.workerId)!;
    await waitFor(() => !runner.isWorkerProcessRunning(spawned.workerId) && read().status !== 'running');
    return { store, task, read, statuses, workerId: spawned.workerId };
  }

  it('balanced: resumes the same session once and never reports failed in between', async () => {
    const run = await runWorker('balanced', ['silent', 'success']);
    assert.equal(run.read().status, 'completed');
    assert.equal(run.read().autoRetryCount, 1);
    assert.deepEqual(launches.map((l) => l.kind), ['start', 'resume']);
    assert.match(launches[1].prompt, /Automatic retry 1\/1.*worker_exited_without_handoff/);
    assert.ok(launches[1].prompt.includes(HANDOFF_EXAMPLE));
    assert.ok(!run.statuses.includes('failed'), run.statuses.join(','));
    const events = run.store.readWorkerLogs(run.workerId, 500).map((l) => JSON.parse(l));
    const retry = events.find((e) => e.type === 'auto_retry');
    assert.deepEqual(
      [retry.attempt, retry.limit, retry.reason],
      [1, 1, 'worker_exited_without_handoff']
    );
    assert.equal(events.find((e) => e.type === 'orchestrator_rework')?.host, 'antigravity');
    assert.ok(!events.some((e) => e.type === 'orchestrator_steer'));
  });

  it('balanced: retries a failure submitted by another runner sharing the store', async () => {
    const run = await runWorker('balanced', ['silent', 'success'], {
      onFirstExit(store, { workerId, taskId }) {
        const other = new WorkerRunner(store);
        assert.equal(other.isWorkerProcessRunning(workerId), false);
        const { deferFailure } = other.submitHandoff({
          workerId, taskId, timestamp: new Date().toISOString(), successState: 'failure', returnToOrchestrator: true,
          handoff: {
            whatWasImplemented: 'The first attempt failed before the worker process could finish.',
            whatWasLeftUndone: 'Retry the task.', verification: { commandsRun: [] }, discoveredIssues: [],
            salientSummary: 'First attempt failed.',
          },
        });
        assert.equal(deferFailure, false);
        assert.equal(store.requireActiveWorker(workerId).status, 'failed');
      },
    });
    assert.equal(run.read().autoRetryCount, 1);
    assert.deepEqual(launches.map(l => l.kind), ['start', 'resume']);
    assert.equal(run.read().submittedHandoffDigest, undefined);
    assert.equal(run.read().status, 'completed');
    assert.equal(run.read().orchestratorNotified, false);
    assert.equal(run.store.readHandoff(run.workerId)?.successState, 'success');
  });

  it('extreme: retries failure handoffs twice, then fails with the last handoff', async () => {
    const run = await runWorker('extreme', ['failure', 'failure', 'failure']);
    assert.equal(run.read().status, 'failed');
    assert.equal(run.read().autoRetryCount, 2);
    assert.equal(launches.length, 3);
    assert.equal(run.store.readHandoff(run.workerId)?.successState, 'failure');
    assert.equal(run.store.readTask(run.task.id)?.status, 'in_review');
    for (const attempt of [1, 2]) {
      assert.ok(fs.existsSync(path.join(run.store.workerRunDir(run.workerId), `handoff-attempt-${attempt}.json`)));
    }
  });

  it('does not reuse a failed attempt handoff as the retry result', async () => {
    const run = await runWorker('balanced', ['failure', 'silent']);
    assert.equal(run.read().status, 'failed');
    assert.equal(run.read().failureReason, 'worker_exited_without_handoff');
    assert.equal(run.store.readHandoff(run.workerId), null);
  });

  it('default: does not retry', async () => {
    const run = await runWorker('default', ['crash']);
    assert.equal(run.read().status, 'failed');
    assert.equal(run.read().failureReason, 'process_error');
    assert.equal(launches.length, 1);
  });

  it('restarts with the original brief when there is no session to resume', async () => {
    const run = await runWorker('balanced', ['crash', 'success'], { session: '' });
    assert.equal(run.read().status, 'completed');
    assert.deepEqual(launches.map((l) => l.kind), ['start', 'start']);
    assert.ok(launches[1].prompt.includes(HANDOFF_EXAMPLE));
    assert.match(launches[1].prompt, /ORIGINAL TASK BRIEF/);
  });

  it('preserves earlier attempt archives and rolls back both outputs on retry spawn failure', async (t) => {
    let retryPrompt = '';
    t.mock.method(pi, 'buildResumeCommand', (params: WorkerStartParams, _session: string, prompt: string) => {
      const dir = path.dirname(params.lastMessagePath);
      retryPrompt = prompt;
      return { command: path.join(dir, 'missing-cli'), cwd: dir, args: [] };
    });
    const start = pi.buildStartCommand;
    t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
      fs.writeFileSync(path.join(path.dirname(params.lastMessagePath), 'handoff-attempt-1.json'), 'earlier attempt');
      fs.writeFileSync(params.lastMessagePath, 'failed last message');
      return start(params);
    });
    const run = await runWorker('balanced', ['failure']);
    const dir = run.store.workerRunDir(run.workerId);
    assert.equal(run.read().status, 'failed');
    assert.equal(run.store.readHandoff(run.workerId)?.successState, 'failure');
    assert.match(retryPrompt, /handoff-attempt-1-[\w-]+\.json/);
    assert.equal(fs.readFileSync(path.join(dir, 'handoff-attempt-1.json'), 'utf8'), 'earlier attempt');
    assert.equal(fs.readFileSync(path.join(dir, 'last-message.txt'), 'utf8'), 'failed last message');
  });

  it('marks the worker failed and keeps the handoff when the retry cannot start', async () => {
    const run = await runWorker('balanced', ['failure'], {
      onFirstExit: () => {
        available = false;
      },
    });
    assert.equal(run.read().status, 'failed');
    assert.equal(run.read().failureReason, 'cli_not_found');
    assert.equal(run.store.readHandoff(run.workerId)?.successState, 'failure');
    assert.equal(run.statuses.at(-1), 'failed');
  });
});

describe('validator prompt and verdict', () => {
  it('includes the review contract, diff targets, summary, and plan', () => {
    const prompt = buildValidatorPrompt({
      taskId: 'TASK-7',
      taskTitle: '实现功能',
      branchName: 'ws/wrk_abc',
      prUrl: 'https://github.com/o/r/pull/7',
      planContent: '验收标准：全部通过',
      workerSummary: '实现完成',
    });
    for (const part of [
      'TASK-7',
      '实现功能',
      'git diff HEAD...ws/wrk_abc',
      'https://github.com/o/r/pull/7',
      '验收标准：全部通过',
      '实现完成',
      'Read-only',
      'regression risk',
      'test evidence',
      'VERDICT: PASS',
      'VERDICT: REJECT',
      "'partial'",
    ]) {
      assert.ok(prompt.includes(part), part);
    }
    assert.match(buildValidatorPrompt({ taskId: 'TASK-7', taskTitle: 't' }), /No branch or PR was recorded/);
  });

  it('parses explicit verdicts with up to three summary lines', () => {
    assert.deepEqual(parseValidatorVerdict('VERDICT: PASS\n- a\n- b\n- c\n- d', 'failure'), {
      verdict: 'PASS',
      summary: '- a\n- b\n- c',
    });
    assert.deepEqual(parseValidatorVerdict('**VERDICT:** REJECT — missing tests', 'success'), {
      verdict: 'REJECT',
      summary: 'missing tests',
    });
    assert.equal(parseValidatorVerdict('Notes\n\nverdict：pass').verdict, 'PASS');
  });

  it('falls back to successState, failing closed', () => {
    assert.equal(parseValidatorVerdict('looks good', 'success').verdict, 'PASS');
    assert.equal(parseValidatorVerdict('looks good', 'partial').verdict, 'REJECT');
    assert.equal(parseValidatorVerdict('looks good', 'failure').verdict, 'REJECT');
    assert.deepEqual(parseValidatorVerdict(null), { verdict: 'REJECT', summary: '' });
  });
});

describe('runMergeAndVerifyPipeline', () => {
  const ok = (stdout = 'done'): CommandResult => ({ exitCode: 0, stdout, stderr: '' });

  function stubDeps(
    opts: {
      files?: string[];
      command?: (line: string, seen: number) => CommandResult | undefined;
      failMerge?: number;
      tasks?: Record<number, string>;
    } = {}
  ) {
    const calls: string[] = [];
    const seen = new Map<string, number>();
    const files = new Set(opts.files ?? ['package.json', 'pnpm-lock.yaml']);
    const repoRoot = tmpDir('ws-pipeline-repo-');
    execFileSync('git', ['-C', repoRoot, 'init', '-q'], { stdio: 'ignore' });
    execFileSync('git', ['-C', repoRoot, 'remote', 'add', 'origin', 'https://github.com/o/r.git'], { stdio: 'ignore' });
    const deps: MergePipelineDeps = {
      workspaceRoot: repoRoot,
      answerQuestionSet: (id) => {
        calls.push(`answer ${id}`);
      },
      mergePullRequest: async ({ prNumber, method, deleteBranch }) => {
        calls.push(`merge ${prNumber} ${method} ${deleteBranch}`);
        if (opts.failMerge === prNumber) throw new Error('not mergeable');
        return { merged: true, headRefName: `ws/wrk_${prNumber}`, headSha: 'a'.repeat(40), taskId: opts.tasks?.[prNumber] ?? `TASK-${prNumber}` };
      },
      cleanupWorktreesForTask: (taskId) => {
        calls.push(`cleanup ${taskId}`);
        return { taskId, worktree: { status: 'removed' }, branch: { status: 'removed' } };
      },
      capabilities: () => ({
        hasGitRepo: true,
        hasGitWorktree: true,
        defaultBranch: 'main',
        hasGitHubRemote: true,
      }),
      workspaceRepositories: () => [{
        targetRepo: 'r',
        workspaceRoot: repoRoot,
        githubRepo: 'o/r',
        name: 'r',
        path: '.',
      }],
      readTask: () => null,
      listWorkers: () => [],
      completeTask: async () => {},
      runCommand: async (command, args, { cwd, timeoutMs }) => {
        const line = [command, ...args].join(' ');
        assert.equal(cwd, repoRoot);
        assert.equal(timeoutMs, 180_000);
        calls.push(line);
        const n = (seen.get(line) ?? 0) + 1;
        seen.set(line, n);
        return opts.command?.(line, n) ?? ok(line.startsWith('git rev-parse') ? 'abc1234\n' : 'done');
      },
      readFile: () => JSON.stringify({ scripts: { test: 't', build: 'b', typecheck: 'c', lint: 'l' } }),
      fileExists: (p) => files.has(path.basename(p)),
      postThreadUpdate: ({ text }) => {
        calls.push(`thread ${text}`);
      },
      updateLedger: ({ current }) => {
        calls.push(`ledger ${current}`);
      },
    };
    return { deps, calls };
  }

  it('records answers, merges in order, verifies, and reports', async () => {
    const { deps, calls } = stubDeps();
    const result = await runMergeAndVerifyPipeline(deps, {
      expectedRepo: 'o/r', prNumbers: [12, 11],
      questionSetId: 'q_1',
      answers: [{ header: 'h', question: 'q', answer: 'merge' }],
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.mergedPrs, [12, 11]);
    assert.deepEqual(result.cleanedTaskIds, ['TASK-12', 'TASK-11']);
    assert.equal(result.headCommit, 'abc1234');
    assert.equal(result.needsPluginReload, false);
    assert.deepEqual(
      result.verifyResults.map((r) => r.command),
      ['pnpm run typecheck', 'pnpm run build', 'pnpm run test']
    );
    assert.deepEqual(calls.slice(0, 12), [
      'answer q_1',
      'merge 12 squash true',
      'cleanup TASK-12',
      'merge 11 squash true',
      'cleanup TASK-11',
      'git checkout main',
      'git rev-parse HEAD',
      'git pull --ff-only origin main',
      'git rev-parse --short HEAD',
      'pnpm run typecheck',
      'pnpm run build',
      'pnpm run test',
    ]);
    assert.match(calls[12], /^thread Merged PR #12, #11; main is at abc1234\.[\s\S]*`TASK-12` `TASK-11`/);
    assert.match(calls[13], /^ledger Merged PR/);
  });

  it('picks a frozen install only for a changed lockfile that exists', () => {
    const pnpm = { command: 'pnpm', args: ['install', '--frozen-lockfile'] };
    const npm = { command: 'npm', args: ['ci'] };
    const both = { hasPnpmLock: true, hasPackageLock: true };
    assert.deepEqual(detectLockfileInstallCommand(['package-lock.json', ' pnpm-lock.yaml\r', ''], both), pnpm);
    assert.deepEqual(detectLockfileInstallCommand(['package-lock.json'], both), npm);
    assert.deepEqual(
      detectLockfileInstallCommand(['pnpm-lock.yaml', 'package-lock.json'], {
        hasPnpmLock: false,
        hasPackageLock: true,
      }),
      npm
    );
    assert.equal(detectLockfileInstallCommand(['package.json', 'docs/pnpm-lock.yaml'], both), null);
    assert.equal(
      detectLockfileInstallCommand(['pnpm-lock.yaml', 'package-lock.json'], {
        hasPnpmLock: false,
        hasPackageLock: false,
      }),
      null
    );
  });

  // A pull that moves HEAD, so the pipeline diffs the old commit against the new one.
  const pulled = (changed: string, install?: CommandResult) => (line: string) => {
    if (line === 'git rev-parse HEAD') return ok('0ld0000000000000\n');
    if (line.startsWith('git diff')) return ok(changed);
    if (line === 'pnpm install --frozen-lockfile' || line === 'npm ci') return install;
    return undefined;
  };

  it('installs with pnpm before verifying when the pull changed pnpm-lock.yaml', async () => {
    const { deps, calls } = stubDeps({ command: pulled('src/a.ts\npnpm-lock.yaml\n') });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(result.ok, true);
    assert.equal(result.verifyResults[0].command, 'pnpm install --frozen-lockfile');
    const diff = calls.indexOf('git diff --name-only 0ld0000000000000 HEAD');
    assert.deepEqual(calls.slice(diff + 1, diff + 3), ['pnpm install --frozen-lockfile', 'pnpm run typecheck']);
  });

  it('installs with npm ci when only package-lock.json applies', async () => {
    const { deps } = stubDeps({
      files: ['package.json', 'package-lock.json'],
      command: pulled('package-lock.json\n'),
    });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(result.ok, true);
    assert.deepEqual(
      result.verifyResults.slice(0, 2).map((r) => r.command),
      ['npm ci', 'npm run typecheck']
    );
  });

  it('skips the install when no lockfile changed or git cannot tell', async () => {
    const diffFails: CommandResult = { exitCode: 128, stdout: 'pnpm-lock.yaml', stderr: 'bad revision' };
    const commands = [
      pulled('src/a.ts\n'),
      (line: string) => (line.startsWith('git diff') ? diffFails : pulled('')(line)),
      (line: string) => (line === 'git rev-parse HEAD' ? diffFails : undefined),
    ];
    for (const command of commands) {
      const { deps, calls } = stubDeps({ command });
      const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
      assert.equal(result.ok, true);
      assert.ok(!calls.some((c) => c.startsWith('pnpm install') || c === 'npm ci'), calls.join('\n'));
      assert.equal(result.verifyResults.length, 3);
    }
  });

  it('stops before verifying and reporting when the install fails', async () => {
    const { deps, calls } = stubDeps({
      command: pulled('pnpm-lock.yaml\n', { exitCode: 1, stdout: 'ERR_PNPM_OUTDATED_LOCKFILE', stderr: '' }),
    });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(result.ok, false);
    assert.match(result.error!, /pnpm install --frozen-lockfile failed with exit code 1/);
    assert.match(result.verifyResults[0].summary, /ERR_PNPM_OUTDATED_LOCKFILE/);
    assert.equal(result.verifyResults.length, 1);
    assert.ok(!calls.some((c) => c.startsWith('pnpm run') || c.startsWith('thread') || c.startsWith('ledger')));
  });

  it('flags a plugin reload only when both manifest files exist, and uses npm without a pnpm lock', async () => {
    const both = stubDeps({ files: ['package.json', 'plugin.json', 'mcp_config.json'] });
    const result = await runMergeAndVerifyPipeline(both.deps, { expectedRepo: 'o/r', prNumbers: [1], method: 'rebase', deleteBranch: false });
    assert.equal(result.needsPluginReload, true);
    assert.equal(result.verifyResults[0].command, 'npm run typecheck');
    assert.equal(both.calls[0], 'merge 1 rebase false');

    const one = stubDeps({ files: ['plugin.json'] });
    const partial = await runMergeAndVerifyPipeline(one.deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(partial.needsPluginReload, false);
    assert.deepEqual(partial.verifyResults, []);
  });

  it('stops at the first failing verify step', async () => {
    const { deps, calls } = stubDeps({
      command: (line) =>
        line === 'pnpm run build' ? { exitCode: 2, stdout: 'TS1005: oops', stderr: '' } : undefined,
    });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1] });
    assert.equal(result.ok, false);
    assert.match(result.error!, /pnpm run build failed with exit code 2/);
    assert.match(result.verifyResults[1].summary, /TS1005/);
    assert.ok(!calls.includes('pnpm run test'));
    assert.ok(!calls.some((c) => c.startsWith('thread') || c.startsWith('ledger')));
  });

  it('returns early when a merge fails, keeping earlier merges', async () => {
    const { deps, calls } = stubDeps({ failMerge: 2 });
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [1, 2, 3] });
    assert.equal(result.ok, false);
    assert.deepEqual(result.mergedPrs, [1]);
    assert.deepEqual(result.cleanedTaskIds, ['TASK-1']);
    assert.match(result.error!, /PR #2: not mergeable/);
    assert.ok(!calls.some((c) => c.startsWith('git') || c.startsWith('merge 3')));
  });

  it('retries a transient pull error once, but not a divergence', async () => {
    const tls: CommandResult = { exitCode: 1, stdout: '', stderr: 'fatal: unable to access: TLS connect error' };
    const flaky = stubDeps({ command: (line, n) => (line.startsWith('git pull') && n === 1 ? tls : undefined) });
    assert.equal((await runMergeAndVerifyPipeline(flaky.deps, { expectedRepo: 'o/r', prNumbers: [1], verify: false })).ok, true);
    assert.equal(flaky.calls.filter((c) => c.startsWith('git pull')).length, 2);

    const down = stubDeps({ command: (line) => (line.startsWith('git pull') ? tls : undefined) });
    assert.equal((await runMergeAndVerifyPipeline(down.deps, { expectedRepo: 'o/r', prNumbers: [1] })).ok, false);
    assert.equal(down.calls.filter((c) => c.startsWith('git pull')).length, 2);

    const diverged = stubDeps({
      command: (line) =>
        line.startsWith('git pull')
          ? { exitCode: 128, stdout: '', stderr: 'fatal: Not possible to fast-forward' }
          : undefined,
    });
    assert.equal((await runMergeAndVerifyPipeline(diverged.deps, { expectedRepo: 'o/r', prNumbers: [1] })).ok, false);
    assert.equal(diverged.calls.filter((c) => c.startsWith('git pull')).length, 1);
  });

  it('default deps: fast-forwards a real clone, runs its scripts, and kills timed-out process trees', async () => {
    const base = tmpDir('ws-merge-');
    const origin = path.join(base, 'origin.git');
    const work = path.join(base, 'work');
    const upstream = path.join(base, 'upstream');
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commit = (cwd: string, message: string) => {
      git(cwd, 'add', '-A');
      // The throwaway fixture repo must not depend on the machine's git identity or signing setup.
      git(cwd, '-c', 'commit.gpgsign=false', 'commit', '-m', message);
    };
    execFileSync('git', ['init', '--bare', '-b', 'main', origin], { stdio: 'ignore' });
    execFileSync('git', ['clone', origin, upstream], { stdio: 'ignore' });
    fs.writeFileSync(path.join(upstream, '.gitignore'), '.workstream/\nplugin-data/\n');
    fs.writeFileSync(
      path.join(upstream, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "console.log(\'suite ok\')"' } })
    );
    commit(upstream, 'init');
    git(upstream, 'push', 'origin', 'HEAD:main');
    execFileSync('git', ['clone', origin, work], { stdio: 'ignore' });
    git(work, 'remote', 'set-url', 'origin', 'https://github.com/o/r.git');
    git(work, 'config', `url.${origin}.insteadOf`, 'https://github.com/o/r.git');
    fs.writeFileSync(path.join(upstream, 'merged.txt'), 'merged on the remote\n');
    commit(upstream, 'merged PR');
    git(upstream, 'push', 'origin', 'HEAD:main');

    const store = new WorkstreamStore({ workspaceRoot: work, pluginDataDir: path.join(base, 'plugin-data') });
    const task = store.createTask({ title: '合并目标' });
    const deps = createDefaultMergePipelineDeps({
      store,
      runner: new WorkerRunner(store),
      github: { mergePullRequest: async () => ({ merged: true, taskId: task.id }) } as never,
    });
    deps.workspaceRepositories = () => [{
      targetRepo: 'work',
      workspaceRoot: work,
      githubRepo: 'o/r',
      name: 'work',
      path: '.',
    }];
    const result = await runMergeAndVerifyPipeline(deps, { expectedRepo: 'o/r', prNumbers: [5] });
    assert.equal(result.error, null);
    assert.equal(result.ok, true);
    assert.ok(fs.existsSync(path.join(work, 'merged.txt')));
    assert.equal(result.headCommit, git(upstream, 'rev-parse', '--short', 'HEAD').trim());
    assert.deepEqual(result.verifyResults, [{ command: 'npm run test', exitCode: 0, summary: 'suite ok' }]);
    assert.match(store.getLedger().current, /已合并 PR #5/);
    assert.equal(store.listThreadPosts().at(-1)?.taskIds[0], task.id);

    const started = Date.now();
    const hung = await deps.runCommand(
      process.execPath,
      [
        '-e',
        "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: 'inherit' })",
      ],
      { cwd: work, timeoutMs: 500 }
    );
    assert.equal(hung.exitCode, 124);
    assert.ok(Date.now() - started < 5000);
  });
});
