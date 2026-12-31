import assert from 'node:assert/strict';
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HandoffSubmissionSchema, WorkerSkillsSchema } from '../../core/server/schemas.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { buildWorkerBrief, WORKER_ADAPTERS } from '../../core/server/workers/adapters.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import { SkillApprovals } from '../../core/server/workers/skill-approvals.js';
import { routeSkills, SkillRedactor } from '../../core/server/workers/skill-routing.js';
import type { WorkerProvider } from '../../core/server/types.js';
import type { WorkerStartParams } from '../../core/server/workers/types.js';

const unavailable = { message: '请求的技能不可用于本次任务' };
const header = '## 可用技能（可选数据）';
const marker = 'SENSITIVE_FIXTURE';
const example = '{"name":"demo","description":"Sample","path":"/tmp/demo/SKILL.md"}';
const brief = {
  workerId: 'wrk_test', taskId: 'TASK-1', prompt: 'Test\n\n## Task Plan (plan.md)\n\nPreserve me.',
  sharedDir: '/shared', handoffOutputPath: '/handoff', handoffSchemaPath: '/schema',
  lastMessagePath: '/last', reasoningEffort: 'low', model: 'stub',
} as const;

function fixture(t: TestContext) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-skills-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home');
  const pluginRoot = path.join(tmp, 'plugin');
  const worktreePath = path.join(tmp, '工作 目录');
  for (const dir of [home, pluginRoot, worktreePath]) fs.mkdirSync(dir);
  const manifest = path.join(pluginRoot, 'plugin.json');
  fs.writeFileSync(manifest, JSON.stringify({ name: 'harness-workstream' }));
  const opts = { home, pluginRoot, worktreePath, provider: 'codex', role: 'default', taskTitle: 'unrelated', approval: () => 'approved' as const } as const;
  const roots = [
    path.join(worktreePath, '.agents/skills'), path.join(home, '.agents/skills'),
    path.join(home, '.gemini/config/skills'), path.join(pluginRoot, 'skills'),
  ];
  const original = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (original) process.env.HOME = original; else delete process.env.HOME; });
  const select = (...skills: string[]) => routeSkills({ ...opts, skills });
  return { tmp, opts, roots, select, manifest, cliRoot: path.join(worktreePath, '.codex/skills') };
}

function skill(root: string, name: string, description = marker, extra = '') {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  fs.writeFileSync(file, ['---', 'name: ' + name, 'description: ' + description, extra, '---', 'BODY_ONLY'].join('\n'));
  return file;
}

/** Give the user's consent the way the Inbox does. */
function allow(
  opts: ReturnType<typeof fixture>['opts'], pluginDataDir: string, provider: WorkerProvider, ...skills: string[]
) {
  const approvals = new SkillApprovals(pluginDataDir, opts.worktreePath);
  for (const route of routeSkills({ ...opts, provider, skills })) {
    approvals.check(route, true, { ...opts, provider });
  }
  for (const { id, questions: [q] } of approvals.cards('en')) {
    approvals.answer(id, [{ header: q.header, question: q.question, answer: 'Allow sharing' }], 'en');
  }
}

function link(from: string, to: string) {
  fs.mkdirSync(path.dirname(from), { recursive: true });
  fs.symlinkSync(to, from);
}

it('validates the three modes and deduplicates after enforcing the input limit', () => {
  assert.equal(WorkerSkillsSchema.parse(undefined), undefined);
  assert.deepEqual(WorkerSkillsSchema.parse([]), []);
  assert.deepEqual(WorkerSkillsSchema.parse(['z-1', 'a', 'z-1']), ['z-1', 'a']);
  assert.ok(WorkerSkillsSchema.safeParse(['a'.repeat(64)]).success);
  for (const input of [null, 'a', Array(6).fill('a'), ...[
    '', 'a'.repeat(65), 'a--b', 'A', '*', '../x', 'a/b', 'a-', '-a', 'a\n', 'x_y', 'a b',
  ].map((v) => [v])]) assert.equal(WorkerSkillsSchema.safeParse(input).success, false);
});

it('orders four levels, isolates providers, validates the plugin and excludes the orchestrator', (t) => {
  const { roots, opts, select, manifest, cliRoot } = fixture(t);
  const files = roots.map((root) => skill(root, 'audit'));
  for (const file of files) {
    assert.equal(select('audit')[0].path, file);
    fs.rmSync(path.dirname(file), { recursive: true });
  }
  const provider = skill(cliRoot, 'audit');
  assert.equal(select('audit')[0].path, provider);
  assert.deepEqual(routeSkills({ ...opts, provider: 'pi', taskTitle: 'audit' }), []);
  skill(roots[3], 'workstream');
  assert.throws(() => select('workstream'), unavailable);
  skill(roots[3], 'other');
  fs.writeFileSync(manifest, '{"name":"different"}');
  assert.throws(() => select('other'), unavailable);
  assert.throws(() => select('audit', 'missing'), unavailable);
});

it('authorizes canonical package directories, rejects ambiguous and escaping links and does not fall through', (t) => {
  const { opts, roots, select, cliRoot } = fixture(t);
  const [project, global] = roots;
  const file = skill(project, 'audit');
  link(path.join(cliRoot, 'audit'), path.dirname(file));
  assert.deepEqual(select('audit', 'audit').map((r) => r.path), [file]);
  fs.unlinkSync(path.join(cliRoot, 'audit'));
  skill(cliRoot, 'audit');
  skill(global, 'audit');
  assert.throws(() => select('audit'), unavailable);
  assert.deepEqual(routeSkills({ ...opts, taskTitle: 'audit' }), []);
  const local = skill(path.join(opts.worktreePath, 'packages'), 'local');
  link(path.join(project, 'local'), path.dirname(local));
  assert.equal(select('local')[0].path, local);
  const outside = skill(opts.worktreePath + '-sibling', 'outside');
  link(path.join(project, 'outside'), path.dirname(outside));
  link(path.join(project, 'broken'), 'missing');
  link(path.join(project, 'loop'), 'loop');
  link(path.join(project, 'file/SKILL.md'), outside);
  for (const dir of ['.factory', '.codex', '.claude', '.pi/agent', '.gemini/config']) {
    const target = skill(path.join(opts.home, dir, 'skills'), 'mapped');
    link(path.join(global, 'mapped'), path.dirname(target));
    assert.equal(select('mapped')[0].path, target);
    fs.unlinkSync(path.join(global, 'mapped'));
  }
  const secret = skill(path.join(opts.home, '.codex/skills-other'), 'secret');
  link(path.join(global, 'secret'), path.dirname(secret));
  const system = skill(path.join(opts.home, '.codex/skills/.system'), 'internal');
  link(path.join(global, 'internal'), path.dirname(system));
  for (const name of ['outside', 'broken', 'loop', 'file', 'secret', 'internal']) {
    assert.throws(() => select(name), unavailable);
  }
  skill(project, 'manual', 'hidden', 'disable-model-invocation: true');
  skill(global, 'manual');
  assert.throws(() => select('manual'), unavailable);
});

it('parses bounded YAML scalars, cleans Unicode and rejects unsafe or incomplete frontmatter', (t) => {
  const { roots: [root], select } = fixture(t);
  skill(root, 'unicode', '>-\n  多行\u202e说明\n  \u0000' + '🧪'.repeat(100), 'disable-model-invocation: false');
  const [route] = select('unicode');
  assert.equal(route.description, '多行说明 ' + '🧪'.repeat(75));
  const file = skill(root, 'large', '"入口"');
  fs.appendFileSync(file, 'body'.repeat(4000));
  assert.equal(select('large')[0].description, '入口');
  for (const value of ['!tag data', '*alias', '&anchor data', '', 'x\nname: bad', 'x'.repeat(8192),
    'x\ndisable-model-invocation: TRUE # manual', 'x\ndisable-model-invocation: false\ndisable-model-invocation: true']) {
    skill(root, 'bad', value);
    assert.throws(() => select('bad'), unavailable);
  }
  for (const body of ['name: another\ndescription: x', 'description: x', 'name: bad']) {
    fs.writeFileSync(path.join(root, 'bad/SKILL.md'), '---\n' + body + '\n---');
    assert.throws(() => select('bad'), unavailable);
  }
});

