import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, type TestContext } from 'node:test';
import type { WorkerRunMeta } from '../../core/server/types.js';
import type { WorkerStartParams } from '../../core/server/workers/types.js';

// The runner resolves worker CLIs from PATH at module load time and the real
// `codex`/`droid` binaries exist on this machine, so instead of PATH shims the
// tests stub the `pi` adapter (whose binary is absent) to spawn a real
// `node -e` child. This exercises the full spawn/resume/steer path
// deterministically.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 8000, intervalMs = 25): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return;
    await sleep(intervalMs);
  }
  throw new Error('waitFor timed out');
}

const CHILD_SCRIPT = `
const fs = require('fs');
fs.appendFileSync(process.env.STEER_LOG, JSON.stringify({
  mode: process.env.STEER_MODE || 'unknown',
  session: process.env.STEER_SESSION || null,
  message: process.env.STEER_MESSAGE || null,
}) + '\\n');
process.stdout.write(JSON.stringify({ sessionId: 'sess-live-1', text: 'working' }) + '\\n');
setTimeout(() => {}, 30000);
`;

let tmpRoot: string;
let steerLog: string;
let store: import('../../core/server/storage.js').WorkstreamStore;
let WorkerRunner: typeof import('../../core/server/workers/runner.js').WorkerRunner;
let WORKER_ADAPTERS: typeof import('../../core/server/workers/adapters.js').WORKER_ADAPTERS;
let piAdapter: import('../../core/server/workers/types.js').WorkerCliAdapter;
let saved: {
  detect: typeof piAdapter.detect;
  buildStartCommand: typeof piAdapter.buildStartCommand;
  buildResumeCommand: typeof piAdapter.buildResumeCommand;
};

function childSpec(
  params: import('../../core/server/workers/types.js').WorkerStartParams,
  extra: { sessionId?: string; message?: string } = {}
): import('../../core/server/workers/types.js').WorkerCommandSpec {
  return {
    command: process.execPath,
    cwd: params.worktreePath,
    env: {
      STEER_LOG: steerLog,
      STEER_MODE: extra.sessionId ? 'resume' : 'start',
      STEER_SESSION: extra.sessionId ?? '',
      STEER_MESSAGE: extra.message ?? '',
    },
    args: ['-e', CHILD_SCRIPT],
  };
}

