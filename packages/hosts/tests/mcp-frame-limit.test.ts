import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { html, session } from './fixtures/mcp-session.js';
import { it, type TestContext } from 'node:test';
import { PassThrough, Writable } from 'node:stream';
import { defaultGitHubProjectConfig, defaultLedger, defaultWorkerProfiles, WorkstreamStore } from '../../core/server/storage.js';
import { compactSnapshot, FrameLimitedTransport, jsonBytes } from '../../core/server/mcp-frame.js';
import { QuestionsSchema } from '../../core/server/schemas.js';
import type { PendingQuestionSet, WorkerRunMeta, WorkstreamSnapshot } from '../../core/server/types.js';
import { buildWorkerBrief } from '../../core/server/workers/adapters.js';
import { Sidebar } from '../claude-code/sidebar/sidebar.js';
import { resolveBackendAction } from '../../ui/utils/inbox-actions.js';
import { getWaveState } from '../../ui/utils/agent-groups.js';

const special = '汉字🚀"\\\n\t\u0001';
const long = special.repeat(8000);
const marker = '最后一条回复✅';

it('#214 bounds actual UTF-8 stdio lines, preserves the last reply and acknowledges only returned workers', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-frame-'));
  const workspaceRoot = path.join(home, 'project');
  const pluginDataDir = path.join(home, 'data');
  const store = new WorkstreamStore({ workspaceRoot, pluginDataDir });
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  store.initializeProject();
  for (let i = 1; i <= 220; i++) {
    store.createTask({ id: 'TASK-' + i, title: '任务 ' + i, notes: special.repeat(300) });
  }
  for (let i = 0; i < 3100; i++) fs.writeFileSync(path.join(store.sharedDir, '文件-' + i), '');
  const latest = path.join(store.sharedDir, 'latest');
  fs.writeFileSync(latest, '');
  fs.utimesSync(latest, new Date(), new Date(Date.now() + 60000));

  for (let i = 0; i < 310; i++) {
    const workerId = 'wrk_' + i;
    const timestamp = new Date(Date.now() - i * 1000).toISOString();
    store.saveWorkerMeta({
      workerId, taskId: 'TASK-1', taskSource: 'native', title: 'test', role: 'research',
      status: 'completed', provider: 'codex', model: 'gpt-5', reasoningEffort: 'high',
      latestActivity: special.repeat(180), orchestratorNotified: false,
      createdAt: timestamp, updatedAt: timestamp, finishedAt: timestamp,
    });
    store.saveHandoff({
      workerId, timestamp, taskId: 'TASK-1', successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: special.repeat(400), whatWasLeftUndone: '', salientSummary: special.repeat(300),
        verification: { commandsRun: [] }, discoveredIssues: [],
      },
    });
  }
  const workerId = 'wrk_0';
  for (const id of [workerId, 'wrk_1']) {
    const append = (event: object) => store.appendWorkerEvent(id, { raw: JSON.stringify(event) });
    for (let i = 0; i < (id === workerId ? 32 : 8); i++) {
      store.appendWorkerEvent(id, { type: 'user_followup', text: String(i) });
      append({ type: 'item.completed', item: { type: 'agent_message', text: long + i } });
    }
    store.appendWorkerEvent(id, { type: 'user_followup', text: '最新一轮' });
    append({ type: 'item.completed', item: { type: 'agent_message', text: long.repeat(3) + marker } });
    append({ type: 'turn.completed' });
    assert.ok(fs.statSync(store.workerEventsPath(id)).size > 1024 ** 2);
  }
  store.queueQuestions({ questions: questionSet('first', '这是第一个问题').questions });
  store.queueQuestions({ questions: questionSet('second', long).questions });
  const { rpc, call } = await session(t, home, store);
  const brief = (await call('open_workstream')).structuredContent;
  assert.equal(brief.workers.unreviewed, 310);
  assert.ok(brief.workers.truncated && brief.workers.active.length);
  assert.equal(brief.pendingQuestionsTotal, 2);
  assert.ok(jsonBytes(brief) < 8192);
  {
    const snap = (await call('app_get_snapshot')).structuredContent;
    assert.equal(snap.truncated, true);
    assert.equal(snap.pendingQuestionsTotal, 2);
    assert.equal(snap.pendingQuestions.length, 2);
    assert.equal(snap.tasks.length, 220);
    assert.equal(snap.tasks[0].planPath, store.taskPlanPath(snap.tasks[0].id));
    assert.equal(snap.workers.length, 310);
    assert.ok(snap.tasks[0].links.some((link: object) => 'document' in link));
    assert.equal(snap.sharedFilesTotal, 3101);
    assert.equal(snap.sharedFiles[0].relativePath, 'latest');
    assert.ok(snap.sharedFiles.length <= 150);
    assert.ok(snap.handoffs[workerId].handoff.whatWasImplemented.length < 400);
  }
  const tasks = (await call('list_tasks')).structuredContent;
  assert.equal(tasks.tasks.length, 30);
  assert.equal(tasks.tasksTotal, 220);
  assert.equal(tasks.hasMore, true);
  const oversized = await rpc('tools/call', {
    name: 'list_workers', arguments: { workspaceRoot, includeHandoffs: true },
  }, 'oversized envelope', '汉'.repeat(30000));
  assert.ok(oversized.structuredContent.truncated && oversized.structuredContent.hint);
  assert.equal(oversized.structuredContent.workers, undefined);
  assert.equal(store.readWorkerMeta(workerId)?.orchestratorNotified, false);
  const list = (await call('list_workers', { includeHandoffs: true })).structuredContent;
  assert.equal(list.truncated, true);
  assert.ok(list.workers.length > 0 && list.workers.length < 310);
  const single = (await call('list_workers', { workerId: 'wrk_1' })).structuredContent;
  assert.equal(store.readWorkerMeta(workerId)?.orchestratorNotified, true);
  assert.equal(store.readWorkerMeta('wrk_309')?.orchestratorNotified, false);
  assert.equal(single.handoffs.wrk_1.handoff.whatWasImplemented, special.repeat(400));
  const workers = (await call('list_workers')).structuredContent;
  assert.equal(workers.workers.length, 310);
  assert.deepEqual(workers.handoffs, {});
  for (const maxBytes of [undefined, 500, 65536]) {
    const logs = await call('get_worker_logs', { workerId, tail: 500, maxBytes });
    const text = logs.content[0].text;
    assert.ok(Buffer.byteLength(text) <= (maxBytes ?? 49152));
    assert.ok(text.includes(marker));
    assert.equal(logs.structuredContent.truncated, true);
    assert.ok(!JSON.stringify(logs.structuredContent.lines).includes(marker));
    for (const line of text.split('\n')) {
      assert.ok(Buffer.byteLength(line) <= 8192);
      JSON.parse(line);
    }
  }
  for (const id of [workerId, 'wrk_1']) {
    const result = (await call('app_get_worker_transcript', { workerId: id })).structuredContent;
    assert.equal(result.truncated, true);
    const round = result.transcript.rounds.at(-1);
    assert.equal(round.prompt.text, '最新一轮');
    assert.ok(round.segments.at(-1).text.endsWith(marker));
    assert.ok(result.transcript.entries.at(-1).text.endsWith(marker));
  }
  store.appendWorkerEvent('wrk_2', { raw: JSON.stringify({ type: 'message', role: 'assistant', text: long.repeat(32) + marker }) });
  store.appendWorkerEvent('wrk_2', { raw: JSON.stringify({ type: 'turn.completed' }) });
  const huge = (await call('app_get_worker_transcript', { workerId: 'wrk_2' })).structuredContent;
  assert.ok(huge.transcript.rounds.at(-1).segments.at(-1).text.endsWith(marker));
  store.appendWorkerEvent('wrk_3', { text: 'small' });
  const small = await call('get_worker_logs', { workerId: 'wrk_3' });
  assert.deepEqual(small.structuredContent.lines, [small.content[0].text]);
  fs.writeFileSync(store.taskPlanPath('TASK-1'), long.repeat(6));
  const fallback = (await call('read_task', { taskId: 'TASK-1' })).structuredContent;
  assert.ok(fallback.truncated && fallback.hint);
  assert.equal((await call('read_task', { taskId: 'TASK-2' })).structuredContent.task.id, 'TASK-2');
  if (fs.existsSync(html)) {
    const resource = await rpc('resources/read', { uri: 'ui://workstream/app.html' });
    assert.equal(resource.contents[0].text, fs.readFileSync(html, 'utf8'));
  }
});