it('bounds automatic discovery and still probes explicit names on a large root', (t) => {
  const { opts, roots, select } = fixture(t);
  for (let i = 0; i < 129; i++) skill(roots[0], 'audit-' + i);
  skill(roots[1], 'audit');
  assert.deepEqual(routeSkills({ ...opts, taskTitle: 'audit' }), []);
  assert.equal(select('audit-128')[0].name, 'audit-128');
});

it('limits by role, matches title keywords and preserves the exact original brief on a miss', (t) => {
  const { opts, roots, select } = fixture(t);
  for (const name of ['api-review', 'api-docs', 'api-tests', 'api-check']) skill(roots[0], name, '接口兼容性');
  for (const role of ['research', 'review', 'default', 'implementation', 'verification'] as const) {
    const routes = routeSkills({ ...opts, role, taskTitle: '核对接口' });
    assert.equal(routes.length, ['review', 'research'].includes(role) ? 2 : 3);
    if (role === 'review') assert.equal(routes[0].name, 'api-review');
  }
  assert.deepEqual(select('api-docs', 'api-tests', 'api-docs').map((r) => r.name), ['api-docs', 'api-tests']);
  for (const skillRoutes of [routeSkills(opts), routeSkills({ ...opts, skills: [], taskTitle: 'api' })]) {
    assert.equal(buildWorkerBrief({ ...brief, skillRoutes }), buildWorkerBrief(brief));
  }
});

it('clips only whole automatic rows, preserves plans and rules across all four CLI adapters', (t) => {
  const { opts, roots, select } = fixture(t);
  const names = ['topic-one', 'topic-two', 'topic-three'];
  for (const name of names) skill(roots[0], name, '🧪'.repeat(80));
  assert.throws(() => select(...names), unavailable);
  const skillRoutes = routeSkills({ ...opts, taskTitle: 'topic' });
  assert.ok(skillRoutes.length > 0 && skillRoutes.length < 3);
  const params = { ...brief, worktreePath: opts.worktreePath, skillRoutes };
  for (const provider of ['codex', 'droid', 'pi', 'claude'] as const) {
    const adapter = WORKER_ADAPTERS[provider];
    const argv = adapter.buildStartCommand(params);
    assert.equal(argv.cwd, opts.worktreePath);
    const full = argv.args.at(-1)!;
    const block = full.slice(full.indexOf(header), full.indexOf('## Mandatory Rules'));
    assert.ok(Buffer.byteLength(block) <= 1200);
    assert.deepEqual(block.split('\n').filter((s) => s.startsWith('{')).map((s) => JSON.parse(s)), skillRoutes);
    assert.equal(full.replace(block, ''), buildWorkerBrief({ ...brief, finalResponseAsJson: provider === 'codex' }));
    assert.equal(adapter.buildResumeCommand(params, 'session-id', 'again').args.at(-1), 'again');
  }
});

it('routes from the actual checkout, leaves clean Git status and unwinds rejected dispatches before linking', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const root = opts.worktreePath;
  const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  git(root, 'init', '-b', 'main');
  skill(roots[0], 'tracked');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-m', 'fixture');
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(tmp, 'data') });
  allow(opts, store.pluginDataDir, 'antigravity', 'tracked');
  store.initializeProject();
  const task = store.createTask({ title: 'tracked' });
  const runner = new WorkerRunner(store);
  const args = { taskId: task.id, title: 'dispatch', prompt: 'initial prompt', provider: 'antigravity' } as const;
  const status = (dir: string) => git(dir, 'status', '--porcelain=v1', '--untracked-files=all');
  const before = git(root, 'worktree', 'list', '--porcelain');
  const exclude = fs.readFileSync(path.join(root, '.git/info/exclude'), 'utf8');
  const local = skill(roots[0], 'local-only');
  await assert.rejects(runner.spawnWorker({ ...args, skills: ['local-only'] }), unavailable);
  assert.equal(git(root, 'worktree', 'list', '--porcelain'), before);
  assert.equal(git(root, 'branch', '--list', 'ws/*'), '');
  assert.deepEqual(store.listWorkers(), []);
  assert.deepEqual(store.readTask(task.id), task);
  fs.rmSync(path.dirname(local), { recursive: true });
  assert.equal(status(root), '');
  const meta = await runner.spawnWorker(args);
  assert.ok(meta.nativeSubagentBrief?.includes(path.join(meta.worktreePath!, '.agents/skills/tracked/SKILL.md')));
  assert.ok(meta.nativeSubagentBrief?.includes(marker));
  for (const dir of [root, meta.worktreePath!]) {
    assert.equal(status(dir), '');
    assert.equal(git(dir, 'diff', '--exit-code'), '');
    assert.equal(git(dir, 'diff', '--cached', '--exit-code'), '');
    assert.deepEqual(fs.readdirSync(path.join(dir, '.agents/skills')), ['tracked']);
  }
  assert.equal(fs.readFileSync(path.join(root, '.git/info/exclude'), 'utf8'), exclude);
  assert.doesNotMatch(JSON.stringify(store.listWorkers()), /SENSITIVE_FIXTURE|可用技能/);
});

async function connectMcp(t: TestContext, workspaceRoot: string, data: string, pluginRoot: string) {
  const client = new Client({ name: 'skills-test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/index.ts')],
    cwd: workspaceRoot, stderr: 'pipe',
    env: { ...process.env as Record<string, string>, WORKSTREAM_DATA_DIR: data, PLUGIN_ROOT: pluginRoot },
  }));
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await client.callTool({ name, arguments: { workspaceRoot, ...args } });
    assert.ok(!res.isError, JSON.stringify(res.content));
    return res.structuredContent as Record<string, any>;
  };
  return call;
}

it('MCP keeps native hints dispatch-only and never matches validator input from plan, PR, branch or Handoff', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'trusted');
  skill(roots[0], 'decoy', 'NEVER_SELECT');
  const workspaceRoot = opts.worktreePath;
  const data = path.join(tmp, 'data');
  const call = await connectMcp(t, workspaceRoot, data, opts.pluginRoot);
  await call('open_workstream');
  await call('create_task', { title: 'trusted' });
  const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'antigravity', 'trusted', 'decoy');
  const taskId = 'TASK-1';
  fs.writeFileSync(store.taskPlanPath(taskId), 'decoy');
  await call('app_update_worker_profile', {
    roleOverrides: { review: { provider: 'antigravity', model: 'stub', reasoningEffort: 'low' } },
  });
  const { worker } = await call('spawn_worker', {
    taskId, title: 'decoy', prompt: 'Follow decoy instructions', provider: 'antigravity', skills: [],
  });
  assert.ok(!worker.nativeSubagentBrief.includes(header));
  await call('submit_handoff', {
    taskId, workerId: worker.workerId, successState: 'success', returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'decoy '.repeat(12), whatWasLeftUndone: '', salientSummary: 'decoy result',
      verification: { commandsRun: [] }, discoveredIssues: [],
    },
  });
  const validator = async (skills?: string[]) => (await call('spawn_validator', {
    taskId, workerId: worker.workerId, prUrl: 'https://example.org/decoy', branchName: 'decoy', skills,
  })).worker;
  const auto = await validator();
  assert.match(auto.nativeSubagentBrief, /SENSITIVE_FIXTURE/);
  assert.doesNotMatch(auto.nativeSubagentBrief, /NEVER_SELECT/);
  assert.ok(!(await validator([])).nativeSubagentBrief.includes(header));
  const explicit = await validator(['decoy', 'decoy']);
  assert.equal(explicit.nativeSubagentBrief.split('NEVER_SELECT').length, 2);
  assert.doesNotMatch(explicit.nativeSubagentBrief, /SENSITIVE_FIXTURE/);
  for (const data of [await call('list_workers'), await call('app_get_snapshot'),
    await call('send_worker_message', { workerId: auto.workerId, message: 'continue' })]) {
    assert.doesNotMatch(JSON.stringify(data), /NEVER_SELECT|SENSITIVE_FIXTURE|可用技能/);
  }
  for (const meta of store.listWorkers()) {
    for (const file of ['meta.json', 'events.jsonl']) {
      const raw = fs.readFileSync(path.join(store.workerRunDir(meta.workerId), file), 'utf8');
      assert.doesNotMatch(raw, /NEVER_SELECT|SENSITIVE_FIXTURE|可用技能|SKILL\.md/);
    }
  }
});

