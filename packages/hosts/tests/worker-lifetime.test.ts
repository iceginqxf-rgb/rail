import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createInterface } from 'node:readline';
import { describe, it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { WorkstreamStore } from '../../core/server/storage.js';
import { hasLiveInterruptedCli } from '../../core/server/workers/worker-owner.js';
import type { TranscriptRound, WorkerRunMeta } from '../../core/server/types.js';

const root = path.resolve(import.meta.dirname, '..');
const server = path.join(root, '../core/dist/index.js');
const claude = path.join(root, 'claude-code/mcp-server.mjs');
const alive = (pid: number) => {
  try { return process.kill(pid, 0); } catch { return false; }
};

async function until(what: string, test: () => boolean) {
  for (const end = Date.now() + 10000; !test(); await delay(20)) assert.ok(Date.now() < end, what);
}

function table() {
  return execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' })
    .trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
}

const mac = process.platform === 'darwin';
const uid = process.getuid?.();
const launchFixture = path.join(root, 'tests/fixtures/launchd.mjs');

function coalitions(...pids: number[]) {
  const output = execFileSync('/usr/bin/python3', ['-c', `
import ctypes as c, sys
lib = c.CDLL('/usr/lib/libproc.dylib')
for pid in sys.argv[1:]:
    info = (c.c_uint64 * 8)()
    assert lib.proc_pidinfo(int(pid), 20, 0, c.byref(info), c.sizeof(info)) >= 16
    print(info[0], info[1])
`, ...pids.map(String)], { encoding: 'utf8' });
  return output.trim().split('\n').map(row => row.split(' ').map(Number));
}

interface Job { label: string; dir: string; mode: number; exposed: boolean; once: boolean }

function printJob(job: Job) {
  assert.match(job.label, /^io\.harness-workstream\.worker\.wrk_[\w-]+\.[a-f0-9-]{36}$/);
  return spawnSync('/bin/launchctl', ['print', 'gui/' + uid + '/' + job.label], { encoding: 'utf8' });
}

function project(t: TestContext, gated = false, mode = '') {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-life-')));
  const cwd = path.join(home, 'project');
  const bin = path.join(home, '.local/bin');
  const data = path.join(home, 'data');
  for (const dir of [cwd, bin, data]) fs.mkdirSync(dir, { recursive: true });
  const gate = home + '/gate.mjs';
  if (gated) fs.writeFileSync(gate, `
    import fs from 'node:fs';
    const home = ${JSON.stringify(home)};
    const mode = ${JSON.stringify(mode)};
    import cp from 'node:child_process';
    import { registerHooks, syncBuiltinESMExports } from 'node:module';
    function pause() {
      if (!fs.existsSync(home + '/pause')) return;
      if (fs.existsSync(home + '/paused')) process.exit(1);
      fs.writeFileSync(home + '/paused', String(process.pid));
      for (let n = 0; fs.existsSync(home + '/pause'); n++) {
        if (n > 500 || fs.existsSync(home + '/abort')) process.exit(1);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    if (process.argv[1]?.endsWith('/worker-host.js')) {
      if (mode === 'preflight') pause();
      if (mode === 'other-os') {
        // Widen the read/modify/write window without serializing CLI probes.
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if (String(to).endsWith('/task.json')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
          return rename(from, to);
        };
      }
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === '../storage.js' && context.parentURL.endsWith('/worker-host.js')) {
          fs.appendFileSync(home + '/dispatched', String(process.pid) + ' ');
          pause();
        }
        return next(specifier, context);
      } });
    }
    if (process.argv[1]?.endsWith('/worker-relay.js') && process.argv[3]) {
      process.env.NODE_OPTIONS = '--import=' + import.meta.filename;
      const spawn = cp.spawn;
      cp.spawn = (...args) => {
        if (mode === 'before-spawn') {
          fs.writeFileSync(home + '/before-spawn', String(process.pid));
          process.exit(1);
        }
        const child = spawn(...args);
        fs.writeFileSync(home + '/detached', String(child.pid));
        if (mode === 'after-spawn') process.exit(1);
        if (mode === 'dock' || mode === 'removal-timeout') {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, mode === 'dock' ? 800 : 12000);
        }
        return child;
      };
      syncBuiltinESMExports();
      if (['denied', 'write-denied', 'timeout'].includes(mode)) {
        fs[mode === 'write-denied' ? 'mkdtempSync' : 'opendirSync'] = () => {
          fs.writeFileSync(home + '/checking', String(process.pid));
          if (mode === 'timeout') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12000);
          throw new Error('No project access');
        };
      }
    }
  `);
  const secret = 'test-' + path.basename(home);
  const jobs = (): Job[] => fs.existsSync(home + '/jobs')
    ? fs.readFileSync(home + '/jobs', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const env = {
    TEST_LAUNCH: mode, TEST_SECRET: secret, HTTPS_PROXY: 'http://example.invalid:1234', CODEX_HOME: home + '/codex',
    HOME: home, TMPDIR: home, PATH: bin + ':/usr/bin:/bin', WORKSTREAM_DATA_DIR: data, PLUGIN_DATA: data,
  };
  for (const name of ['agy', 'claude', 'droid', 'pi', 'security']) {
    fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}
const fs = require('node:fs');
const probes = process.env.HOME + '/probes';
if (process.argv[2] === '--version' && fs.existsSync(probes)) {
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const arrivals = () => fs.readdirSync(probes);
  fs.writeFileSync(probes + '/' + process.pid, '');
  const first = arrivals().length === 1;
  for (let i = 0; i < 80 && arrivals().length < 2; i++) sleep(10);
  if (arrivals().length < 2) fs.writeFileSync(process.env.HOME + '/serialized', '');
  sleep(first ? 350 : 100);
}
if (process.argv[2] !== 'exec') process.exit(0);
const id = process.env.WORKSTREAM_WORKER_ID;
const home = process.env.HOME;
if (fs.existsSync(home + '/watch-writes')) {
  const write = () => fs.appendFileSync('writes', id + '\\n');
  write();
  setInterval(write, 25);
  process.once('SIGTERM', () => setTimeout(() => process.exit(0), 1100));
  process.once('exit', () => {
    const marker = '.workstream/runs/' + id + '/host.pid';
    fs.writeFileSync(home + '/owner-at-exit-' + id, fs.existsSync(marker) ? fs.readFileSync(marker) : 'missing');
  });
}
if (!process.env.PATH.includes(home + '/.local/bin') || process.env.HTTPS_PROXY !== 'http://example.invalid:1234' ||
    process.env.CODEX_HOME !== home + '/codex' || process.env.TEST_SECRET !== 'test-' + require('node:path').basename(home)) process.exit(2);
fs.writeFileSync(home + '/args-' + process.pid, JSON.stringify(process.argv.slice(2)));
fs.appendFileSync(home + '/runs', JSON.stringify([process.pid, ...process.argv.slice(3, 5)]) + '\\n');
if ('WORKSTREAM_HOST' in process.env) fs.writeFileSync(home + '/leaked-host', process.env.WORKSTREAM_HOST);
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'probe' }));
setInterval(() => {
  if (!fs.existsSync(home + '/' + id)) return;
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'after-disconnect' } }));
  fs.writeFileSync(home + '/project/.workstream/handoffs/' + id + '.json', JSON.stringify({
    workerId: id, taskId: 'TASK-1', successState: 'success', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'The worker kept running and delivered its result after the original session exited.',
      whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [], salientSummary: 'Finished the job.',
    },
  }));
  process.exit(0);
}, 20);
setTimeout(() => process.exit(1), 30000);
`, { mode: 0o700 });
  const store = new WorkstreamStore({ workspaceRoot: cwd, pluginDataDir: data });
  const runs = () => fs.existsSync(home + '/runs')
    ? fs.readFileSync(home + '/runs', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const owned = new Set<number>();
  function terminate(pid: number) {
    assert.ok(pid > 1 && owned.has(pid));
    const command = spawnSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout.trim();
    if (!command || command === '(node)') return;
    const hostId = command.match(/worker-host\.js (wrk_[\w-]+)/)?.[1];
    assert.ok(command.includes(home) || (hostId && fs.existsSync(store.workerRunDir(hostId))), command);
    try { process.kill(pid, 'SIGKILL'); } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
    }
  }
  async function paused() {
    await until('host paused', () => fs.existsSync(home + '/paused'));
    const pid = Number(fs.readFileSync(home + '/paused', 'utf8'));
    owned.add(pid);
    return pid;
  }
  const servers: ReturnType<typeof spawn>[] = [];
  t.after(async () => {
    for (const child of servers) if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    for (const [pid] of runs()) owned.add(pid);
    if (fs.existsSync(home + '/detached')) owned.add(Number(fs.readFileSync(home + '/detached', 'utf8')));
    if (fs.existsSync(cwd + '/children')) {
      for (const pid of JSON.parse(fs.readFileSync(cwd + '/children', 'utf8'))) owned.add(pid);
    }
    for (const job of jobs()) {
      const info = printJob(job).stdout;
      const pid = Number(info.match(/^\s*pid = (\d+)$/m)?.[1]);
      if (pid && info.includes(job.dir + '/job.plist')) owned.add(pid);
    }
    for (const pid of owned) if (alive(pid)) terminate(pid);
    await until('no processes left', () => [...owned, ...servers.map(p => p.pid!)].every(pid => !alive(pid)));
    const leftovers: string[] = [];
    for (const job of jobs()) {
      const info = printJob(job);
      if (info.status === 0 && info.stdout.includes(job.dir + '/job.plist') &&
          /^\s*state = not running$/m.test(info.stdout) && !/^\s*pid = /m.test(info.stdout)) {
        execFileSync('/bin/launchctl', ['bootout', 'gui/' + uid + '/' + job.label]);
        leftovers.push(job.label);
      }
      await until('launchd removed ' + job.label, () => /Could not find service/.test(printJob(job).stderr));
      if (fs.existsSync(job.dir) && /^\/tmp\/ws-host-[a-zA-Z0-9]{6}$/.test(job.dir)) {
        fs.rmSync(job.dir, { recursive: true, force: true });
        leftovers.push(job.dir);
      }
    }
    fs.rmSync(home, { recursive: true, force: true });
    assert.deepEqual(leftovers, []);
  });

  async function start(ag = false) {
    const child = spawn(process.execPath, ['--import', launchFixture, ag ? server : claude], {
      cwd, detached: true, env: ag ? env : { ...env, CLAUDE_PROJECT_DIR: cwd, WORKSTREAM_PROJECT_DIR: cwd },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    servers.push(child);
    const replies = createInterface({ input: child.stdout });
    const pending = new Map<number, (result: any) => void>();
    replies.on('line', line => {
      const { id, result } = JSON.parse(line);
      pending.get(id)?.(result);
      pending.delete(id);
    });
    replies.on('close', () => pending.forEach(done => done(null)));
    let id = 0;
    async function rpc(method: string, params: object) {
      const result = await new Promise<any>(resolve => {
        pending.set(++id, resolve);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
      assert.ok(result && !result.isError, JSON.stringify(result));
      return result.structuredContent;
    }
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'probe', version: '1' } });
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const call = (name: string, args = {}) => rpc('tools/call', { name, arguments: { workspaceRoot: cwd, ...args } });
    async function launch(role = 'research') {
      const { worker } = await call('spawn_worker', { taskId: 'TASK-1', role, provider: 'codex', model: 'gpt-5', title: 'Test', prompt: 'Run until finished.' });
      const id: string = worker.workerId;
      if (worker.pid) owned.add(worker.pid);
      const marker = path.join(store.workerRunDir(id), 'host.pid');
      const meta = () => store.readWorkerMeta(id)!;
      const owner = fs.readFileSync(marker, 'utf8');
      const host = Number(owner);
      assert.ok(host > 1 && host !== child.pid);
      owned.add(host);
      if (mac && ['', 'tree', 'dock', 'after-spawn'].includes(mode)) {
        const job = jobs().at(-1)!;
        assert.ok(job?.label.includes(id), 'expected a launchd job for ' + id);
        assert.equal(job.mode, 0o700);
        assert.ok(job.once && !job.exposed && !fs.existsSync(job.dir));
        const info = JSON.parse(fs.readFileSync(home + '/job-' + job.label, 'utf8'));
        assert.ok(info.interactive && info.abandon && info.relay && !info.exposed);
        assert.ok(info.pid > 1 && info.pid !== host && !alive(info.pid));
        assert.match(printJob(job).stderr, /Could not find service/);
        assert.ok(!fs.existsSync(home + '/relays'));
      }
      await until('session ID', () => meta().sessionId === 'probe');
      const cli = meta().pid!;
      assert.equal(cli, runs().at(-1)[0]);
      assert.equal(worker.pid, cli);
      const finish = async () => {
        fs.writeFileSync(path.join(home, id), '');
        await until('handoff and cleanup', () => meta().status === 'completed' && !fs.existsSync(marker));
        assert.equal(store.readHandoff(id)?.successState, 'success');
      };
      return { id, host, cli, marker, meta, finish };
    }
    return { child, call, launch };
  }

  async function open(ag = false) {
    const session = await start(ag);
    await session.call('open_workstream', { orchestratorConversationId: 'probe' });
    await session.call('create_task', { title: 'Test' });
    return session;
  }
  const stop = () => JSON.parse(execFileSync(process.execPath, [path.join(root, 'hooks/stop-check.mjs')], {
    env: { ...env, WORKSTREAM_HOST: 'claude-code' }, cwd, encoding: 'utf8',
    input: JSON.stringify({ conversationId: 'probe', workspacePaths: [cwd], continuationActive: false }),
  }));
  return { start, open, store, stop, runs, terminate, owned, home, paused, jobs };
}

describe('worker lifetime', { skip: !fs.existsSync(server) || process.platform === 'win32', concurrency: 3 }, () => {
  it('两个消息入口在运行中切换、保留和清除 Codex 速度档位', async t => {
    const { open, home, runs } = project(t, false, 'other-os');
    const { launch, call } = await open(true);
    const { id, meta, finish } = await launch();
    for (const [name, patch, expected] of [
      ['send_worker_message', { serviceTier: 'fast' }, 'fast'],
      ['app_send_worker_message', {}, 'fast'],
      ['app_send_worker_message', { serviceTier: 'flex' }, 'flex'],
      ['send_worker_message', { serviceTier: null }, undefined],
      ['app_send_worker_message', { serviceTier: 'ultrafast' }, 'ultrafast'],
      ['app_send_worker_message', { serviceTier: null }, undefined],
    ] as const) {
      const { worker } = await call(name, { workerId: id, message: 'Continue', ...patch });
      await until('resumed CLI', () => runs().at(-1)[0] === worker.pid);
      assert.equal(worker.serviceTier, expected);
      assert.equal(meta().serviceTier, expected);
      assert.equal('serviceTier' in meta(), expected !== undefined);
      const args: string[] = JSON.parse(fs.readFileSync(home + '/args-' + worker.pid, 'utf8'));
      assert.deepEqual(args.slice(0, 3), ['exec', 'resume', 'probe']);
      const tiers = args.flatMap((arg, i) => arg.startsWith('service_tier=') ? [args[i - 1], arg] : []);
      assert.deepEqual(tiers, expected ? ['-c', `service_tier="${expected}"`] : []);
    }
    await finish();
  });

  for (const action of ['resume', 'spawn']) {
    it('blocks ' + action + ' while ps cannot identify an orphaned interrupted CLI', async t => {
      const { open, home, runs, terminate } = project(t, false, 'other-os');
      const { launch, call } = await open(true);
      const { id, host, cli, meta } = await launch('implementation');
      terminate(host);
      await until('host exited', () => !alive(host));
      await call('interrupt_worker', { workerId: id });
      const ps = path.join(home, '.local/bin/ps');
      for (const script of ['exit 1', 'echo "$5 invalid-start-time"']) {
        fs.writeFileSync(ps, '#!/bin/sh\n' + script + '\n', { mode: 0o755 });
        if (action === 'resume') {
          await assert.rejects(call('send_worker_message', { workerId: id, message: 'Continue' }), /still stopping/);
        } else {
          await assert.rejects(launch('implementation'), /writing workers run one at a time.*still stopping/);
        }
        assert.equal(meta().status, 'interrupted');
        assert.ok(alive(cli));
        assert.equal(runs().length, 1);
      }
    });
  }

  it('refuses to resume the same interrupted worker while its orphaned CLI is alive', async t => {
    const { open, runs, terminate, owned } = project(t, false, 'other-os');
    const { launch, call } = await open(true);
    const { id, host, cli, marker, meta, finish } = await launch('implementation');
    terminate(host);
    await until('host exited', () => !alive(host));
    await call('interrupt_worker', { workerId: id });
    assert.equal(meta().status, 'interrupted');
    assert.ok(alive(cli));

    const resume = () => call('send_worker_message', { workerId: id, message: 'Continue' });
    await assert.rejects(resume(), /still stopping/);
    assert.equal(meta().status, 'interrupted');
    assert.equal(meta().pid, cli);
    assert.equal(runs().length, 1);

    terminate(cli);
    await until('orphaned CLI exited', () => !alive(cli));
    await resume();
    owned.add(Number(fs.readFileSync(marker, 'utf8')));
    await until('resumed once', () => runs().length === 2);
    assert.deepEqual(runs()[1], [meta().pid, 'resume', 'probe']);
    await finish();
  });

  it('does not overlap a draining writer with its replacement after interrupt', async t => {
    const { open, home, store } = project(t, false, 'other-os');
    const { launch, call } = await open(true);
    fs.writeFileSync(path.join(home, 'watch-writes'), '');
    const writes = () => fs.readFileSync(path.join(store.workspaceRoot, 'writes'), 'utf8').trim().split('\n');
    const first = await launch('implementation');
    await call('interrupt_worker', { workerId: first.id });
    assert.equal(first.meta().status, 'interrupted');
    const replace = () => call('spawn_worker', {
      taskId: 'TASK-1', role: 'implementation', provider: 'codex', model: 'gpt-5',
      title: 'Second', prompt: 'Work until finished.',
    });
    const immediate = await replace().catch(error => {
      assert.match(String(error), /writing workers run one at a time/);
      return null;
    });
    await until('first CLI stopped and ownership released', () => !alive(first.cli) && !fs.existsSync(first.marker));
    assert.equal(Number(fs.readFileSync(path.join(home, 'owner-at-exit-' + first.id), 'utf8')), first.host);
    const { worker } = immediate ?? await replace();
    await until('second CLI wrote to workspace', () => writes().includes(worker.workerId));
    const log = writes();
    const late = log.slice(log.indexOf(worker.workerId)).filter(id => id === first.id);
    t.diagnostic('old CLI writes after replacement: ' + late.length);
    assert.equal(late.length, 0);
    await call('interrupt_worker', { workerId: worker.workerId });
  });

  it('retains all session links from eight concurrent research workers on one task', async t => {
    const { open, store } = project(t, true, 'other-os');
    const { call } = await open(true);
    const replies = await Promise.all(Array.from({ length: 8 }, (_, index) => call('spawn_worker', {
      taskId: 'TASK-1', role: 'research', provider: 'codex', model: 'gpt-5',
      title: 'Research ' + index, prompt: 'Research the same task.',
    })));
    assert.ok(replies.every(({ worker }) => worker.status === 'running' && worker.pid));
    const ids = replies.map(({ worker }) => worker.workerId);
    assert.equal(new Set(ids).size, 8);
    const sessions = store.requireActiveTask('TASK-1').links.flatMap(l => 'session_id' in l ? [l.session_id] : []);
    t.diagnostic('successful dispatches: ' + ids.length + ', session links: ' + sessions.length);
    await Promise.all(ids.map(workerId => call('interrupt_worker', { workerId })));
    await until('all readers stopped', () => ids.every(id => !fs.existsSync(path.join(store.workerRunDir(id), 'host.pid'))));
    assert.equal(sessions.length, 8);
    assert.deepEqual(sessions.sort(), ids.sort());
  });

  for (const scenario of ['resume + resume', 'spawn + resume', 'spawn + alias resume', 'research + review'] as const) {
    it('concurrent hosted ' + scenario, async t => {
      const { open, home, store, runs } = project(t, false, 'other-os');
      const { call } = await open(true);
      const readers = scenario === 'research + review';
      let worktreePath = store.workspaceRoot;
      if (scenario === 'spawn + alias resume') {
        worktreePath = path.join(home, 'alias');
        fs.symlinkSync(store.workspaceRoot, worktreePath, 'dir');
      }
      const resume = (workerId: string) => {
        const timestamp = new Date().toISOString();
        store.saveWorkerMeta({
          workerId, taskId: 'TASK-1', title: workerId, taskSource: 'native', status: 'completed',
          role: 'implementation', provider: 'codex', model: 'gpt-5', reasoningEffort: 'high',
          worktreePath, sessionId: 'probe', orchestratorNotified: true,
          createdAt: timestamp, updatedAt: timestamp, finishedAt: timestamp,
        });
        return call('send_worker_message', { workerId, message: 'Continue' });
      };
      const launch = (role: string) => call('spawn_worker', {
        taskId: 'TASK-1', role, title: role, prompt: 'Work until finished.', provider: 'codex', model: 'gpt-5',
      });
      fs.mkdirSync(home + '/probes');
      const results = await Promise.allSettled(readers ? [launch('research'), launch('review')] : [
        scenario.startsWith('spawn') ? launch('implementation') : resume('wrk_first'), resume('wrk_second'),
      ]);
      const running = store.listWorkers().filter(w => w.status === 'running');
      await until('live worker CLIs', () => runs().length >= running.length);
      const live = runs().filter(([pid]) => alive(pid));
      const errors = results.filter(r => r.status === 'rejected');
      t.diagnostic(JSON.stringify({ running: running.length, live: live.length, rejected: errors.length }));
      assert.equal(running.length, readers ? 2 : 1);
      assert.equal(live.length, running.length);
      assert.ok(running.every(w => live.some(([pid]) => pid === w.pid)));
      assert.equal(errors.length, readers ? 0 : 1);
      if (!readers) assert.match(String(errors[0].reason), /writing workers run one at a time/);
      assert.equal(fs.existsSync(home + '/serialized'), false, 'CLI probes must overlap');
      for (const w of running) await call('interrupt_worker', { workerId: w.workerId });
    });
  }

  for (const mode of ['stdin', 'SIGTERM', 'SIGKILL', 'group', 'tree', 'group-and-tree'] as const) {
    it('survives server exit by ' + mode, async t => {
      const { open, store } = project(t, false, mode === 'group-and-tree' ? 'tree' : '');
      const { child, launch } = await open();
      const { id, host, cli, meta, finish } = await launch();
      const pid = child.pid!;
      if (mode === 'group-and-tree') {
        fs.writeFileSync(path.join(store.workspaceRoot, 'tree'), '');
        await until('test descendants started', () => fs.existsSync(path.join(store.workspaceRoot, 'children')));
      }
      const rows = table();
      assert.deepEqual(rows.find(r => r[0] === pid), [pid, process.pid, pid]);
      assert.deepEqual(rows.find(r => r[0] === host), [host, 1, host]);
      assert.deepEqual(rows.find(r => r[0] === cli), [cli, host, host]);
      if (mac) {
        const [serverIds, hostIds, cliIds] = coalitions(pid, host, cli);
        t.diagnostic(`coalition server=${serverIds} host=${hostIds} cli=${cliIds}`);
        assert.ok(hostIds[0] && cliIds[0] && serverIds[0]);
        assert.notEqual(serverIds[0], hostIds[0]);
        assert.notEqual(serverIds[0], cliIds[0]);
        assert.notEqual(serverIds[1], hostIds[1]);
        assert.notEqual(serverIds[1], cliIds[1]);
      }
      if (mode === 'stdin') child.stdin.end();
      else if (mode === 'group-and-tree') {
        const [member, descendant] = JSON.parse(fs.readFileSync(path.join(store.workspaceRoot, 'children'), 'utf8'));
        assert.deepEqual(rows.filter(r => r[2] === pid).map(r => r[0]).sort(), [pid, member].sort());
        assert.deepEqual(rows.filter(r => r[1] === pid).map(r => r[0]).sort(), [member, descendant].sort());
        assert.ok(rows.some(r => r[0] === descendant && r[2] === descendant));
        process.kill(descendant, 'SIGTERM');
        process.kill(-pid, 'SIGTERM');
        await until('group and tree gone', () => !alive(member) && !alive(descendant));
      } else if (mode === 'group') {
        assert.deepEqual(rows.filter(r => r[2] === pid).map(r => r[0]), [pid]);
        process.kill(-pid, 'SIGTERM');
      } else if (mode === 'tree') {
        assert.deepEqual(rows.filter(r => r[1] === pid), []);
        child.kill('SIGKILL');
      } else child.kill(mode);
      await until('server exit', () => !alive(pid));
      assert.ok(alive(host) && alive(cli));
      assert.equal(meta().status, 'running');
      await finish();
      await until('worker exit', () => !alive(host) && !alive(cli));
      assert.equal(store.readTask('TASK-1')?.status, 'in_review');
      assert.equal(store.readHandoff(id)?.handoff.salientSummary, 'Finished the job.');
    });
  }

  for (const reason of ['other-os', 'unavailable', 'bootstrap', 'late-error', 'timeout', 'denied', 'write-denied', 'wrong-peer', 'before-spawn', 'removal-timeout', 'print-error']) {
    it('uses just one relay on ' + reason, { skip: !mac }, async t => {
      const { open, home, runs, jobs } = project(t, true, reason);
      const { child, launch } = await open();
      const { host, cli, finish } = await launch();
      assert.equal(jobs().length, reason === 'other-os' ? 0 : 1);
      assert.ok(fs.existsSync(home + '/relays'), 'expected a relay for ' + reason);
      assert.equal(fs.readFileSync(home + '/relays', 'utf8'), 'relay\n');
      if (['timeout', 'denied', 'write-denied'].includes(reason)) {
        const checking = Number(fs.readFileSync(home + '/checking', 'utf8'));
        assert.ok(!alive(checking));
      }
      assert.equal(fs.readFileSync(home + '/dispatched', 'utf8'), host + ' ');
      if (reason === 'before-spawn') assert.ok(fs.existsSync(home + '/before-spawn'));
      if (reason === 'removal-timeout' || reason === 'print-error') {
        const abandoned = Number(fs.readFileSync(home + '/detached', 'utf8'));
        assert.ok(!alive(abandoned) && abandoned !== host);
      } else assert.ok(!fs.existsSync(home + '/detached'));
      for (const job of jobs()) assert.match(printJob(job).stderr, /Could not find service/);
      const [a, b, c] = coalitions(child.pid!, host, cli);
      assert.equal(a[0], b[0]);
      assert.equal(a[0], c[0]);
      await finish();
      assert.equal(runs().length, 1);
    });
  }

  for (const mode of ['dock', 'after-spawn']) {
    it(mode === 'dock' ? 'removes the job before dispatch so Dock cannot unload the host'
      : 'uses the detached host if the relay crashes immediately after spawn', { skip: !mac }, async t => {
      const { open, jobs, home, runs } = project(t, true, mode);
      const { child, launch } = await open();
      const { host, cli, finish } = await launch();
      assert.equal(host, Number(fs.readFileSync(home + '/detached', 'utf8')));
      assert.equal(fs.readFileSync(home + '/dispatched', 'utf8'), host + ' ');
      const [serverIds, hostIds, cliIds] = coalitions(child.pid!, host, cli);
      assert.notEqual(serverIds[0], hostIds[0]);
      assert.deepEqual(hostIds, cliIds);
      const [job] = jobs();
      const result = spawnSync('/bin/launchctl', ['bootout', 'gui/' + uid + '/' + job.label], { encoding: 'utf8' });
      assert.equal(result.status, 3);
      assert.match(result.stderr, /No such process/);
      assert.ok(alive(host) && alive(cli));
      const priorities = execFileSync('ps', ['-o', 'pid=,ppid=,pri=,nice=', '-p', [host, cli].join(',')], { encoding: 'utf8' });
      t.diagnostic('PID PPID PRI NI ' + priorities.trim());
      const rows = priorities.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
      assert.equal(rows.length, 2);
      for (const [pid, parent, , nice] of rows) {
        assert.equal(parent, pid === host ? 1 : host);
        assert.equal(nice, 0);
      }
      await finish();
      assert.equal(runs().length, 1);
    });
  }

  it('keeps the host when the server exits before its reply', async t => {
    const { open, home, paused, store } = project(t, true);
    const { child, call } = await open();
    fs.writeFileSync(home + '/pause', '');
    const disconnected = assert.rejects(call('spawn_worker', {
      taskId: 'TASK-1', provider: 'codex', title: 'Work', prompt: 'Continue after server exit.',
    }));
    const host = await paused();
    child.kill('SIGKILL');
    await disconnected;
    assert.deepEqual(table().find(r => r[0] === host), [host, 1, host]);
    fs.rmSync(home + '/pause');
    await until('session established', () => store.listWorkers()[0]?.sessionId === 'probe');
    const [{ workerId, pid }] = store.listWorkers();
    fs.writeFileSync(home + '/' + workerId, '');
    await until('host closed', () => !alive(host) && !alive(pid!));
    assert.equal(store.readWorkerMeta(workerId)?.status, 'completed');
  });

  it('queues a stop while launchd is still starting the host', { skip: !mac }, async t => {
    const { open, home, paused } = project(t, true, 'preflight');
    const { call, launch } = await open();
    const { id, marker, meta } = await launch();
    const stop = () => call('interrupt_worker', { workerId: id });
    await stop();
    await until('first host stopped', () => !fs.existsSync(marker));
    fs.writeFileSync(home + '/pause', '');
    const pending = call('send_worker_message', { workerId: id, message: 'Continue' });
    const host = await paused();
    await stop();
    fs.rmSync(home + '/pause');
    await pending;
    await until('queued stop delivered', () => !alive(host) && !fs.existsSync(marker));
    assert.equal(meta().failureReason, 'interrupted');
    assert.ok(!fs.existsSync(home + '/relays'));
  });

  it('forwards a launch interrupt, rejects duplicate resumes and reports early host exit', async t => {
    const { open, home, paused, stop } = project(t, true);
    const { call, launch } = await open();
    const { id, marker, meta } = await launch();
    const interrupt = () => call('interrupt_worker', { workerId: id });
    const resume = () => call('send_worker_message', { workerId: id, message: 'Continue' });
    await interrupt();
    await until('stopped', () => !fs.existsSync(marker));
    fs.writeFileSync(home + '/pause', '');
    const pending = resume();
    const host = await paused();
    await assert.rejects(resume(), /already being resumed/);
    await interrupt();
    fs.rmSync(home + '/pause');
    await pending;
    await until('stopped during launch', () => !alive(host));
    assert.equal(meta().failureReason, 'interrupted');
    assert.deepEqual(stop(), {});
    fs.writeFileSync(home + '/pause', '');
    fs.rmSync(home + '/paused');
    fs.writeFileSync(home + '/abort', '');
    await assert.rejects(resume(), /could not be started/);
  });

  it('reconciles a dead host and CLI on the first snapshot, reports once and resumes', async t => {
    const { open, store, stop, runs, terminate, owned } = project(t);
    const { call, launch } = await open();
    const { id, host, cli, meta, finish, marker } = await launch('implementation');
    const snapshot = async () => (await call('app_get_snapshot')).workers.find((w: WorkerRunMeta) => w.workerId === id);
    const original = meta();
    store.saveWorkerMeta({ ...original, pid: absent });
    assert.equal((await snapshot()).status, 'running', 'host collecting the last output');
    store.saveWorkerMeta(original);
    const worktree = meta().worktreePath;
    const logs = store.readWorkerLogs(id, 100);
    terminate(host);
    await until('dead host', () => !alive(host));
    assert.equal((await snapshot()).status, 'running');
    assert.ok(alive(cli));
    terminate(cli);
    await until('dead CLI', () => !alive(cli));
    const worker = await snapshot();
    assert.equal(worker.status, 'interrupted');
    assert.equal(worker.failureReason, 'process_exited_unexpectedly');
    assert.ok(worker.finishedAt && !worker.orchestratorNotified);
    assert.equal(meta().sessionId, 'probe');
    assert.ok(worktree && fs.existsSync(worktree) && meta().worktreePath === worktree);
    assert.deepEqual(store.readWorkerLogs(id, 100).slice(0, logs.length), logs);
    assert.match(stop().reason, new RegExp(id + '.*send_worker_message'));
    assert.equal((await call('list_workers')).workers[0].orchestratorNotified, true);
    assert.deepEqual(stop(), {});
    const other = await launch('implementation');
    await other.finish();
    await call('send_worker_message', { workerId: id, message: 'Continue' });
    owned.add(Number(fs.readFileSync(marker, 'utf8')));
    await until('resumed', () => runs().length === 3);
    assert.deepEqual(runs()[2], [meta().pid, 'resume', 'probe']);
    await finish();
  });

  it('keeps the detached host attribution when Antigravity takes over from Claude Code', async t => {
    const { open, start, store, home } = project(t);
    const cc = await open();
    const { id, host, finish } = await cc.launch();
    assert.notEqual(host, cc.child.pid);
    await finish();
    assert.ok(!fs.existsSync(home + '/leaked-host'));

    const ag = await start(true);
    await ag.call('take_over_workstream', { orchestratorConversationId: 'next' });
    await ag.call('send_worker_message', { workerId: id, message: 'Continue here' });
    await finish();
    const events = store.readWorkerLogs(id).map(line => JSON.parse(line));
    assert.deepEqual(events.filter(e => e.type?.startsWith('orchestrator_')).map(e => [e.type, e.host]), [
      ['orchestrator_brief', 'claude-code'], ['orchestrator_rework', 'antigravity'],
    ]);
    for (const session of [cc, ag]) {
      const { transcript } = await session.call('app_get_worker_transcript', { workerId: id });
      assert.deepEqual(transcript.rounds.map((r: TranscriptRound) => r.prompt.host), ['claude-code', 'antigravity']);
    }
  });

  for (const mode of ['', 'other-os']) {
    it('keeps Antigravity CLI output and handoff after MCP disconnect ' + (mode || 'default'), async t => {
      const { open, start, store, jobs } = project(t, false, mode);
      const { child, launch } = await open(true);
      const { id, host, cli, finish } = await launch();
      if (mode) assert.equal(jobs().length, 0);
      if (mode) process.kill(-child.pid!, 'SIGTERM');
      else child.stdin.end();
      await until('MCP closed', () => !alive(child.pid!));
      assert.ok(alive(host) && alive(cli));
      const { call } = await start(true);
      const list = async () => (await call('list_workers', { workerId: id })).workers[0];
      assert.equal((await list()).status, 'running');
      await finish();
      assert.equal((await list()).status, 'completed');
      assert.match(store.readWorkerLogs(id).join(''), /after-disconnect/);
    });
  }

  it('tracks each detached CLI separately across hosts and reconciles on list_workers', async t => {
    const { start, open, terminate, store } = project(t);
    const { child, launch } = await open(true);
    const first = await launch();
    const second = await launch();
    await first.finish();
    assert.ok(alive(child.pid!) && fs.existsSync(second.marker));
    const { call } = await start();
    const list = async () => (await call('list_workers', { workerId: second.id })).workers[0];
    const original = second.meta();
    store.saveWorkerMeta({ ...original, pid: absent });
    assert.equal((await list()).status, 'running', 'the other server still owns the turn');
    store.saveWorkerMeta(original);
    child.kill('SIGKILL');
    await until('dead server', () => !alive(child.pid!));
    assert.equal((await list()).status, 'running');
    terminate(second.host);
    await until('dead host', () => !alive(second.host));
    terminate(second.cli);
    await until('dead CLI', () => !alive(second.cli));
    assert.equal((await list()).status, 'interrupted');
    assert.equal(fs.existsSync(second.marker), false);
  });
});

it('recovers after an uncaught exception in the worker host', {
  skip: !fs.existsSync(server) || process.platform === 'win32',
}, async t => {
  const { open, home, runs, terminate, owned } = project(t, true);
  fs.appendFileSync(home + '/gate.mjs', `
    if (process.argv[1]?.endsWith('/worker-host.js')) {
      process.once('exit', code => fs.writeFileSync(home + '/exit-' + process.pid, String(code)));
      setInterval(() => {
        if (fs.existsSync(home + '/crash-' + process.pid)) throw new Error('Injected host crash');
      }, 20).unref();
    }
  `);
  const { call, launch } = await open();
  const { id, host, cli, marker, meta, finish } = await launch();
  fs.writeFileSync(home + '/crash-' + host, '');
  await until('host crashed', () => !alive(host));
  assert.equal(fs.readFileSync(home + '/exit-' + host, 'utf8'), '1');
  assert.equal(meta().status, 'running');
  terminate(cli);
  await until('CLI exited', () => !alive(cli));

  const { workers } = await call('app_get_snapshot');
  assert.equal(workers[0].status, 'interrupted');
  assert.equal(workers[0].failureReason, 'process_exited_unexpectedly');
  assert.equal(fs.existsSync(marker), false);
  await call('send_worker_message', { workerId: id, message: 'Continue' });
  const resumedHost = Number(fs.readFileSync(marker, 'utf8'));
  owned.add(resumedHost);
  await until('session resumed', () => runs().length === 2);
  assert.deepEqual(runs()[1], [meta().pid, 'resume', 'probe']);
  await finish();
  await until('resumed host exited', () => !alive(resumedHost));
});

const absent = 2147483647;

function record(t: TestContext) {
  const { store } = project(t);
  store.initializeProject();
  const workerId = 'wrk_previous';
  const run = store.workerRunDir(workerId);
  const marker = path.join(run, 'host.pid');
  const now = new Date().toISOString();
  const save = (changes: Partial<WorkerRunMeta> = {}) => store.saveWorkerMeta({
    workerId, taskId: 'TASK-1', taskSource: 'native', role: 'implementation', title: 'Work',
    provider: 'codex', model: 'test', reasoningEffort: 'high', pid: absent, status: 'running',
    createdAt: now, updatedAt: now, orchestratorNotified: false, ...changes,
  }, { preserveUpdatedAt: true });
  save();
  const check = () => {
    const expected = store.readWorkerMeta(workerId);
    assert.deepEqual(store.listWorkers()[0], expected);
    assert.deepEqual(store.readWorkerMeta(workerId), expected);
  };
  return { store, marker, run, save, check };
}

it('skips legacy, starting, native and non-running records', t => {
  const { marker, save, check } = record(t);
  const probes = t.mock.method(process, 'kill', () => false);
  check();
  for (const bad of ['', 'server:', '0', '-1', 'server:invalid']) {
    fs.writeFileSync(marker, bad);
    check();
  }
  fs.writeFileSync(marker, String(absent));
  for (const pid of [null, undefined, 0, -1]) {
    save({ pid });
    check();
  }
  save({ native: true });
  check();
  save({ provider: 'antigravity', pid: null });
  check();
  for (const status of ['pending', 'waiting', 'completed', 'failed', 'interrupted'] as const) {
    save({ status });
    check();
  }
  assert.equal(probes.mock.callCount(), 0);
});

it('protects a release, the retry gap and an owner draining output', t => {
  const { run, marker, check, save } = record(t);
  fs.writeFileSync(marker, String(absent));
  fs.writeFileSync(path.join(run, 'release'), String(absent));
  check();
  fs.rmSync(path.join(run, 'release'));
  fs.writeFileSync(marker, 'server:' + process.pid);
  check();
  save({ autoRetryCount: 1, latestActivity: 'Auto-retrying (1/1)...' });
  check();
});

it('keeps the new turn or result if the PID, owner or status changes before write', t => {
  for (const change of ['pid', 'owner', 'status']) {
    const { marker, store, check, save } = record(t);
    fs.writeFileSync(marker, String(absent));
    const read = store.readWorkerMeta.bind(store);
    t.mock.method(store, 'readWorkerMeta', (id: string) => {
      if (change === 'owner') fs.writeFileSync(marker, 'server:' + process.pid);
      else save(change === 'pid' ? { pid: process.pid } : { status: 'completed' });
      return read(id);
    }, { times: 1 });
    const listed = store.listWorkers()[0];
    assert.deepEqual(listed, read(listed.workerId));
    assert.equal(listed.status, change === 'status' ? 'completed' : 'running');
    if (change === 'pid') assert.equal(listed.pid, process.pid);
    else check();
  }
});

it('distinguishes an absent interrupted CLI from an unavailable or timed out ps and EPERM', t => {
  const { store } = record(t);
  const meta: WorkerRunMeta = { ...store.readWorkerMeta('wrk_previous')!, status: 'interrupted', pid: process.pid };
  const old = process.env.PATH;
  try {
    process.env.PATH = store.workspaceRoot;
    assert.equal(hasLiveInterruptedCli({ ...meta, pid: absent }), false);
    assert.equal(hasLiveInterruptedCli({ ...meta, failureReason: 'process_exited_unexpectedly' }), false);
    assert.equal(hasLiveInterruptedCli({ ...meta, status: 'completed', archived: true }), false);
    assert.equal(hasLiveInterruptedCli({ ...meta, status: 'failed' }), false);
    assert.equal(hasLiveInterruptedCli(meta), true, 'ps unavailable');
    t.mock.method(process, 'kill', () => { throw Object.assign(new Error(), { code: 'EPERM' }); }, { times: 1 });
    assert.equal(hasLiveInterruptedCli(meta), true, 'permission denied');
    fs.writeFileSync(path.join(store.workspaceRoot, 'ps'), '#!/bin/sh\nexec /bin/sleep 3\n', { mode: 0o755 });
    assert.equal(hasLiveInterruptedCli(meta), true, 'ps timeout');
  } finally {
    process.env.PATH = old;
  }
});

it('keeps unknown owners on permission or ps errors, and detects PID reuse', t => {
  const { marker, store, check, save } = record(t);
  fs.writeFileSync(marker, String(process.pid));
  t.mock.method(process, 'kill', () => { throw Object.assign(new Error(), { code: 'EPERM' }); }, { times: 1 });
  check();
  const old = process.env.PATH;
  try {
    process.env.PATH = store.workspaceRoot;
    check();
    fs.writeFileSync(marker, String(absent));
    save({ pid: process.pid, updatedAt: '2001-01-01T00:00:00Z' });
    check();
  } finally {
    process.env.PATH = old;
  }
  fs.writeFileSync(marker, String(process.pid));
  assert.equal(store.listWorkers()[0].status, 'interrupted');
});