it('#214 open_workstream reports totals even when both lists are truncated', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-totals-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const workspaceRoot = path.join(home, 'project');
  const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  const { rpc, call } = await session(t, home, store, { WORKSTREAM_PROJECT_DIR: workspaceRoot });
  assert.equal((await call('open_workstream')).structuredContent.board.totalTasks, 0);
  const title = '文'.repeat(85);
  for (let i = 1; i <= 320; i++) {
    store.createTask({ id: 'TASK-' + i, title, notes: title, status: 'done' });
  }
  const now = new Date().toISOString();
  for (let i = 1; i <= 300; i++) {
    store.saveWorkerMeta({
      workerId: 'wrk_' + i, taskId: 'TASK-' + i, taskSource: 'native', role: 'research', title,
      status: 'completed', archived: true, orchestratorNotified: true, latestActivity: title,
      provider: 'codex', model: 'm', reasoningEffort: 'high', createdAt: now, updatedAt: now,
    });
  }
  for (const args of [{ workspaceRoot }, {}]) {
    const result = await rpc('tools/call', { name: 'open_workstream', arguments: args });
    const snap = result.structuredContent;
    assert.deepEqual(snap.activeTasks, []);
    assert.deepEqual(snap.workers.active, []);
    assert.equal(snap.board.doneTasksTotal, 320);
    assert.equal(snap.workers.total, 300);
    assert.match(result.content[0].text, /320 项[\s\S]*300 个/);
  }
});