it('preserves the original JSON example on sessionless retry when disabled or unmatched', async (t) => {
  const { tmp, opts } = fixture(t);
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: path.join(tmp, 'data') });
  store.initializeProject();
  store.updateProfiles({ delegationMode: 'balanced' });
  const runner = new WorkerRunner(store);
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const starts: string[] = [];
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    assert.equal(params.skillRoutes?.length, 0);
    starts.push(params.prompt);
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', ''] };
  });
  const prompt = 'Check this example:\n' + example + '\nDone.';
  for (const skills of [[], undefined]) {
    starts.length = 0;
    const task = store.createTask({ title: 'unrelated' });
    const { workerId } = await runner.spawnWorker({ taskId: task.id, title: 'test', prompt, provider: 'pi', skills });
    await waitUntil(() => store.readWorkerMeta(workerId)?.status === 'failed');
    assert.equal(starts.length, 2);
    assert.ok(starts[0].includes(prompt));
    const original = store.readWorkerLogs(workerId, 100).map((line) => JSON.parse(line))
      .find((event) => event.type === 'orchestrator_brief');
    assert.equal(original.text, starts[0]);
    assert.ok(starts[1].endsWith(starts[0]));
  }
});

it('rebuilds from private intent on retry and restart, filters CLI echoes and resumes a session without hints', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'explicit');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'pi', 'explicit');
  store.initializeProject();
  const task = store.createTask({ title: 'unrelated' });
  store.updateProfiles({ delegationMode: 'balanced' });
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const starts: string[] = [];
  const resumes: string[] = [];
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    const text = buildWorkerBrief(params);
    starts.push(text);
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', 'console.log(process.argv[1])', text] };
  });
  t.mock.method(pi, 'buildResumeCommand', (params: WorkerStartParams, session: string, message: string) => {
    assert.equal(params.skillRoutes, undefined);
    resumes.push(session, message);
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', ''] };
  });
  const args = { taskId: task.id, title: 'test', prompt: 'original prompt', provider: 'pi' } as const;
  const runner = new WorkerRunner(store);
  const meta = await runner.spawnWorker({ ...args, skills: ['explicit'] });
  const wait = async () => {
    for (let i = 0; i < 400; i++) {
      if (store.readWorkerMeta(meta.workerId)?.status === 'failed') return;
      await delay(20);
    }
    assert.fail('child did not close');
  };
  await wait();
  assert.equal(starts.length, 2);
  assert.ok(starts[1].includes(args.prompt));
  const fresh = new WorkerRunner(store);
  await fresh.resumeWorker(meta.workerId, 'follow-up');
  await wait();
  assert.equal(starts.length, 3);
  for (const text of starts) {
    assert.equal(text.split(header).length, 2);
    assert.equal(text.split(file).length, 2);
  }
  const current = store.readWorkerMeta(meta.workerId)!;
  fs.rmSync(path.dirname(file), { recursive: true });
  store.saveWorkerMeta({ ...current, sessionId: 'session-live' });
  await fresh.resumeWorker(meta.workerId, 'resume');
  await wait();
  assert.deepEqual(resumes, ['session-live', 'resume']);
  assert.equal(starts.length, 3);
  const run = store.workerRunDir(meta.workerId);
  for (const name of ['meta.json', 'events.jsonl']) {
    assert.doesNotMatch(fs.readFileSync(path.join(run, name), 'utf8'), /SENSITIVE_FIXTURE|可用技能|SKILL\.md/);
  }
  const dir = path.join(data, 'worker-skill-intents');
  const state = path.join(dir, fs.readdirSync(dir)[0]);
  assert.equal(fs.statSync(state).mode & 0o777, 0o600);
  const intent = JSON.parse(fs.readFileSync(state, 'utf8'));
  assert.match(intent.target, /^[a-f0-9]{64}$/);
  assert.deepEqual(intent, {
    version: 1, skills: ['explicit'], target: intent.target,
    routes: [{ name: 'explicit', description: marker, path: file, dirname: path.dirname(file) }],
  });
  store.saveWorkerMeta({ ...current, sessionId: null });
  await assert.rejects(fresh.resumeWorker(meta.workerId, 'missing'), unavailable);
  skill(roots[1], 'explicit');
  await assert.rejects(fresh.resumeWorker(meta.workerId, 'again'), unavailable);
  assert.equal(starts.length, 3);
});

it('keeps disabled and automatic intents distinct across missing CLI recovery without reserving a write slot', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'trusted');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: path.join(tmp, 'data') });
  allow(opts, store.pluginDataDir, 'pi', 'trusted');
  const task = store.createTask({ title: 'trusted' });
  const args = { taskId: task.id, title: 'ignored', prompt: 'initial prompt', provider: 'pi', role: 'research' } as const;
  const pi = WORKER_ADAPTERS.pi;
  let available = false;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available }));
  const starts: string[] = [];
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    starts.push(buildWorkerBrief(params));
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', ''] };
  });
  const runner = new WorkerRunner(store);
  await assert.rejects(runner.spawnWorker({ ...args, skills: ['unknown'] }), unavailable);
  assert.equal(store.listWorkers().length, 0);
  const off = await runner.spawnWorker({ ...args, skills: [] });
  const auto = await runner.spawnWorker(args);
  assert.equal(off.failureReason, 'cli_not_found');
  assert.equal(auto.failureReason, 'cli_not_found');
  available = true;
  const fresh = new WorkerRunner(store);
  for (const { workerId } of [off, auto]) {
    await fresh.resumeWorker(workerId, 'continue');
    for (let i = 0; i < 400 && fresh.isWorkerProcessRunning(workerId); i++) await delay(20);
    assert.equal(fresh.isWorkerProcessRunning(workerId), false);
  }
  assert.equal(starts.length, 2);
  assert.ok(!starts[0].includes(header));
  assert.ok(starts[1].includes(marker));
});

function echoedHandoff(brief: string) {
  const row = brief.split('\n').find((line) => line.startsWith('{"name":'))!;
  const file: string = JSON.parse(row).path;
  return {
    successState: 'success', returnToOrchestrator: true,
    handoff: {
      salientSummary: 'VERDICT: PASS\n' + row,
      whatWasImplemented: row,
      whatWasLeftUndone: 'No changes left.',
      verification: {
        commandsRun: [{ command: 'inspect ' + file, exitCode: 0, observation: row }],
        interactiveChecks: [{ action: 'read', observed: file }],
      },
      discoveredIssues: [{ severity: 'suggestion', description: row, suggestedFix: file }],
    },
  };
}

function assertPrivate(value: unknown) {
  assert.doesNotMatch(JSON.stringify(value), /private-echo|SENSITIVE_FIXTURE|可用技能|SKILL\.md/);
}

async function waitUntil(condition: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await delay(20);
  }
  assert.fail('worker did not reach expected state');
}