function readSteerLog(): Array<{ mode: string; session: string | null; message: string | null }> {
  if (!fs.existsSync(steerLog)) return [];
  return fs
    .readFileSync(steerLog, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

before(async () => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-steer-'));
  steerLog = path.join(tmpRoot, 'steer-log.jsonl');

  const storage = await import('../../core/server/storage.js');
  const runnerMod = await import('../../core/server/workers/runner.js');
  const adapters = await import('../../core/server/workers/adapters.js');
  store = new storage.WorkstreamStore({
    workspaceRoot: tmpRoot,
    pluginDataDir: path.join(tmpRoot, 'plugin-data'),
  });
  WorkerRunner = runnerMod.WorkerRunner;
  WORKER_ADAPTERS = adapters.WORKER_ADAPTERS;
  piAdapter = WORKER_ADAPTERS.pi;

  saved = {
    detect: piAdapter.detect,
    buildStartCommand: piAdapter.buildStartCommand,
    buildResumeCommand: piAdapter.buildResumeCommand,
  };

  piAdapter.detect = () => ({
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
  piAdapter.buildStartCommand = (params) => childSpec(params);
  piAdapter.buildResumeCommand = (params, sessionId, message) =>
    childSpec(params, { sessionId, message });
});

after(() => {
  piAdapter.detect = saved.detect;
  piAdapter.buildStartCommand = saved.buildStartCommand;
  piAdapter.buildResumeCommand = saved.buildResumeCommand;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function spawnPiWorker(runner: InstanceType<typeof WorkerRunner>, taskId: string) {
  return runner.spawnWorker({
    taskId,
    title: 'steer target',
    prompt: 'initial direction',
    provider: 'pi',
    model: 'test-model',
    reasoningEffort: 'low',
  });
}

async function interruptAndWait(runner: InstanceType<typeof WorkerRunner>, workerId: string) {
  runner.interruptWorker(workerId);
  await waitFor(() => store.readWorkerMeta(workerId)?.status === 'interrupted');
  await sleep(200);
}

it('attributes a native brief to Antigravity', async () => {
  const task = store.createTask({ title: 'native brief' });
  const runner = new WorkerRunner(store);
  const { workerId } = await runner.spawnWorker({
    taskId: task.id, title: task.title, provider: 'antigravity', role: 'research', prompt: 'Review',
  });
  const brief = store.readWorkerLogs(workerId).map(line => JSON.parse(line)).find(e => e.type === 'orchestrator_brief');
  assert.equal(brief?.host, 'antigravity');
  runner.interruptWorker(workerId);
});

describe('WorkerRunner mid-run steering', () => {
  async function bufferedSession(t: TestContext) {
    const task = store.createTask({ title: 'buffered session header' });
    const runner = new WorkerRunner(store);
    const ready = path.join(tmpRoot, `header-written-${task.id}`);
    const launches: string[][] = [];
    const idle = { command: process.execPath, cwd: tmpRoot, args: ['-e', 'setTimeout(() => {}, 30000)'] };
    t.mock.method(piAdapter, 'buildStartCommand', () => {
      launches.push(['start']);
      return {
        ...idle,
        args: ['-e', `
          const fs = require('node:fs');
          fs.writeSync(1, JSON.stringify({ type: 'session', id: 'sess-pending' }) + '\\n');
          fs.writeSync(1, JSON.stringify({ text: 'stale activity' }) + '\\n');
          fs.writeFileSync(process.argv[1], 'ready');
          setTimeout(() => {}, 30000);
        `, ready],
      };
    });
    t.mock.method(piAdapter, 'buildResumeCommand', (_params: unknown, session: string, message: string) => {
      launches.push(['resume', session, message]);
      return idle;
    });

    const { workerId } = await spawnPiWorker(runner, task.id);
    t.after(async () => {
      if (runner.isWorkerProcessRunning(workerId)) await interruptAndWait(runner, workerId);
      // A few tests simulate a replacement owner with the long-lived test PID.
      const meta = store.requireActiveWorker(workerId);
      if (meta.pid === process.pid) store.saveWorkerMeta({ ...meta, pid: null });
    });
    // Keep the header in the pipe until the test explicitly releases it.
    const { processes } = runner as unknown as { processes: Map<string, ChildProcessWithoutNullStreams> };
    const child = processes.get(workerId)!;
    child.stdout.pause();
    await waitFor(() => fs.existsSync(ready));
    assert.equal(store.requireActiveWorker(workerId).sessionId, null);
    return { runner, child, workerId, launches };
  }

  async function acknowledgedWithBufferedHeader(t: TestContext) {
    const run = await bufferedSession(t);
    const { workerId, runner } = run;
    const { taskId } = store.requireActiveWorker(workerId);
    runner.submitHandoff({
      workerId, taskId, timestamp: new Date().toISOString(), successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'Submitted the completed work while the CLI session header was still buffered.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [], salientSummary: 'Work completed.',
      },
    });
    const ack = store.ackTerminalWorker(workerId);
    assert.equal(ack.orchestratorNotified, true);
    return { ...run, ack };
  }

  it('resumes a late session after handoff before the original child exits', async (t) => {
    const { runner, child, workerId, launches, ack } = await acknowledgedWithBufferedHeader(t);
    child.stdout.resume();
    await waitFor(() => store.readWorkerLogs(workerId, 100).some(line => line.includes('stale activity')));
    const beforeResume = store.requireActiveWorker(workerId);
    assert.equal(child.exitCode, null);
    const resumed = await runner.resumeWorker(workerId, 'continue');
    assert.deepEqual(launches, [['start'], ['resume', 'sess-pending', 'continue']]);
    assert.deepEqual(beforeResume, { ...ack, sessionId: 'sess-pending' });
    assert.equal(resumed.orchestratorNotified, false);
  });

  it('ignores a late session after handoff when another PID owns the worker', async (t) => {
    const { child, workerId, ack } = await acknowledgedWithBufferedHeader(t);
    store.saveWorkerMeta({ ...ack, pid: process.pid, sessionId: 'new-owner' });
    const before = store.requireActiveWorker(workerId);
    child.stdout.resume();
    await waitFor(() => store.readWorkerLogs(workerId, 100).some(line => line.includes('stale activity')));
    assert.deepEqual(store.requireActiveWorker(workerId), before);
    const closed = once(child, 'close');
    child.kill('SIGTERM');
    await closed;
    assert.deepEqual(store.requireActiveWorker(workerId), before);
  });

  for (const phase of ['running', 'exited']) {
    it(`resumes the original session when its header is still buffered at steer time (${phase})`, async (t) => {
      const { runner, child, workerId, launches } = await bufferedSession(t);
      const observed: string[] = [];
      const steer = () => {
        const steering = runner.resumeWorker(workerId, 'redirect');
        observed.push(store.listWorkers().find(w => w.workerId === workerId)!.status);
        const marker = path.join(store.workerRunDir(workerId), 'host.pid');
        observed.push(fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');
        child.stdout.resume();
        return steering;
      };
      const resumed = phase === 'running'
        ? await steer()
        : await new Promise<WorkerRunMeta>((resolve) => {
            // Run synchronously in 'exit', before Node flushes the paused stream.
            child.once('exit', () => resolve(steer()));
            child.kill('SIGTERM');
          });

      assert.deepEqual(observed, ['running', 'server:' + process.pid]);
      assert.deepEqual(launches, [['start'], ['resume', 'sess-pending', 'redirect']]);
      assert.equal(resumed.sessionId, 'sess-pending');
      assert.equal(store.requireActiveWorker(workerId).sessionId, 'sess-pending');
      assert.equal(resumed.latestActivity, 'Steering agent with updated direction...');
      assert.equal(resumed.status, 'running');
      assert.equal(store.readHandoff(workerId), null);
      assert.ok(!store.readWorkerLogs(workerId, 100).some((line) => line.includes('stale activity')));
    });
  }

  it('persists a buffered session after interrupt and close before a later resume', async (t) => {
    const { runner, child, workerId, launches } = await bufferedSession(t);
    const interrupted = runner.interruptWorker(workerId);
    // Changes made after the interrupt must survive the old child's close.
    const handoffPath = path.join(store.handoffsDir, workerId + '.json');
    fs.writeFileSync(handoffPath, '{"saved":true}');
    store.saveWorkerMeta({ ...interrupted, handoffPath, orchestratorNotified: true, archived: true });
    const before = store.requireActiveWorker(workerId);
    const closed = once(child, 'close');
    child.stdout.resume();
    await closed;

    const after = store.requireActiveWorker(workerId);
    assert.equal(after.status, 'interrupted');
    assert.deepEqual(after, { ...before, sessionId: 'sess-pending' });
    assert.equal(fs.readFileSync(handoffPath, 'utf8'), '{"saved":true}');
    assert.ok(!store.readWorkerLogs(workerId, 100).some((line) => line.includes('stale activity')));
    const resumed = await runner.resumeWorker(workerId, 'continue');
    assert.deepEqual(launches, [['start'], ['resume', 'sess-pending', 'continue']]);
    assert.equal(resumed.sessionId, 'sess-pending');
  });

  it('ignores a buffered session after interrupt when a different PID owns the worker', async (t) => {
    const { runner, child, workerId } = await bufferedSession(t);
    const interrupted = runner.interruptWorker(workerId);
    store.saveWorkerMeta({ ...interrupted, pid: process.pid, sessionId: 'new-owner' });
    const before = store.requireActiveWorker(workerId);
    const closed = once(child, 'close');
    child.stdout.resume();
    await closed;
    assert.deepEqual(store.requireActiveWorker(workerId), before);
  });

  it('keeps the buffered session without relaunching if interrupted during steer', async (t) => {
    const { runner, child, workerId, launches } = await bufferedSession(t);
    const steering = runner.resumeWorker(workerId, 'redirect');
    runner.interruptWorker(workerId);
    child.stdout.resume();
    await assert.rejects(steering, /interrupted/);
    const saved = store.requireActiveWorker(workerId);
    assert.equal(saved.status, 'interrupted');
    assert.equal(saved.sessionId, 'sess-pending');
    assert.deepEqual(launches, [['start']]);
  });

  it('honors a stop during the resume notification before launching the replacement', async (t) => {
    const { runner, child, workerId } = await bufferedSession(t);
    runner.interruptWorker(workerId);
    const resume = runner.resumeWorker(workerId, 'continue', () => {
      runner.interruptWorker(workerId);
    });
    child.stdout.resume();
    const current = await resume;
    assert.equal(current.sessionId, 'sess-pending');
    assert.equal(current.status, 'interrupted');
    assert.equal(store.requireActiveWorker(workerId).status, 'interrupted');
    assert.equal(runner.isWorkerProcessRunning(workerId), false);
  });

  it('does not overwrite a replacement PID or its session while awaiting close', async (t) => {
    const { runner, child, workerId, launches } = await bufferedSession(t);
    const interrupted = runner.interruptWorker(workerId);
    const resume = runner.resumeWorker(workerId, 'continue');
    store.saveWorkerMeta({ ...interrupted, pid: process.pid, sessionId: 'new-owner' });
    const before = store.requireActiveWorker(workerId);
    child.stdout.resume();
    await assert.rejects(resume, /changed/);
    assert.deepEqual(store.requireActiveWorker(workerId), before);
    assert.deepEqual(launches, [['start']]);
  });

  it('steers a live running child: old child exits, meta stays running with new pid, orchestrator_steer recorded', async () => {
    const task = store.createTask({ title: 'steer live worker' });
    const runner = new WorkerRunner(store);

    const meta = await spawnPiWorker(runner, task.id);
    assert.equal(meta.status, 'running');
    assert.ok(meta.pid, 'expected a pid for the spawned child');
    const oldPid = meta.pid!;

    await waitFor(() => store.readWorkerMeta(meta.workerId)?.sessionId === 'sess-live-1');

    const processes = (runner as unknown as { processes: Map<string, unknown> }).processes;
    assert.ok(processes.has(meta.workerId), 'expected live child registered');

    const logBefore = readSteerLog().length;
    const resumed = await runner.resumeWorker(meta.workerId, 'steer: do something else', {
      directUserTurn: false,
    });

    assert.equal(resumed.status, 'running');
    assert.ok(resumed.pid, 'expected a pid for the replacement child');
    assert.notEqual(resumed.pid, oldPid, 'replacement child should have a different pid');
    assert.equal(resumed.sessionId, 'sess-live-1', 'sessionId must be preserved across steer');
    assert.equal(resumed.latestActivity, 'Steering agent with updated direction...');

    // The old child must be gone.
    assert.throws(() => process.kill(oldPid, 0), /ESRCH/, 'old child should have exited');

    // Give any stray close/error events a moment, then confirm disk meta was
    // not clobbered by the dying child's handlers.
    await sleep(400);
    const diskMeta = store.readWorkerMeta(meta.workerId);
    assert.equal(diskMeta?.status, 'running');
    assert.equal(diskMeta?.pid, resumed.pid);
    assert.equal(diskMeta?.sessionId, 'sess-live-1');

    // The replacement child is the one registered now.
    assert.ok(processes.has(meta.workerId));

    const events = store.readWorkerLogs(meta.workerId, 500);
    const messages = events.map(line => JSON.parse(line)).filter(e => e.type?.startsWith('orchestrator_'));
    assert.deepEqual(messages.map(e => [e.type, e.host]), [
      ['orchestrator_brief', 'antigravity'], ['orchestrator_steer', 'antigravity'],
    ]);

    // The resume path should have gone through buildResumeCommand with the
    // preserved session id and the steer message.
    await waitFor(() => readSteerLog().length > logBefore);
    const steerEntries = readSteerLog().slice(logBefore);
    const resumeEntry = steerEntries.find((e) => e.mode === 'resume');
    assert.ok(resumeEntry, `expected a resume spawn, got: ${JSON.stringify(steerEntries)}`);
    assert.equal(resumeEntry.session, 'sess-live-1');
    assert.equal(resumeEntry.message, 'steer: do something else');

    await interruptAndWait(runner, meta.workerId);
  });

  // Claude Code runs one server per session, so each session of a project has a runner of its own.
  describe('from another session of the project', () => {
    async function runningElsewhere(t: TestContext) {
      const owner = new WorkerRunner(store);
      const other = new WorkerRunner(store);
      const task = store.createTask({ title: 'worker of another session' });
      const { workerId, pid } = await spawnPiWorker(owner, task.id);
      await waitFor(() => store.readWorkerMeta(workerId)?.sessionId === 'sess-live-1');
      t.after(async () => {
        for (const runner of [owner, other]) {
          if (runner.isWorkerProcessRunning(workerId)) await interruptAndWait(runner, workerId);
        }
      });
      const gone = () => {
        try {
          return !process.kill(pid!, 0);
        } catch {
          return true;
        }
      };
      return { owner, other, workerId, pid, gone };
    }

    it('stops the process, and the owner does not report it as running or finished again', async (t) => {
      const { owner, other, workerId, gone } = await runningElsewhere(t);
      other.interruptWorker(workerId);
      await waitFor(gone);
      await sleep(200);
      assert.equal(owner.isWorkerProcessRunning(workerId), false);
      const { status, failureReason, sessionId } = store.requireActiveWorker(workerId);
      assert.deepEqual([status, failureReason, sessionId], ['interrupted', 'interrupted', 'sess-live-1']);
    });

    it('steers it only after the first process has ended', async (t) => {
      const { owner, other, workerId, pid, gone } = await runningElsewhere(t);
      const resumed = await other.resumeWorker(workerId, 'redirect from elsewhere');
      assert.ok(gone());
      assert.notEqual(resumed.pid, pid);
      assert.equal(resumed.sessionId, 'sess-live-1');
      await sleep(700);
      assert.deepEqual([owner.isWorkerProcessRunning(workerId), other.isWorkerProcessRunning(workerId)], [false, true]);
      const saved = store.requireActiveWorker(workerId);
      assert.deepEqual([saved.status, saved.pid], ['running', resumed.pid]);
      assert.equal(readSteerLog().at(-1)?.message, 'redirect from elsewhere');
      const events = store.readWorkerLogs(workerId, 500).join('\n');
      assert.match(events, /"type":"orchestrator_steer"/);
      assert.doesNotMatch(events, /"type":"interrupted"/, 'A steer is not a stop');
      assert.equal(fs.existsSync(path.join(store.workerRunDir(workerId), 'release')), false);
    });
  });

  it('records user_steer when directUserTurn is set on a running worker', async () => {
    const task = store.createTask({ title: 'user steer' });
    const runner = new WorkerRunner(store);
    const meta = await spawnPiWorker(runner, task.id);
    await waitFor(() => store.readWorkerMeta(meta.workerId)?.sessionId === 'sess-live-1');

    const resumed = await runner.resumeWorker(meta.workerId, 'user redirect', {
      directUserTurn: true,
    });
    assert.equal(resumed.status, 'running');

    const events = store.readWorkerLogs(meta.workerId, 500);
    const steer = events.map(line => JSON.parse(line)).find(e => e.type === 'user_steer');
    assert.ok(steer && !('host' in steer));

    await interruptAndWait(runner, meta.workerId);
  });

  it('records orchestrator_rework / user_followup when resuming a non-running worker', async () => {
    const taskOrch = store.createTask({ title: 'orch rework' });
    const taskUser = store.createTask({ title: 'user followup' });
    const runner = new WorkerRunner(store);

    const orchMeta = await spawnPiWorker(runner, taskOrch.id);
    await waitFor(() => store.readWorkerMeta(orchMeta.workerId)?.sessionId === 'sess-live-1');
    await interruptAndWait(runner, orchMeta.workerId);

    const resumedOrch = await runner.resumeWorker(orchMeta.workerId, 'please rework', {
      directUserTurn: false,
    });
    assert.equal(resumedOrch.status, 'running');
    assert.equal(resumedOrch.createdAt, orchMeta.createdAt);
    assert.ok(resumedOrch.turnStartedAt && resumedOrch.turnStartedAt > orchMeta.createdAt);
    assert.equal(store.requireActiveWorker(orchMeta.workerId).turnStartedAt, resumedOrch.turnStartedAt);
    const orchEvents = store.readWorkerLogs(orchMeta.workerId, 500);
    assert.equal(orchEvents.map(line => JSON.parse(line)).find(e => e.type === 'orchestrator_rework')?.host, 'antigravity');
    assert.ok(!orchEvents.some((l) => l.includes('"type":"orchestrator_steer"')));
    assert.equal(resumedOrch.latestActivity, 'Resuming session sess-live-1...');

    await interruptAndWait(runner, orchMeta.workerId);

    const userMeta = await spawnPiWorker(runner, taskUser.id);
    await waitFor(() => store.readWorkerMeta(userMeta.workerId)?.sessionId === 'sess-live-1');
    await interruptAndWait(runner, userMeta.workerId);

    const resumedUser = await runner.resumeWorker(userMeta.workerId, 'user follow-up', {
      directUserTurn: true,
    });
    assert.equal(resumedUser.status, 'running');
    const userEvents = store.readWorkerLogs(userMeta.workerId, 500);
    const followup = userEvents.map(line => JSON.parse(line)).find(e => e.type === 'user_followup');
    assert.ok(followup && !('host' in followup));
    assert.ok(!userEvents.some((l) => l.includes('"type":"user_steer"')));

    await interruptAndWait(runner, orchMeta.workerId);
    await interruptAndWait(runner, userMeta.workerId);
  });
});

describe('WorkerRunner immediate resume after explicit interrupt', () => {
  function result(salientSummary: string) {
    return JSON.stringify({
      successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'The worker wrote its final structured result before exiting this turn.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [], salientSummary,
      },
    });
  }

  for (const output of ['new result', 'silent exit']) {
    it(`isolates a late SIGTERM handoff from the next turn (${output})`, async (t) => {
      const runner = new WorkerRunner(store);
      const task = store.createTask({ title: `interrupt then resume: ${output}` });
      const written = path.join(tmpRoot, task.id + '-old-written');
      t.mock.method(piAdapter, 'buildStartCommand', (params: WorkerStartParams) => ({
        command: process.execPath, cwd: tmpRoot,
        args: ['-e', `
          const fs = require('node:fs');
          process.once('SIGTERM', () => setTimeout(() => {
            fs.writeFileSync(process.argv[1], process.argv[2]);
            fs.writeFileSync(process.argv[3], 'done');
            process.exit(0);
          }, 400));
          console.log(JSON.stringify({ type: 'session', id: 'sess-interrupt' }));
          setTimeout(() => {}, 10000);
        `, params.handoffOutputPath, result('OLD TURN RESULT'), written],
      }));
      t.mock.method(piAdapter, 'buildResumeCommand', (params: WorkerStartParams) => ({
        command: process.execPath, cwd: tmpRoot,
        // Ensure the old write precedes collection even on the buggy runner.
        args: ['-e', `
          const fs = require('node:fs');
          if (process.argv[2]) fs.writeFileSync(process.argv[1], process.argv[2]);
          const poll = setInterval(() => {
            if (fs.existsSync(process.argv[3])) clearInterval(poll);
          }, 10);
          setTimeout(() => process.exit(2), 5000).unref();
        `, params.lastMessagePath, output === 'new result' ? result('NEW TURN RESULT') : '', written],
      }));

      const { workerId } = await spawnPiWorker(runner, task.id);
      const read = () => store.requireActiveWorker(workerId);
      await waitFor(() => read().sessionId === 'sess-interrupt');
      assert.equal(runner.interruptWorker(workerId).status, 'interrupted');
      const resumed = await runner.resumeWorker(workerId, 'continue');
      assert.equal(resumed.status, 'running');
      assert.equal(store.readHandoff(workerId), null);
      await waitFor(() => read().status !== 'running');
      if (output === 'new result') {
        assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'NEW TURN RESULT');
        assert.equal(read().status, 'completed');
        assert.equal(store.readTask(task.id)?.status, 'in_review');
      } else {
        assert.equal(read().status, 'failed');
        assert.equal(read().failureReason, 'worker_exited_without_handoff');
        assert.equal(store.readHandoff(workerId), null);
        assert.equal(store.readTask(task.id)?.status, 'in_progress');
      }
      const dir = store.workerRunDir(workerId);
      const archives = fs.readdirSync(dir).filter((name) => name.startsWith('handoff-resume-'));
      assert.equal(archives.length, 1);
      assert.equal(fs.readFileSync(path.join(dir, archives[0]), 'utf8'), result('OLD TURN RESULT'));
      const events = store.readWorkerLogs(workerId, 100).map((line) => JSON.parse(line).type);
      assert.ok(events.includes('orchestrator_rework'));
      assert.ok(!events.includes('orchestrator_steer'));
    });
  }

  it('cancels the pending resume on a second interrupt even when already interrupted', async (t) => {
    const runner = new WorkerRunner(store);
    const task = store.createTask({ title: 'stop again while closing' });
    const release = path.join(tmpRoot, 'second-interrupt');
    t.mock.method(piAdapter, 'buildStartCommand', (params: WorkerStartParams) => ({
      command: process.execPath, cwd: tmpRoot,
      args: ['-e', `
        const fs = require('node:fs');
        process.once('SIGTERM', () => setTimeout(() => {
          // Keep the race deterministic even if the test process is descheduled.
          setInterval(() => {
            if (!fs.existsSync(process.argv[3])) return;
            fs.writeFileSync(process.argv[1], process.argv[2]);
            process.exit(0);
          }, 10);
        }, 250));
        console.log(JSON.stringify({ type: 'session', id: 'sess-stop-twice' }));
        setTimeout(() => process.exit(2), 10000);
      `, params.handoffOutputPath, result('OLD TURN RESULT'), release],
    }));
    const resume = t.mock.method(piAdapter, 'buildResumeCommand');
    const { workerId } = await spawnPiWorker(runner, task.id);
    t.after(() => {
      fs.writeFileSync(release, 'ok');
      runner.interruptWorker(workerId);
    });
    const read = () => store.requireActiveWorker(workerId);
    await waitFor(() => read().sessionId === 'sess-stop-twice');
    const { processes } = runner as unknown as { processes: Map<string, ChildProcessWithoutNullStreams> };
    const closed = once(processes.get(workerId)!, 'close');
    runner.interruptWorker(workerId);
    const before = read();
    const pending = runner.resumeWorker(workerId, 'cancel this follow-up');
    await sleep(60);
    assert.equal(runner.interruptWorker(workerId).status, 'interrupted');
    fs.writeFileSync(release, 'ok');
    await closed;
    assert.equal((await pending).status, 'interrupted');
    assert.deepEqual(read(), before);
    assert.equal(runner.isWorkerProcessRunning(workerId), false);
    assert.equal(resume.mock.callCount(), 0);
    assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'OLD TURN RESULT');
    assert.ok(!fs.readdirSync(store.workerRunDir(workerId)).some((name) => name.includes('-resume-')));
  });

  it('rejects a timeout without archiving or losing track of the interrupted child', async (t) => {
    const runner = new WorkerRunner(store);
    const task = store.createTask({ title: 'interrupted process still closing' });
    const release = path.join(tmpRoot, 'release-interrupted-child');
    t.mock.method(piAdapter, 'buildStartCommand', (params: WorkerStartParams) => ({
      command: process.execPath, cwd: tmpRoot,
      args: ['-e', `
        const fs = require('node:fs');
        process.once('SIGTERM', () => {
          fs.writeFileSync(process.argv[1], process.argv[2]);
          setInterval(() => {
            if (fs.existsSync(process.argv[3])) process.exit(0);
          }, 10);
        });
        console.log(JSON.stringify({ type: 'session', id: 'sess-slow' }));
        setTimeout(() => process.exit(2), 10000);
      `, params.handoffOutputPath, result('OLD TURN RESULT'), release],
    }));
    const resume = t.mock.method(piAdapter, 'buildResumeCommand', () => ({
      command: process.execPath, cwd: tmpRoot, args: ['-e', ''],
    }));
    const { workerId } = await spawnPiWorker(runner, task.id);
    const read = () => store.requireActiveWorker(workerId);
    await waitFor(() => read().sessionId === 'sess-slow');
    runner.interruptWorker(workerId);
    try {
      await assert.rejects(runner.resumeWorker(workerId, 'too early'), /Timed out waiting/);
      assert.equal(read().status, 'interrupted');
      assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'OLD TURN RESULT');
      assert.equal(resume.mock.callCount(), 0);
      const retry = runner.resumeWorker(workerId, 'try again');
      await assert.rejects(runner.resumeWorker(workerId, 'duplicate'), /already being resumed/);
      fs.writeFileSync(release, 'ok');
      await retry;
      await waitFor(() => read().status !== 'running');
      assert.equal(resume.mock.callCount(), 1);
      assert.equal(store.readHandoff(workerId), null);
      assert.equal(read().failureReason, 'worker_exited_without_handoff');
    } finally {
      fs.writeFileSync(release, 'ok');
    }
  });
});

describe('WorkerRunner output archives', () => {
  async function previousTurn(provider: 'pi' | 'antigravity' = 'pi') {
    const runner = new WorkerRunner(store);
    const task = store.createTask({ title: 'resume with old output' });
    const meta = await runner.spawnWorker({
      taskId: task.id, title: task.title, prompt: 'initial', provider: 'antigravity',
    });
    const { workerId } = meta;
    const output = (salientSummary: string) => ({
      workerId, taskId: task.id, timestamp: new Date().toISOString(),
      successState: 'success' as const, returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'The previous attempt wrote a successful structured result to disk.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [], salientSummary,
      },
    });
    const handoffPath = store.saveHandoff(output('old handoff'));
    const runDir = store.workerRunDir(workerId);
    const last = path.join(runDir, 'last-message.txt');
    fs.writeFileSync(last, JSON.stringify(output('old last message')));
    store.saveWorkerMeta({ ...meta, provider, status: 'completed', handoffPath, sessionId: 'old-session' });
    const read = () => store.requireActiveWorker(workerId);
    return { runner, workerId, output, handoffPath, runDir, last, read, task };
  }

  it('lets only the current resume launch after overlapping notifications', async () => {
    const { runner, workerId } = await previousTurn();
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const first = runner.resumeWorker(workerId, 'stale', () => new Promise<void>((done) => { releaseFirst = done; }));
    runner.interruptWorker(workerId);
    const second = runner.resumeWorker(workerId, 'current', () => new Promise<void>((done) => { releaseSecond = done; }));
    try {
      releaseFirst();
      await first;
      assert.equal(runner.isWorkerProcessRunning(workerId), false);
      await assert.rejects(runner.resumeWorker(workerId, 'duplicate'), /already being resumed/);
      releaseSecond();
      await second;
      assert.equal(runner.isWorkerProcessRunning(workerId), true);
    } finally {
      releaseSecond();
      await second;
      await interruptAndWait(runner, workerId);
    }
  });

  it('clears both outputs before running and collects only the new last message', async (t) => {
    const { runner, workerId, output, last, read } = await previousTurn();
    t.mock.method(piAdapter, 'buildResumeCommand', () => ({
      command: process.execPath, cwd: tmpRoot,
      args: ['-e', "require('fs').writeFileSync(process.argv[1], process.argv[2])", last, JSON.stringify(output('new last message'))],
    }));
    await runner.resumeWorker(workerId, 'rework', (meta) => {
      if (meta.status !== 'running') return;
      assert.equal(read().handoffPath, null);
      assert.equal(store.readHandoff(workerId), null);
      assert.equal(fs.existsSync(last), false);
    });
    await waitFor(() => read().status !== 'running');
    assert.equal(read().status, 'completed');
    assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'new last message');
  });

  it('preserves distinct paired outputs across consecutive replacements', async () => {
    const { runner, workerId, output, last, runDir } = await previousTurn();
    try {
      await runner.resumeWorker(workerId, 'rework');
      for (const turn of [1, 2]) {
        store.saveHandoff(output('handoff ' + turn));
        fs.writeFileSync(last, JSON.stringify(output('last ' + turn)));
        await runner.resumeWorker(workerId, 'steer ' + turn, { directUserTurn: turn === 1 });
        assert.equal(store.readHandoff(workerId), null);
        assert.equal(fs.existsSync(last), false);
      }
      const summaries = (prefix: string) => fs.readdirSync(runDir)
        .filter((name) => name.startsWith(prefix))
        .map((name) => JSON.parse(fs.readFileSync(path.join(runDir, name), 'utf8')).handoff.salientSummary).sort();
      assert.deepEqual(summaries('handoff-resume-'), ['handoff 1', 'handoff 2', 'old handoff']);
      assert.deepEqual(summaries('last-message-resume-'), ['last 1', 'last 2', 'old last message']);
    } finally {
      await interruptAndWait(runner, workerId);
    }
  });

  it('does not collect stale last messages from silent restarts, including direct user turns', async (t) => {
    t.mock.method(piAdapter, 'buildStartCommand', () => ({ command: process.execPath, cwd: tmpRoot, args: ['-e', ''] }));
    for (const directUserTurn of [false, true]) {
      const { runner, workerId, handoffPath, read, task } = await previousTurn();
      fs.unlinkSync(handoffPath);
      store.saveWorkerMeta({ ...read(), sessionId: null });
      await runner.resumeWorker(workerId, 'restart', { directUserTurn });
      await waitFor(() => read().status !== 'running');
      assert.equal(read().status, directUserTurn ? 'completed' : 'failed');
      assert.equal(read().failureReason, directUserTurn ? null : 'worker_exited_without_handoff');
      assert.equal(read().handoffPath, null);
      assert.equal(store.readHandoff(workerId), null);
      assert.equal(store.readTask(task.id)?.status, 'in_progress');
    }
  });

  it('leaves native steer files alone and archives them on reopening', async () => {
    const { runner, workerId, last, handoffPath, read } = await previousTurn('antigravity');
    store.saveWorkerMeta({ ...read(), status: 'running' });
    await runner.resumeWorker(workerId, 'native steer');
    assert.equal(read().handoffPath, handoffPath);
    assert.ok(store.readHandoff(workerId));
    assert.ok(fs.existsSync(last));
    store.saveWorkerMeta({ ...read(), status: 'completed' });
    await runner.resumeWorker(workerId, 'reopen');
    assert.equal(read().handoffPath, null);
    assert.equal(store.readHandoff(workerId), null);
    assert.equal(fs.existsSync(last), false);
    runner.interruptWorker(workerId);
  });

  it('restores the first file and aborts if moving the second fails', async (t) => {
    const { runner, workerId, last, handoffPath, read } = await previousTurn();
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (from === last) throw new Error('archive failed');
      rename(from, to);
    });
    await assert.rejects(runner.resumeWorker(workerId, 'rework'), /archive failed/);
    assert.equal(runner.isWorkerProcessRunning(workerId), false);
    assert.equal(read().handoffPath, handoffPath);
    assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'old handoff');
    assert.ok(fs.existsSync(last));
  });

  it('rolls back both files if the replacement fails to spawn', async (t) => {
    const { runner, workerId, last, handoffPath, read } = await previousTurn();
    t.mock.method(piAdapter, 'buildResumeCommand', () => ({
      command: path.join(tmpRoot, 'missing-cli'), cwd: tmpRoot, args: [],
    }));
    await runner.resumeWorker(workerId, 'rework');
    await waitFor(() => read().status === 'failed');
    assert.equal(read().handoffPath, handoffPath);
    assert.equal(store.readHandoff(workerId)?.handoff.salientSummary, 'old handoff');
    assert.equal(JSON.parse(fs.readFileSync(last, 'utf8')).handoff.salientSummary, 'old last message');
  });
});