function largeSnapshot(): WorkstreamSnapshot {
  const createdAt = '2026-01-01T00:00:00Z';
  const timestamps = { createdAt, updatedAt: createdAt };
  return {
    state: {
      ...timestamps, active: true, title: 'test', workspaceRoot: '/project', workstreamDir: '/project/.workstream',
      taskSource: 'native', githubProject: defaultGitHubProjectConfig(),
    },
    tasks: Array.from({ length: 650 }, (_, i) => ({
      ...timestamps, id: 'TASK-' + i, taskSource: 'native', status: 'done', stage: null,
      title: '历史记录', notes: special.repeat(150), fields: {}, links: [],
    })),
    pendingQuestions: [], workers: [], handoffs: {}, waitingTaskIds: [], sharedFiles: [],
    attentionItems: [], threads: [], ledger: defaultLedger(), profiles: defaultWorkerProfiles(), detectedClis: [],
  };
}

function questionSet(id: string, context: string): PendingQuestionSet {
  const questions = QuestionsSchema.parse([{ header: '选择', question: '准备好了吗？', context, options: ['是', '否'] }]);
  return { id, owner: 'orchestrator', status: 'pending', taskId: 'TASK-0', createdAt: new Date().toISOString(), questions };
}

it('#214 keeps the Inbox pending when the newest valid question exceeds the old budget', () => {
  const source = largeSnapshot();
  source.pendingQuestions = [
    { ...questionSet('old', '这是历史问题'), status: 'answered' },
    questionSet('first', '这是第一个问题'), questionSet('new', '大'.repeat(11000)),
  ];
  const snap = compactSnapshot(source);
  assert.deepEqual(snap.pendingQuestions.map(q => q.id), ['first', 'new']);
  assert.equal(snap.pendingQuestionsTotal, 2);
  assert.ok(snap.tasks.some(t => t.id === 'TASK-0'));
  assert.ok(jsonBytes(snap) <= 480 * 1024);
});