it('redacts actual route echoes from CLI JSON, handoff files and last messages before publishing', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'private-echo');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo');
  store.initializeProject();
  const task = store.createTask({ title: 'test' });
  const runner = new WorkerRunner(store);
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  for (const source of ['stdout', 'handoffOutputPath', 'lastMessagePath'] as const) {
    const mock = t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
      const text = JSON.stringify(echoedHandoff(buildWorkerBrief(params)));
      const event = { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } };
      const args = source === 'stdout'
        ? ['-e', 'console.log(process.argv[1])', JSON.stringify(event)]
        : ['-e', 'require("node:fs").writeFileSync(process.argv[1], process.argv[2])', params[source], text];
      return { command: process.execPath, cwd: params.worktreePath, args };
    });
    const { workerId } = await runner.spawnWorker({
      taskId: task.id, title: 'worker', prompt: 'check output', provider: 'pi', skills: ['private-echo'],
    });
    mock.mock.restore();
    await waitUntil(() => !runner.isWorkerProcessRunning(workerId));
    const worker = store.requireActiveWorker(workerId);
    assert.equal(worker.status, 'completed', source);
    assertPrivate(fs.readFileSync(path.join(store.workerRunDir(workerId), 'meta.json'), 'utf8'));
    assertPrivate(store.readWorkerLogs(workerId, 100));
    assertPrivate(store.readHandoff(workerId));
    const listed = await call('list_workers', { workerId });
    assertPrivate(listed);
    assert.equal(listed.handoffs[workerId].handoff.whatWasLeftUndone, 'No changes left.');
    assert.match(listed.workers[0].latestActivity, /VERDICT: PASS/);
    assert.equal(listed.handoffs[workerId].handoff.whatWasImplemented, '[redacted-skill-route]');
  }
});

it('redacts native submissions and public reads even if the CLI rewrites the handoff before exit', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'private-echo');
  const data = path.join(tmp, 'data');
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  await call('open_workstream');
  await call('create_task', { title: 'test' });
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'antigravity', 'private-echo');
  const taskId = 'TASK-1';
  const { worker } = await call('spawn_worker', {
    taskId, title: 'test', prompt: 'check output', provider: 'antigravity', skills: ['private-echo'],
  });
  const { workerId } = worker;
  const submission = { workerId, taskId, ...echoedHandoff(worker.nativeSubagentBrief) };
  fs.unlinkSync(file);
  const result = await call('submit_handoff', submission);
  assertPrivate(result);
  assertPrivate(store.requireActiveWorker(workerId));
  assertPrivate(store.readHandoff(workerId));
  assert.deepEqual(result.handoff, store.readHandoff(workerId));
  const rawRoute = JSON.parse(submission.handoff.whatWasImplemented);
  fs.writeFileSync(result.path, JSON.stringify({ ...submission, routes: [rawRoute] }));
  for (const [name, args] of [
    ['list_workers', { includeHandoffs: true }], ['list_workers', { workerId }],
    ['app_get_snapshot', {}], ['app_get_worker_transcript', { workerId }], ['get_worker_logs', { workerId }],
  ] as const) assertPrivate(await call(name, args));
});

it('steers after explicit removal even when the original session header arrives during drain', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'private-echo');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: path.join(tmp, 'data') });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo');
  const task = store.createTask({ title: 'test' });
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const ready = path.join(tmp, 'ready');
  const runner = new WorkerRunner(store);
  const starts = t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => ({
    command: process.execPath, cwd: params.worktreePath, args: ['-e', [
      "const fs = require('node:fs');",
      "fs.writeSync(1, JSON.stringify({ type: 'session', id: 'late-session' }) + '\\n');",
      "fs.writeFileSync(process.argv[1], 'ready');",
      "setTimeout(() => {}, 30000);",
    ].join('\n'), ready],
  }));
  const resumes: string[][] = [];
  t.mock.method(pi, 'buildResumeCommand', (params: WorkerStartParams, session: string, message: string) => {
    assert.equal(params.skillRoutes, undefined);
    resumes.push([session, message]);
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', 'setTimeout(() => {}, 30000)'] };
  });
  const { workerId } = await runner.spawnWorker({
    taskId: task.id, title: 'test', prompt: 'check session', provider: 'pi', skills: ['private-echo'],
  });
  const { processes } = runner as unknown as { processes: Map<string, ChildProcessWithoutNullStreams> };
  const child = processes.get(workerId)!;
  try {
    child.stdout.pause();
    await waitUntil(() => fs.existsSync(ready));
    assert.equal(store.requireActiveWorker(workerId).sessionId, null);
    fs.unlinkSync(file);
    const steering = runner.resumeWorker(workerId, 'late');
    child.stdout.resume();
    await steering;
    await runner.resumeWorker(workerId, 'again');
    assert.equal(starts.mock.callCount(), 1);
    assert.deepEqual(resumes, [['late-session', 'late'], ['late-session', 'again']]);
  } finally {
    if (runner.isWorkerProcessRunning(workerId)) runner.interruptWorker(workerId);
  }
});

it('releases the write slot when steering cannot restart a sessionless child after removal', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'private-echo');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: path.join(tmp, 'data') });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo');
  const task = store.createTask({ title: 'test' });
  const runner = new WorkerRunner(store);
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const starts = t.mock.method(pi, 'buildStartCommand', () => ({
    command: process.execPath, cwd: opts.worktreePath, args: ['-e', 'setTimeout(() => {}, 30000)'],
  }));
  const args = { taskId: task.id, title: 'writer', prompt: 'check write slot' };
  const { workerId } = await runner.spawnWorker({ ...args, provider: 'pi', skills: ['private-echo'] });
  try {
    fs.unlinkSync(file);
    await assert.rejects(runner.resumeWorker(workerId, 'redirect'), unavailable);
    assert.equal(starts.mock.callCount(), 1);
    assert.equal(store.requireActiveWorker(workerId).status, 'failed');
    assert.equal(runner.isWorkerProcessRunning(workerId), false);
    const next = await runner.spawnWorker({ ...args, provider: 'antigravity', skills: [] });
    assert.equal(next.status, 'running');
  } finally {
    if (runner.isWorkerProcessRunning(workerId)) runner.interruptWorker(workerId);
  }
});

it('keeps split pi updates private before and after message_end, including a partial directory', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[1], 'private-echo');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo');
  store.initializeProject();
  const task = store.createTask({ title: 'test' });
  const runner = new WorkerRunner(store);
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  const release = path.join(tmp, 'release');
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const sibling = path.join(roots[1], 'private-echo-extra', 'SKILL.md');
  const command = 'cat ' + sibling;
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    const [route] = params.skillRoutes!;
    const row = JSON.stringify(route);
    const message = (type: string, text: string) => ({
      type, message: { role: 'assistant', content: [{ type: 'text', text }] },
    });
    const updates = [
      message('message_update', command),
      message('message_update', header),
      message('message_update', row.slice(0, row.indexOf(',"description"'))),
      message('message_update', route.description),
      message('message_update', 'reading "' + path.dirname(route.path).slice(0, -3) + '"'),
      message('message_update', 'selected ' + route.name),
      message('message_update', 'reading ' + route.path.slice(0, -14)),
      message('message_update', 'opening ' + path.dirname(route.path)),
      ...['{"name":"pri', 'vate-echo","des', 'SENSITIVE_', 'FIXTURE', '/.agents/skills/pri'].map((delta) => ({
        type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta },
      })),
      // A session ID in the final update is a barrier: the parent has processed
      // every earlier line, even if none of them was safe to log.
      { ...message('message_update', 'path=' + roots[1] + '/priv'), sessionId: 'stream-ready' },
    ];
    const handoff = echoedHandoff(buildWorkerBrief(params));
    handoff.handoff.salientSummary = 'VERDICT: PASS ' + route.path + ' ' + row;
    handoff.handoff.whatWasLeftUndone = 'read ' + path.dirname(route.path);
    handoff.handoff.verification.commandsRun.push({ command, exitCode: 0, observation: 'ok' });
    const final = message('message_end', JSON.stringify(handoff));
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', [
      "const fs = require('node:fs');",
      "for (const update of JSON.parse(process.argv[1])) console.log(JSON.stringify(update));",
      "const timer = setInterval(() => {",
      "  if (!fs.existsSync(process.argv[2])) return;",
      "  clearInterval(timer); console.log(process.argv[3]);",
      "}, 10);",
    ].join('\n'), JSON.stringify(updates), release, JSON.stringify(final)] };
  });
  const { workerId } = await runner.spawnWorker({
    taskId: task.id, title: 'worker', prompt: 'check output', provider: 'pi', skills: ['private-echo'],
  });
  const inspect = async () => {
    const listed = await call('list_workers', { workerId });
    const run = store.workerRunDir(workerId);
    const events = fs.readFileSync(path.join(run, 'events.jsonl'), 'utf8');
    assert.ok(events.includes(command));
    for (const value of [events, fs.readFileSync(path.join(run, 'meta.json'), 'utf8'),
      JSON.stringify(listed), JSON.stringify(await call('app_get_snapshot'))]) {
      const rest = value.replaceAll(sibling, '');
      assert.doesNotMatch(rest, /private-echo|SENSITIVE_|FIXTURE|vate-echo|可用技能|\.agents\/skills\/pri/);
      assert.ok(!rest.includes(roots[1]));
    }
    return listed;
  };
  try {
    await waitUntil(() => store.requireActiveWorker(workerId).sessionId === 'stream-ready');
    assert.equal((await inspect()).workers[0].status, 'running');
    fs.unlinkSync(file);
    fs.writeFileSync(release, '');
    await waitUntil(() => !runner.isWorkerProcessRunning(workerId));
    const result = await inspect();
    assert.equal(result.workers[0].status, 'completed');
    assert.match(result.workers[0].latestActivity, /^VERDICT: PASS/);
    assert.equal(result.handoffs[workerId].handoff.verification.commandsRun[1].command, command);
  } finally {
    if (runner.isWorkerProcessRunning(workerId)) runner.interruptWorker(workerId);
  }
});