it('#214 prioritizes older running, waiting, pending and unacknowledged workers and their tasks over history', () => {
  const source = largeSnapshot();
  const worker = (i: number, status: WorkerRunMeta['status'], archived: boolean): WorkerRunMeta => {
    const createdAt = new Date(1_700_000_000_000 + i * 1000).toISOString();
    return {
      workerId: 'wrk_' + i, taskId: 'TASK-' + i, taskSource: 'native', role: 'research',
      status, archived, orchestratorNotified: archived, model: 'gpt-5', reasoningEffort: 'high',
      title: 'test', provider: 'codex', latestActivity: special.repeat(80), createdAt, updatedAt: createdAt,
    };
  };
  const important = [worker(0, 'running', false), worker(1, 'waiting', false),
    worker(2, 'completed', false), worker(3, 'pending', false), worker(4, 'failed', false)];
  const history = Array.from({ length: 310 }, (_, i) => worker(314 - i, 'completed', true));
  important[0]!.turnStartedAt = '2026-12-31T00:00:00Z';
  source.workers = [...history, ...important];
  const snap = compactSnapshot(source);
  assert.equal(getWaveState(source).visible, true);
  assert.equal(getWaveState(snap).visible, true);
  assert.equal(snap.workers.find(w => w.workerId === 'wrk_0')?.turnStartedAt, important[0]!.turnStartedAt);
  for (const { workerId, taskId } of important) {
    assert.ok(snap.workers.some(w => w.workerId === workerId), workerId);
    assert.ok(snap.tasks.some(t => t.id === taskId), taskId);
  }
  assert.ok(jsonBytes(snap) <= 480 * 1024);
});

const response = { jsonrpc: '2.0' as const, id: 1, result: { content: [] } };
it('#214 never acknowledges a failed stdout write', async () => {
  const output = new Writable({ write() { throw new Error('write failed'); } });
  const transport = new FrameLimitedTransport(new PassThrough(), output);
  let acknowledged = false;
  transport.afterSend({ requestId: 1, signal: new AbortController().signal }, () => { acknowledged = true; });
  await assert.rejects(transport.send(response), /write failed/);
  assert.equal(acknowledged, false);
});

for (const outcome of ['success', 'async error', 'disconnect', 'abort', 'closed transport'] as const) {
  it('#214 gates acknowledgement on completion of stdout write: ' + outcome, async () => {
    let finish!: (error?: Error) => void;
    const output = new Writable({ write(_chunk, _encoding, done) { finish = done; } });
    const transport = new FrameLimitedTransport(new PassThrough(), output);
    const request = new AbortController();
    let count = 0;
    transport.afterSend({ requestId: 1, signal: request.signal }, () => count++);
    const sent = transport.send(response);
    await Promise.resolve();
    assert.equal(count, 0);
    if (outcome === 'async error') {
      finish(new Error('EPIPE'));
      await assert.rejects(sent, /EPIPE/);
    } else if (outcome === 'disconnect') {
      output.destroy();
      await assert.rejects(sent, /closed/);
    } else if (outcome === 'closed transport') {
      await transport.close();
      finish();
      await assert.rejects(sent, /closed/);
    } else {
      if (outcome === 'abort') request.abort();
      finish();
      await sent;
    }
    assert.equal(count, outcome === 'success' ? 1 : 0);
  });
}

it('#214 preserves answer identity, pending totals and multiple cards under extreme Inbox pressure', () => {
  const source = largeSnapshot();
  const last = questionSet('latest', long);
  source.pendingQuestions = Array.from({ length: 40 }, (_, i) => questionSet(String(i), special.repeat(1300)));
  source.pendingQuestions.push(last);
  const snap = compactSnapshot(source);
  assert.equal(snap.pendingQuestions.length, 41);
  assert.equal(snap.pendingQuestionsTotal, 41);
  const question = snap.pendingQuestions.at(-1)!.questions[0];
  assert.equal(question.compacted, true);
  assert.equal(question.question, last.questions[0].question);
  assert.deepEqual(question.options, last.questions[0].options);
  assert.ok(jsonBytes(snap) <= 480 * 1024);
  last.questions[0].options = [long];
  const preview = compactSnapshot(source).pendingQuestions.at(-1)!;
  assert.equal(preview.id, last.id);
  assert.equal(preview.questions[0].compacted, true);
  assert.deepEqual(preview.questions[0].options, []);
  assert.equal(preview.status, 'pending');
  const crowded = largeSnapshot();
  crowded.pendingQuestions = Array.from({ length: 500 }, (_, i) => questionSet(String(i), special.repeat(100)));
  const bounded = compactSnapshot(crowded);
  assert.equal(bounded.pendingQuestionsTotal, 500);
  assert.ok(bounded.pendingQuestions.length >= 2 && bounded.pendingQuestions.length < 500);
  assert.ok(jsonBytes(bounded) <= 480 * 1024);
});

function deliveryApproval() {
  const source = largeSnapshot();
  source.capabilities = { hasGitRepo: true, hasGitWorktree: true, defaultBranch: 'main', hasGitHubRemote: false };
  const task = source.tasks[0];
  task.status = 'in_review';
  source.workers = [{
    workerId: 'wrk_done', taskSource: 'native', taskId: task.id, title: 'delivery', role: 'implementation',
    status: 'completed', provider: 'codex', model: 'm', reasoningEffort: 'high', branchName: 'ws/wrk_done',
    createdAt: task.createdAt, updatedAt: task.updatedAt, orchestratorNotified: false,
  }];
  const set = questionSet('approve', '请确认这次交付');
  const question = set.questions[0];
  question.options = ['合并到 main'];
  source.pendingQuestions = [set];
  const answers = [{ header: question.header, question: question.question, answer: question.options[0] }];
  return { source, task, set, question, answers };
}

it('#214 compacted links preserve a PR added after approval was queued and disable automatic delivery', () => {
  const { source, task, set, question, answers } = deliveryApproval();
  set.prUrls = [];
  task.links = Array.from({ length: 20 }, (_, i) => ({ session_id: String(i).padStart(11, '0') }));
  const pr = { pr_url: 'https://github.com/a/b/pull/42' };
  task.links.push(pr);
  assert.equal(resolveBackendAction(set, answers, source), null);
  const snap = compactSnapshot(source);
  const [card] = snap.pendingQuestions;
  const summary = snap.tasks.find(t => t.id === task.id)!;
  assert.equal(card.questions[0].compacted, undefined);
  assert.equal(task.links.length, 21);
  assert.equal(summary.links.length, 17);
  assert.equal(resolveBackendAction(card, answers, snap), null);
  assert.deepEqual(summary.links[0], pr);
  assert.equal(summary.linksCompacted, true);
  assert.equal(task.linksCompacted, undefined);
  assert.deepEqual(task.links.at(-1), pr);

  // Even if no PR fits in the summary, missing links must block both local actions.
  pr.pr_url += 'x'.repeat(600);
  const partial = compactSnapshot(source);
  assert.equal(resolveBackendAction(set, answers, partial), null);
  const accept = [{ header: question.header, question: question.question, answer: '验收通过' }];
  partial.capabilities = { hasGitRepo: false, hasGitWorktree: false, defaultBranch: null, hasGitHubRemote: false };
  assert.equal(resolveBackendAction(set, accept, partial), null);
  task.links = task.links.slice(0, 1);
  const intact = compactSnapshot(source);
  assert.equal(intact.tasks.find(t => t.id === task.id)?.linksCompacted, undefined);
  assert.equal(resolveBackendAction(set, answers, intact)?.kind, 'local_merge');
});

for (const action of ['local_merge', 'accept']) {
  it('#214 Claude sidebar keeps stale approval pending through MCP ' + action, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-stale-approval-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const workspaceRoot = path.join(home, 'project');
    if (action === 'local_merge') {
      execFileSync('git', ['init', '-q', '-b', 'main', workspaceRoot]);
      execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: workspaceRoot });
    }
    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: path.join(home, 'data') });
    store.initializeProject();
    const task = store.createTask({ title: 'Delivery', status: 'in_review' });
    const { source, set, question, answers } = deliveryApproval();
    if (action === 'accept') {
      question.options = ['验收通过'];
      answers[0].answer = question.options[0];
    }
    store.saveWorkerMeta({ ...source.workers[0], taskId: task.id });
    const card = store.queueQuestions({ taskId: task.id, questions: set.questions });
    assert.deepEqual(card.prUrls, []);
    const { rpc } = await session(t, home, store);
    const sidebar = new Sidebar();
    const calls: string[] = [];
    const notices: string[] = [];
    const messages: string[] = [];
    let rejection: { isError?: boolean; structuredContent?: { staleApproval?: boolean } } = {};
    let requested: unknown;
    sidebar.host = {
      async call(name, args) {
        calls.push(name);
        const result = await rpc('tools/call', { name, arguments: args }, name, undefined, name === 'app_merge_and_verify');
        if (name === 'app_merge_and_verify') {
          requested = args.action;
          rejection = result;
        }
        return result;
      },
      toast: text => notices.push(text),
      say: async text => { messages.push(text); return null; },
      redraw() {}, scrollToEnd() {}, readFile: async () => '', copy: async () => false,
    };
    await sidebar.bind(workspaceRoot);
    const [pending] = sidebar.pendingQuestions();
    assert.equal(pending.id, card.id);
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/a/b/pull/42' }] });
    await sidebar.answer(pending, answers);
    assert.equal(requested, action);
    assert.equal(store.listQuestionSets()[0].status, 'pending');
    assert.equal(store.requireActiveTask(task.id).status, 'in_review');
    assert.deepEqual(calls, ['app_get_snapshot', 'app_merge_and_verify', 'app_get_snapshot']);
    assert.equal(sidebar.pendingQuestions()[0].id, card.id);
    assert.deepEqual(sidebar.snapshot.tasks[0].links, store.requireActiveTask(task.id).links);
    assert.equal(sidebar.mergingSetId, null);
    assert.equal(rejection.isError, true);
    assert.equal(rejection.structuredContent?.staleApproval, true);
    assert.match(notices.join(' '), /pull request/i);
    assert.deepEqual(messages, []);
  });
}