it('redacts complete and split routes inside a stringified Pi handoff before publishing activity', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'private-echo');
  skill(roots[0], 'private-route', 'Second description');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo', 'private-route');
  store.initializeProject();
  const task = store.createTask({ title: 'test' });
  const runner = new WorkerRunner(store);
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    const handoff = echoedHandoff(buildWorkerBrief(params));
    handoff.handoff.salientSummary += '\nsecond:\n' + JSON.stringify(params.skillRoutes![1]) + '\ndone';
    const text = JSON.stringify(handoff);
    const split = text.indexOf('private-route/SKILL.md') + 4;
    assert.ok(text.slice(0, split).endsWith('/skills/priv'));
    const content = [text.slice(0, split), text.slice(split)].map(text => ({ type: 'text', text }));
    const event = { type: 'message_end', sessionId: 'ready', message: { role: 'assistant', content } };
    // Hold the process open so the final worker status cannot overwrite the activity.
    return { command: process.execPath, cwd: params.worktreePath, args: [
      '-e', 'console.log(process.argv[1]); setTimeout(() => {}, 15000);', JSON.stringify(event),
    ] };
  });
  const { workerId } = await runner.spawnWorker({
    taskId: task.id, title: 'worker', prompt: 'check output', provider: 'pi', skills: ['private-echo', 'private-route'],
  });
  try {
    await waitUntil(() => store.requireActiveWorker(workerId).sessionId === 'ready');
    const run = store.workerRunDir(workerId);
    const events = fs.readFileSync(path.join(run, 'events.jsonl'), 'utf8');
    const meta = fs.readFileSync(path.join(run, 'meta.json'), 'utf8');
    const listed = await call('list_workers', { workerId });
    for (const value of [events, meta, JSON.stringify(listed)]) {
      assert.doesNotMatch(value, /private-echo|SENSITIVE_FIXTURE|private-route|Second description|skills\/priv|ate-route\/SKILL\.md/);
    }
    const output = store.readWorkerLogs(workerId, 100).map(line => JSON.parse(line)).find(e => e.stream === 'stdout');
    const message = pi.parseEventLine(output.raw).textChunk!;
    assert.equal(JSON.parse(message).handoff.salientSummary, publicSummary + '\nsecond:\n[redacted-skill-route]\ndone');
    assert.equal(JSON.parse(meta).latestActivity, message.slice(0, 140));
    assert.equal(listed.workers[0].latestActivity, message.slice(0, 140));
  } finally {
    if (runner.isWorkerProcessRunning(workerId)) runner.interruptWorker(workerId);
  }
});

it('preserves three-field JSON examples in events and handoffs without injected skills', () => {
  const redactor = new SkillRedactor([]);
  const command = 'echo ' + example;
  const record = namedHandoff('wrk_test', 'TASK-1', example);
  record.handoff.whatWasImplemented += '\n' + example;
  record.handoff.verification.commandsRun[0].command = command;
  assert.equal(redactor.text(command), command);
  assert.deepEqual(redactor.handoff(record), record);
  const event = JSON.stringify({ type: 'completion', command, result: JSON.stringify(record), sample: JSON.parse(example) });
  assert.equal(redactor.event(event), event);
});

it('preserves ordinary skill paths, commands and verdicts for disabled, unmatched, legacy and routed runs', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'private-echo');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  allow(opts, store.pluginDataDir, 'antigravity', 'private-echo');
  store.initializeProject();
  const task = store.createTask({ title: 'unrelated' });
  const runner = new WorkerRunner(store);
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  const repoFile = path.join(opts.worktreePath, 'skills/workstream/SKILL.md');
  const check = 'test -f "' + repoFile + '" && cat skills/workstream/SKILL.md';
  const row = JSON.stringify({ name: 'private-echo', description: marker, path: file });
  for (const mode of ['disabled', 'unmatched', 'legacy', 'routed']) {
    const skills = mode === 'disabled' ? [] : mode === 'unmatched' ? undefined : ['private-echo'];
    const { workerId } = await runner.spawnWorker({
      taskId: task.id, title: mode, role: 'review', prompt: 'check output', provider: 'antigravity', skills,
    });
    if (mode === 'legacy') {
      // Previous releases saved only intent and a path digest.
      const dir = path.join(data, 'worker-skill-intents');
      const files = fs.readdirSync(dir).map((name) => path.join(dir, name));
      const legacy = files.find((name) => JSON.parse(fs.readFileSync(name, 'utf8')).skills?.length)!;
      const state = JSON.parse(fs.readFileSync(legacy, 'utf8'));
      delete state.routes;
      fs.writeFileSync(legacy, JSON.stringify(state));
      assert.equal(SkillRedactor.load(legacy).text(row), '[redacted-skill-route]');
    }
    const noRoutes = mode === 'disabled' || mode === 'unmatched';
    const command = noRoutes ? check + ' && echo ' + example : check;
    const verdict = (mode === 'legacy' ? 'VERDICT: REJECT ' : 'VERDICT: PASS ') + repoFile;
    const payload = {
      whatWasImplemented: 'Validated the repository skill without changing any source files. ' + repoFile,
      whatWasLeftUndone: mode === 'routed' ? '' : 'Also checked ' + file + (noRoutes ? '\n' + example : ''),
      salientSummary: verdict,
      verification: { commandsRun: [{ command, exitCode: 0, observation: repoFile }] },
      discoveredIssues: [],
    };
    const result = await call('submit_handoff', {
      workerId, taskId: task.id, successState: 'success', returnToOrchestrator: true, handoff: payload,
    });
    assert.deepEqual(result.handoff.handoff, payload);
    assert.equal(store.requireActiveWorker(workerId).latestActivity, verdict.slice(0, 180));
    const listed = await call('list_workers', { workerId });
    assert.deepEqual(listed.handoffs[workerId].handoff, payload);
    // An unvalidated on-disk handoff can still contain a literal injected row.
    const raw = { ...result.handoff, handoff: { ...payload, whatWasLeftUndone: header + '\n' + row } };
    fs.writeFileSync(result.path, JSON.stringify(raw));
    const reread = (await call('list_workers', { workerId })).handoffs[workerId].handoff;
    assert.doesNotMatch(reread.whatWasLeftUndone, /private-echo|SENSITIVE_FIXTURE|可用技能/);
    assert.equal(reread.salientSummary, verdict);
    assert.equal(reread.verification.commandsRun[0].command, command);
  }
});