async function offlineProject(t: TestContext) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-task-frame-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  store.saveState({ taskSource: 'github_project', githubProject: {
    ...store.getState().githubProject, enabled: true, autoSyncOnTaskUpdate: true,
    owner: 'org', repo: 'repo', projectId: 'P', projectNumber: 1,
  } });
  const client = await session(t, home, store, { PATH: home + path.delimiter + process.env.PATH });
  return { store, ...client };
}

it('#214 Claude sidebar shows the GitHub sync failure returned by MCP', async t => {
  const { store, rpc } = await offlineProject(t);
  const sidebar = new Sidebar();
  const notices: string[] = [];
  sidebar.host = {
    async call(name, args) {
      return rpc('tools/call', { name, arguments: args }, name, undefined, name === 'app_trigger_github_sync');
    },
    toast: text => notices.push(text),
    say: async () => null, redraw() {}, scrollToEnd() {}, readFile: async () => '', copy: async () => false,
  };
  await sidebar.bind(store.workspaceRoot);
  await sidebar.syncGitHub();
  assert.match(notices.join(' '), /GitHub sync failed/);
});

it('#214 oversized task writes keep the local result and GitHub sync failure', async t => {
  const { store, call } = await offlineProject(t);
  const notes = long.repeat(4);
  const created = await call('create_task', { title: 'Large task', notes });
  const [saved] = store.listTasks().tasks;
  assert.equal(saved.notes, notes);
  const id = store.taskLabel(saved);
  const updated = await call('update_task', { taskId: id, title: 'Edited' });
  for (const { structuredContent: data, content } of [created, updated]) {
    assert.equal(data.truncated, true);
    assert.equal(data.task?.id, id);
    assert.equal(data.task.status, saved.status);
    assert.match(data.syncError, /GitHub authentication failed/);
    assert.match(content[0].text, /GitHub authentication failed/);
  }
});

it('#214 oversized sync errors retain a bounded UTF-8 diagnostic', async () => {
  let line = '';
  const output = new Writable({ write(chunk, _encoding, done) { line = chunk.toString(); done(); } });
  const transport = new FrameLimitedTransport(new PassThrough(), output);
  await transport.send({ jsonrpc: '2.0', id: 1, result: {
    content: [{ type: 'text', text: 'Updated TASK-42' }],
    structuredContent: { task: { id: 'TASK-42', status: 'in_review' }, syncError: 'Sync failed ' + long.repeat(4) },
  } });
  await transport.close();
  assert.ok(Buffer.byteLength(line) < 512 * 1024);
  const data = JSON.parse(line).result.structuredContent;
  assert.equal(data.truncated, true);
  assert.match(data.syncError, /^Sync failed /);
  assert.ok(jsonBytes(data.syncError) <= 2048);
  assert.equal(data.task.id, 'TASK-42');
  assert.equal(data.task.status, 'in_review');
});