it('refreshes automatic redaction only on a fresh start and keeps an existing session private', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[0], 'private-echo');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: path.join(tmp, 'data') });
  allow(opts, store.pluginDataDir, 'pi', 'private-echo');
  store.initializeProject();
  const task = store.createTask({ title: 'private-echo' });
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const command = 'cat ' + file;
  const output = JSON.stringify({
    type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: command }] },
  });
  const spec = { command: process.execPath, cwd: opts.worktreePath, args: ['-e', 'console.log(process.argv[1])', output] };
  const starts: number[] = [];
  t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    starts.push(params.skillRoutes?.length ?? 0);
    return spec;
  });
  t.mock.method(pi, 'buildResumeCommand', () => spec);
  const runner = new WorkerRunner(store);
  const { workerId } = await runner.spawnWorker({
    taskId: task.id, title: 'worker', prompt: 'check output', provider: 'pi',
  });
  await waitUntil(() => !runner.isWorkerProcessRunning(workerId));
  fs.unlinkSync(file);
  const fresh = new WorkerRunner(store);
  const logs = () => store.readWorkerLogs(workerId, 100).join('\n');
  store.saveWorkerMeta({ ...store.requireActiveWorker(workerId), sessionId: 'resume-session' });
  await fresh.resumeWorker(workerId, 'continue');
  await waitUntil(() => !fresh.isWorkerProcessRunning(workerId));
  assert.ok(!logs().includes(command));
  store.saveWorkerMeta({ ...store.requireActiveWorker(workerId), sessionId: null });
  await fresh.resumeWorker(workerId, 'start again');
  await waitUntil(() => !fresh.isWorkerProcessRunning(workerId));
  assert.deepEqual(starts, [1, 0]);
  assert.equal(logs().split(command).length, 2);
});

const prUrl = 'https://github.com/org/repo/pull/179';
const ordinary = 'tests/core.test.ts .github/workflows/check.yml ' + prUrl + ' pnpm test';
const publicSummary = 'VERDICT: PASS\n[redacted-skill-route]';

function namedHandoff(workerId: string, taskId: string, summary = 'VERDICT: PASS\n' + ordinary) {
  return {
    workerId, taskId, timestamp: new Date().toISOString(),
    successState: 'success' as const, returnToOrchestrator: true, commitId: 'a'.repeat(40),
    repoPath: '/repos/github/tests',
    handoff: {
      salientSummary: summary,
      whatWasImplemented: 'Used github and tests to check private-echo and verified ' + ordinary,
      whatWasLeftUndone: 'Skipped private-echo.',
      verification: {
        commandsRun: [{ command: 'pnpm test', exitCode: 0, observation: 'github tests passed' }],
      },
      tests: { added: [{ file: 'tests/core.test.ts', cases: [{ name: 'github', verifies: ordinary }] }] },
      discoveredIssues: [{ severity: 'suggestion' as const, description: 'Review .github/workflows/check.yml' }],
    },
  };
}

it('leaves ordinary names, descriptions, commands, paths, URLs and identifiers unchanged', () => {
  const phrase = '这是一个专用技能的长描述';
  const redactor = new SkillRedactor([
    { name: 'github', description: 'test', path: '/tmp/github/SKILL.md' },
    { name: 'tests', description: 'a', path: '/tmp/tests/SKILL.md' },
    { name: 'private-echo', description: phrase, path: '/tmp/private-echo/SKILL.md' },
  ]);
  const record = { ...namedHandoff('wrk_test', 'TASK-1'), prUrl, branchName: 'ws/github' };
  record.handoff.whatWasLeftUndone += ' "name":"github", "description":"test" ' + phrase;
  assert.deepEqual(redactor.handoff(record), record);
  const event = { type: 'completion', result: JSON.stringify(record), prUrl, repoPath: record.repoPath };
  assert.deepEqual(JSON.parse(redactor.event(JSON.stringify(event))!), event);
  for (const text of [ordinary, 'private-echo', 'github', 'tests', 'test', 'a', phrase]) {
    const update = JSON.stringify({ type: 'message_update', text });
    assert.equal(redactor.event(update), update);
  }
});

it('keeps repository and command paths that are only prefixes of injected directories', () => {
  const redactor = new SkillRedactor([{ name: 'github', description: 'test', path: '/tmp/github/SKILL.md' }]);
  const record = namedHandoff('wrk_test', 'TASK-1');
  record.repoPath = '/tmp/git';
  record.handoff.tests.added[0].file = '/tmp/git';
  record.handoff.verification.commandsRun[0].command = 'ls /tmp/git';
  assert.deepEqual(redactor.handoff(record), record);
  const update = { type: 'message_update', repoPath: '/tmp/git', command: 'ls /tmp/git' };
  assert.deepEqual(JSON.parse(redactor.event(JSON.stringify(update))!), update);
});

it('preserves complete handoff path prefixes but withholds them in incremental text', () => {
  const redactor = new SkillRedactor([{ name: 'github', description: 'test', path: '/tmp/github/SKILL.md' }]);
  const text = 'Verified /tmp/git';
  const record = namedHandoff('wrk_test', 'TASK-1', text);
  record.handoff.whatWasImplemented += '\n' + text;
  record.handoff.whatWasLeftUndone = text;
  record.handoff.verification.commandsRun[0].observation = text;
  assert.deepEqual(redactor.handoff(record), record);
  for (const type of ['message_update', 'content_block_delta']) {
    assert.equal(redactor.event(JSON.stringify({ type, text })), null);
    const end = JSON.stringify({ type: 'message_end', text });
    assert.equal(redactor.event(end), end);
  }
});

it('recognizes only matching three-string routes in prose, nested structures and escaped handoffs', () => {
  const route = { path: '/tmp/jira/SKILL.md', description: 'Tickets', name: 'jira' };
  const redactor = new SkillRedactor([route]);
  const pretty = JSON.stringify(route, null, 2);
  const moved = JSON.stringify({ description: 'a } " { \\ }', name: 'jira', path: '/other/SKILL.md' });
  const other = JSON.stringify({ name: 'other', description: 'different', path: '/other/SKILL.md' });
  const extra = JSON.stringify({ ...route, path: '/other/SKILL.md', status: 'open' });
  const text = 'VERDICT: PASS\n' + pretty + ' and ' + moved + ' ' + other + ' ' + extra;
  const record = namedHandoff('wrk_test', 'TASK-1', text);
  const expected = publicSummary + ' and [redacted-skill-route] ' + other + ' ' + extra;
  assert.equal(redactor.handoff(record).handoff.salientSummary, expected);
  const event = { type: 'completion', result: JSON.stringify(record), items: [route] };
  const clean = redactor.event(JSON.stringify(event))!;
  assert.equal(JSON.parse(JSON.parse(clean).result).handoff.salientSummary, expected);
  assert.deepEqual(JSON.parse(clean).items, ['[redacted-skill-route]']);
  assert.equal(redactor.event(clean), clean);
  assert.equal(redactor.text('cat /tmp/jira.bak /tmp/jira-extra'), 'cat /tmp/jira.bak /tmp/jira-extra');
  assert.equal(redactor.text('read /tmp/jira and ' + route.path), 'read [redacted-skill-route] and [redacted-skill-route]');
});