it('#214 oversized responses retain the original request ID whenever a minimal error fits', async t => {
  let line = '';
  const output = new Writable({ write(chunk, _encoding, done) { line = chunk.toString(); done(); } });
  const transport = new FrameLimitedTransport(new PassThrough(), output);
  const overhead = jsonBytes({ jsonrpc: '2.0', id: '', error: { code: -32603, message: '' } }) + 1;
  const lastId = 'x'.repeat(512 * 1024 - overhead - 1);
  for (const id of ['x'.repeat(480 * 1024), '汉'.repeat(174735), lastId, lastId + 'x', 'x'.repeat(513 * 1024)]) {
    await transport.send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: long }] } });
    const frame = JSON.parse(line);
    const bytes = Buffer.byteLength(line);
    const fits = jsonBytes({ jsonrpc: '2.0', id, error: { code: -32603, message: '' } }) + 1 < 512 * 1024;
    t.diagnostic('ID ' + jsonBytes(id) + ' B, frame ' + bytes + ' B, hasId ' + ('id' in frame));
    assert.ok(bytes < 512 * 1024);
    assert.equal('id' in frame, fits);
    if (fits) assert.ok(frame.id === id);
    assert.ok(frame.error || frame.result?.structuredContent?.truncated);
  }
  await transport.close();
});

it('#214 compacted approval cannot turn a PR reference into local delivery', () => {
  const { source, set, question, answers } = deliveryApproval();
  question.detailedContext = '文'.repeat(35000) + ' PR #42';
  assert.equal(resolveBackendAction(set, answers, source), null);
  const snap = compactSnapshot(source);
  const [card] = snap.pendingQuestions;
  assert.equal(resolveBackendAction(card, answers, snap), null);
  assert.equal(card.questions[0].compacted, true);
  assert.equal(question.compacted, undefined);
  const complete = { ...set, questions: [{ ...question, detailedContext: undefined }] };
  assert.equal(resolveBackendAction(complete, answers, snap)?.kind, 'local_merge');

  const withoutGit = {
    ...snap, capabilities: { hasGitRepo: false, hasGitWorktree: false, defaultBranch: null, hasGitHubRemote: false },
  };
  const accept = [{ ...answers[0], answer: '验收通过' }];
  assert.equal(resolveBackendAction(complete, accept, withoutGit)?.kind, 'accept');
  assert.equal(resolveBackendAction(card, accept, withoutGit), null);

  question.mergeAction = { optionIndex: 0, repo: 'owner/repo', prNumbers: [42] };
  assert.ok(source.capabilities);
  source.capabilities.githubOrigin = 'owner/repo';
  assert.equal(resolveBackendAction(set, answers, source)?.kind, 'pr');
  assert.equal(resolveBackendAction(compactSnapshot(source).pendingQuestions[0], answers, source), null);
});

it('#214 newest attention survives oversized history and oversized latest notes', () => {
  const source = largeSnapshot();
  const item = (id: string, size: number) => ({
    id, taskId: 'TASK-0', target: 'document://report.md', resolvedPath: '/project/report.md',
    createdAt: new Date().toISOString(), dismissed: false, note: 'x'.repeat(size),
  });
  const newest = item('new', 10);
  for (const size of [8100, 8300]) {
    source.attentionItems = [newest, item('old', size), { ...item('seen', 1), dismissed: true }];
    const snap = compactSnapshot(source);
    assert.deepEqual(snap.attentionItems[0], newest);
    assert.equal(snap.attentionItemsTotal, 2);
  }
  source.attentionItems = [{ ...newest, note: long }];
  const snap = compactSnapshot(source);
  assert.equal(snap.attentionItemsTotal, 1);
  const [first] = snap.attentionItems;
  assert.equal(first.id, newest.id);
  assert.equal(first.taskId, newest.taskId);
  assert.equal(first.target, newest.target);
  assert.equal(first.resolvedPath, newest.resolvedPath);
  assert.equal(first.createdAt, newest.createdAt);
  assert.equal(first.dismissed, false);
  assert.equal(first.truncated, true);
  assert.ok(first.note.endsWith('…'));
  assert.ok(jsonBytes(snap.attentionItems) <= 8192);
});

for (const name of ['spawn_worker', 'spawn_validator']) {
  it('#214 rejects oversized native dispatch before persisting ' + name, async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-native-frame-'));
    const workspaceRoot = path.join(home, 'project');
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    fs.mkdirSync(workspaceRoot);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspaceRoot, encoding: 'utf8' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'base');
    const store = new WorkstreamStore({ workspaceRoot, pluginDataDir: path.join(home, 'data') });
    store.initializeProject();
    const task = store.createTask({ title: 'Review the change' });
    const { rpc, call } = await session(t, home, store);
    const args = name === 'spawn_worker'
      ? { taskId: task.id, title: 'test', provider: 'antigravity', role: 'research', includePlan: false, skills: [] }
      : { taskId: task.id, skills: [] };
    const prompt = '汉'.repeat(174350);
    const params = { name, arguments: { workspaceRoot, ...args, ...(name === 'spawn_worker' ? { prompt } : { branchName: prompt }) } };
    const before = git('worktree', 'list', '--porcelain');
    const result = await rpc('tools/call', params, name, 2, true);
    t.diagnostic('request ' + (jsonBytes({ jsonrpc: '2.0', id: 2, method: 'tools/call', params }) + 1) +
      ' B, running ' + store.listWorkers().filter(w => w.status === 'running').length);
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /512 KiB/);
    assert.match(result.content[0].text, name === 'spawn_worker' ? /includePlan: false/ : /plan\.md/);
    if (name === 'spawn_worker') {
      const withId = await rpc('tools/call', {
        name, arguments: { workspaceRoot, ...args, prompt: '汉'.repeat(140000) },
      }, 'native brief plus large request ID', '汉'.repeat(34350), true);
      assert.equal(withId.isError, true);
    }
    assert.equal(store.listWorkers().length, 0);
    assert.deepEqual(store.readTask(task.id), task);
    assert.equal(git('worktree', 'list', '--porcelain'), before);
    assert.equal(git('branch', '--list', 'ws/*'), '');
    assert.deepEqual(fs.readdirSync(store.runsDir), []);
    const normal = special.repeat(5000) + marker;
    const ok = await call(name, name === 'spawn_worker' ? { ...args, prompt: normal } : args);
    const worker = ok.structuredContent.worker;
    assert.equal(worker.status, 'running');
    assert.equal(worker.nativeSubagentBrief, store.requireActiveWorker(worker.workerId).nativeSubagentBrief);
    if (name === 'spawn_worker') {
      const projected = structuredClone(ok);
      projected.structuredContent.worker.nativeSubagentBrief = worker.nativeSubagentBrief.replace(normal, prompt);
      const bytes = jsonBytes({ jsonrpc: '2.0', id: 2, result: projected }) + 1;
      t.diagnostic('unbounded native response ' + bytes + ' B');
      assert.ok(bytes >= 512 * 1024);
      assert.equal(worker.nativeSubagentBrief, buildWorkerBrief({
        workerId: worker.workerId, taskId: task.id, prompt: normal, sharedDir: store.sharedDir,
        handoffOutputPath: path.join(store.handoffsDir, worker.workerId + '.json'),
      }));
    } else assert.match(worker.nativeSubagentBrief, /Independently review/);
  });
}

it('keeps snapshots usable and external dispatch identifiable with 525 KB titles', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-title-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  const title = '大'.repeat(175000);
  store.initializeProject(title);
  const task = store.createTask({ title: 'Small' });
  // Keep the CLI unavailable: an external dispatch still returns a durable worker record.
  const { call } = await session(t, home, store, { PATH: '/usr/bin:/bin' });
  for (const name of ['open_workstream', 'app_get_snapshot']) {
    const snap = (await call(name)).structuredContent;
    assert.equal(snap.state.workspaceRoot, store.workspaceRoot);
    assert.ok(jsonBytes(snap.state.title) <= 512);
    assert.match(snap.state.title, /^大+…$/);
    if (name === 'open_workstream') assert.equal(snap.activeTasks[0].id, task.id);
    else assert.equal(snap.tasks[0].planPath, store.taskPlanPath(task.id));
  }
  assert.equal(store.getState().title, title);
  const result = await call('spawn_worker', {
    taskId: task.id, title, prompt: 'Inspect this project', provider: 'droid', role: 'research', skills: [],
  });
  const [worker] = store.listWorkers();
  assert.equal(result.structuredContent.truncated, true);
  assert.deepEqual(result.structuredContent.worker, {
    workerId: worker.workerId, taskId: task.id, provider: 'droid', status: worker.status,
  });
  assert.ok(result.content[0].text.includes(worker.workerId));
});