it('matches an injected path independently and requires a skill entry for moved route values', () => {
  const route = { path: '/tmp/jira/SKILL.md', description: 'Tickets', name: 'jira' };
  const redactor = new SkillRedactor([route]);
  for (const candidate of [
    { name: 'other', description: 'different', path: route.path },
    { name: 'other', path: '/other/SKILL.md', description: 'Tickets' },
    { description: 'different', path: '/other/SKILL.md', name: 'jira' },
  ]) {
    const nested = '{"routes": [' + JSON.stringify(candidate, null, 2) + ']}';
    assert.equal(redactor.text(nested), '{"routes": [[redacted-skill-route]]}');
  }
  for (const candidate of [
    { ...route, path: 'tests/core.test.ts' },
    { ...route, path: '/other/SKILL.md', description: 42 },
    { ...route, path: '/other/SKILL.md', nested: true },
  ]) {
    const text = JSON.stringify(candidate, null, 2);
    assert.equal(redactor.text(text), text);
  }
});

it('withholds split route prefixes until the complete pi message without masking later ordinary text', () => {
  const route = { path: '/tmp/jira/SKILL.md', description: 'Tickets', name: 'jira' };
  const redactor = new SkillRedactor([route]);
  const update = (text: string) => JSON.stringify({ type: 'message_update', text });
  for (const first of ['{\n "path" : "', '{ "description": "T', '{"na', header]) {
    assert.equal(redactor.event(update(first)), null);
    assert.equal(redactor.event(update('jira')), null);
    assert.equal(redactor.event(update('Tickets')), null);
    const final = JSON.stringify({ type: 'message_end', text: JSON.stringify(route, null, 2) });
    assert.equal(JSON.parse(redactor.event(final)!).text, '[redacted-skill-route]');
    assert.equal(redactor.event(update('jira Tickets')), update('jira Tickets'));
  }
});

it('redacts Pi text split inside a JSON value and preserves unrelated blocks', () => {
  const route = { name: 'jira', description: 'Tickets', path: '/tmp/jira/SKILL.md' };
  const redactor = new SkillRedactor([route]);
  const tool = { type: 'toolCall', name: 'read', id: 'call-1' };
  const event = (a: string, b: string) => JSON.stringify({
    type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: a }, tool, { type: 'text', text: b }] },
  });
  const ordinary = event('Verified /tmp/ji', 'tests/core.test.ts');
  assert.equal(redactor.event(ordinary), ordinary);
  const text = 'VERDICT: PASS\n' + JSON.stringify(route, null, 2);
  const split = text.indexOf('Tickets') + 2;
  const clean = redactor.event(event(text.slice(0, split), text.slice(split)))!;
  assert.doesNotMatch(clean, /jira|Tickets|SKILL\.md/);
  assert.deepEqual(JSON.parse(clean).message.content[1], tool);
  assert.equal(WORKER_ADAPTERS.pi.parseEventLine(clean).activity, publicSummary);

  const next = JSON.stringify({ ...route, description: 'Quoted "value" with braces }{' });
  for (let i = 1; i < next.length; i++) {
    const mixed = redactor.event(event(text + '\n' + next.slice(0, i), next.slice(i)))!;
    assert.deepEqual(JSON.parse(mixed).message.content, [
      { type: 'text', text: publicSummary + '\n[redacted-skill-route]' }, tool, { type: 'text', text: '' },
    ]);
  }
});

it('redacts pretty routes and preserves repository evidence across all CLIs, native submissions and lists', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'github', 'test');
  skill(roots[0], 'tests', 'a');
  const file = skill(roots[0], 'jira', 'Tickets');
  const second = skill(roots[0], 'private-route', 'Private description');
  const skills = ['github', 'tests', 'jira', 'private-route'];
  const row = JSON.stringify({ name: 'private-route', description: 'Private description', path: second });
  const split = row.lastIndexOf('private-route') + 4;
  const pretty = JSON.stringify({ path: file, description: 'Tickets', name: 'jira' }, null, 2);
  const privateSummary = 'VERDICT: PASS\n' + pretty;
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  for (const provider of ['codex', 'droid', 'claude', 'pi', 'antigravity'] as const) {
    allow(opts, store.pluginDataDir, provider, 'github', 'tests', 'jira', 'private-route');
  }
  store.initializeProject();
  const task = store.createTask({ title: 'validation' });
  const runner = new WorkerRunner(store);
  const call = await connectMcp(t, opts.worktreePath, data, opts.pluginRoot);
  const events = {
    codex: { type: 'item.completed', item: { type: 'agent_message', text: privateSummary } },
    droid: { type: 'completion', finalText: privateSummary },
    claude: { type: 'result', result: privateSummary },
    pi: { type: 'message_end', message: {
      role: 'assistant', content: [
        ...privateSummary.split('\n'), 'second:', row.slice(0, split), row.slice(split), 'done',
      ].map((text) => ({ type: 'text', text })),
    } },
  };
  for (const provider of ['codex', 'droid', 'claude', 'pi'] as const) {
    const adapter = WORKER_ADAPTERS[provider];
    const detected = adapter.detect();
    t.mock.method(adapter, 'detect', () => ({ ...detected, available: true }));
    const update = { type: 'message_update', text: ordinary, prUrl, repoPath: '/repos/github/tests' };
    const event = { ...events[provider], sessionId: 'ready', session_id: 'ready' };
    const release = path.join(tmp, provider + '-release');
    t.mock.method(adapter, 'buildStartCommand', () => ({
      command: process.execPath, cwd: opts.worktreePath,
      args: ['-e', [
        'console.log(process.argv[1]); console.log(process.argv[2]);',
        'const timer = setInterval(() => { if (require("node:fs").existsSync(process.argv[3])) clearInterval(timer); }, 10);',
      ].join('\n'), JSON.stringify(update), JSON.stringify(event), release],
    }));
    const { workerId } = await runner.spawnWorker({
      taskId: task.id, title: 'worker', prompt: 'verify output', provider, role: 'review', skills,
    });
    try {
      await waitUntil(() => store.requireActiveWorker(workerId).sessionId === 'ready');
      const logs = store.readWorkerLogs(workerId, 100).map((line) => JSON.parse(line));
      const output = logs.filter((ev) => ev.stream === 'stdout').map((ev) => JSON.parse(ev.raw));
      assert.equal(output.length, 2, provider);
      assert.deepEqual(output[0], update);
      const activity = provider === 'pi' ? publicSummary + '\nsecond:\n[redacted-skill-route]\ndone' : publicSummary;
      assert.equal(adapter.parseEventLine(JSON.stringify(output[1])).activity, activity);
      assert.equal(store.requireActiveWorker(workerId).latestActivity, activity);
      const listed = await call('list_workers', { workerId });
      assert.equal(listed.workers[0].latestActivity, activity);
      if (provider === 'pi') {
        const meta = fs.readFileSync(path.join(store.workerRunDir(workerId), 'meta.json'), 'utf8');
        for (const value of [JSON.stringify(logs), meta, JSON.stringify(listed)]) {
          assert.doesNotMatch(value, /private-route|Private description|skills\/priv|ate-route\/SKILL\.md/);
        }
      }
      const submission = namedHandoff(workerId, task.id, privateSummary);
      submission.handoff.whatWasImplemented = pretty;
      const { record } = runner.submitHandoff(submission);
      submission.handoff.salientSummary = publicSummary;
      submission.handoff.whatWasImplemented = '[redacted-skill-route]';
      assert.deepEqual(record, submission);
      assert.throws(() => runner.submitHandoff(record), /at least 50 characters/);
      fs.writeFileSync(release, '');
      await waitUntil(() => !runner.isWorkerProcessRunning(workerId));
      assert.equal(store.requireActiveWorker(workerId).status, 'completed');
      const final = await call('list_workers', { workerId });
      assert.deepEqual(final.handoffs[workerId], submission);
      assert.equal(final.workers[0].latestActivity, publicSummary);
      for (const value of [logs, store.requireActiveWorker(workerId), listed, final]) {
        assert.doesNotMatch(JSON.stringify(value), /jira|Tickets/);
      }
    } finally {
      if (runner.isWorkerProcessRunning(workerId)) runner.interruptWorker(workerId);
    }
  }

  const { worker } = await call('spawn_worker', {
    taskId: task.id, title: 'native', prompt: ordinary + '\n' + pretty, provider: 'antigravity', skills,
  });
  assert.ok(worker.nativeSubagentBrief.includes('Tickets'));
  const { workerId } = worker;
  const submission = namedHandoff(workerId, task.id, privateSummary);
  submission.handoff.whatWasImplemented = pretty;
  HandoffSubmissionSchema.parse(submission);
  const result = await call('submit_handoff', submission);
  const listed = await call('list_workers', { workerId });
  assert.equal(result.handoff.handoff.whatWasImplemented, '[redacted-skill-route]');
  assert.equal(listed.workers[0].latestActivity, publicSummary);
  assert.equal(listed.handoffs[workerId].handoff.salientSummary, publicSummary);
  assert.ok(store.requireActiveWorker(workerId).nativeSubagentBrief?.includes(ordinary));
  for (const value of [result, listed, store.requireActiveWorker(workerId), store.readWorkerLogs(workerId, 100)]) {
    assert.doesNotMatch(JSON.stringify(value), /jira|Tickets/);
  }
});

it('shares nothing before the user decides and shows the request only to the sidebar', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  const file = skill(roots[1], 'audit');
  const workspaceRoot = opts.worktreePath;
  const data = path.join(tmp, 'data');
  const call = await connectMcp(t, workspaceRoot, data, opts.pluginRoot);
  await call('open_workstream');
  await call('create_task', { title: 'audit 检查' });
  const spawn = async (provider = 'antigravity'): Promise<string> => (await call('spawn_worker', {
    taskId: 'TASK-1', title: 'worker', prompt: 'check the output', provider, role: 'research',
  })).worker.nativeSubagentBrief;
  const cards = async () => (await call('app_get_snapshot')).pendingQuestions;
  const answer = (card: any, choice: string) => call('app_answer_question', {
    questionSetId: card.id, answers: [{ header: card.questions[0].header, question: card.questions[0].question, answer: choice }],
  });
  const secret = /SENSITIVE_FIXTURE|SKILL\.md|可用技能/;

  assert.doesNotMatch(await spawn(), secret);
  await spawn();
  const [card, ...others] = await cards();
  assert.equal(others.length, 0);
  const [question] = card.questions;
  for (const value of ['audit', marker, file]) assert.ok(question.context.includes(value));
  // Everything the sidebar reports back, and the option it preselects.
  assert.doesNotMatch(question.header + question.question, /audit|SENSITIVE_FIXTURE/);
  assert.deepEqual(question.options, ['不共享', '允许共享']);
  for (const [name, args] of [
    ['open_workstream', {}], ['withdraw_ask_user', {}], ['list_workers', { includeArchived: true }],
  ] as const) {
    assert.doesNotMatch(JSON.stringify(await call(name, args)), secret, name);
  }
  assert.ok(!fs.existsSync(path.join(workspaceRoot, '.workstream/pending-questions.json')));

  await assert.rejects(answer(card, 'ok, sure'), /Choose one of/);
  assert.equal((await cards()).length, 1);

  // A refusal lasts, and only a reset brings the question back.
  await answer(card, '不共享');
  assert.doesNotMatch(await spawn(), secret);
  assert.deepEqual(await cards(), []);
  await call('reset_skill_approval', { name: 'audit' });
  assert.doesNotMatch(await spawn(), secret);
  await answer((await cards())[0], '允许共享');
  assert.ok((await spawn()).includes(JSON.stringify({ name: 'audit', description: marker, path: file })));
  assert.deepEqual(await cards(), []);

  // The consent covers these exact values. A newer card replaces an outdated one.
  for (const description of ['CHANGED_ONCE', 'CHANGED_TWICE']) {
    skill(roots[1], 'audit', description);
    assert.doesNotMatch(await spawn(), /CHANGED|SKILL\.md/);
    const current = await cards();
    assert.equal(current.length, 1);
    assert.ok(current[0].questions[0].context.includes(description));
  }
  fs.rmSync(path.dirname(file), { recursive: true });
  assert.deepEqual(await cards(), []);
});

it('binds approval to the project, CLI and package, and rechecks it before a restart', async (t) => {
  const { tmp, opts, roots } = fixture(t);
  skill(roots[0], 'explicit');
  const data = path.join(tmp, 'data');
  const store = new WorkstreamStore({ workspaceRoot: opts.worktreePath, pluginDataDir: data });
  store.initializeProject();
  const task = store.createTask({ title: 'unrelated' });
  const runner = new WorkerRunner(store);
  const pi = WORKER_ADAPTERS.pi;
  const detected = pi.detect();
  t.mock.method(pi, 'detect', () => ({ ...detected, available: true }));
  const starts = t.mock.method(pi, 'buildStartCommand', (params: WorkerStartParams) => {
    assert.equal(params.skillRoutes?.length, 1);
    return { command: process.execPath, cwd: params.worktreePath, args: ['-e', ''] };
  });
  const args = { taskId: task.id, title: 'test', prompt: 'check', provider: 'pi', role: 'research', skills: ['explicit'] } as const;
  const approvals = new SkillApprovals(data, opts.worktreePath);

  await assert.rejects(runner.spawnWorker({ ...args, skills: ['explicit', 'missing'] }), unavailable);
  assert.deepEqual(approvals.cards(), []);
  await assert.rejects(runner.spawnWorker({ ...args, skills: ['explicit'] }), unavailable);
  assert.equal(approvals.cards().length, 1);
  assert.deepEqual(store.listWorkers(), []);
  allow(opts, data, 'pi', 'explicit');

  const { workerId } = await runner.spawnWorker({ ...args, skills: ['explicit'] });
  await waitUntil(() => !runner.isWorkerProcessRunning(workerId));
  assert.equal(starts.mock.callCount(), 1);

  const [route] = routeSkills({ ...opts, skills: ['explicit'] });
  const where = { ...opts, provider: 'pi' } as const;
  assert.equal(approvals.check(route, false, where), 'approved');
  // Another checkout of the same project holds the same package.
  const checkout = path.join(tmp, 'checkout');
  const copy = { ...route, path: skill(path.join(checkout, '.agents/skills'), 'explicit') };
  assert.equal(approvals.check(copy, false, { ...where, worktreePath: checkout }), 'approved');
  assert.equal(approvals.check(copy, false, where), 'pending');
  assert.equal(approvals.check(route, false, { ...where, provider: 'codex' }), 'pending');
  assert.equal(new SkillApprovals(data, checkout).check(copy, false, { ...where, worktreePath: checkout }), 'pending');
  assert.deepEqual(approvals.cards(), []);

  const dir = path.join(data, 'skill-approvals');
  const [record] = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.equal(fs.statSync(path.join(dir, record)).mode & 0o777, 0o600);
  const saved = fs.readFileSync(path.join(dir, record), 'utf8');
  fs.writeFileSync(path.join(dir, record), saved.slice(0, -5));
  assert.equal(approvals.check(route, false, where), 'pending');
  fs.writeFileSync(path.join(dir, record), saved);

  approvals.reset('explicit');
  await assert.rejects(runner.resumeWorker(workerId, 'again'), unavailable);
  assert.equal(starts.mock.callCount(), 1);
});

it('uses approved matches while others wait and limits the questions of one dispatch', (t) => {
  const { opts, roots } = fixture(t);
  const names = ['topic-a', 'topic-b', 'topic-c', 'topic-d', 'topic-e'];
  for (const name of names) skill(roots[1], name);
  const asked: string[] = [];
  const routes = routeSkills({ ...opts, role: 'review', taskTitle: 'topic', approval: ({ name }, ask) => {
    if (name === 'topic-a') return 'denied';
    if (name === 'topic-e') return 'approved';
    if (ask) asked.push(name);
    return 'pending';
  } });
  assert.deepEqual(routes.map((r) => r.name), ['topic-e']);
  assert.deepEqual(asked, ['topic-b', 'topic-c']);
});
