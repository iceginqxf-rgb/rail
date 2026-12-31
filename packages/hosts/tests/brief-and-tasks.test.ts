import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, type TestContext } from 'node:test';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { WorkstreamBrief } from '../../core/server/types.js';
import { session } from './fixtures/mcp-session.js';

it('大项目的简报和默认任务页都小于 8 KiB，详情按需读取', async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-brief-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject('项目简报');
  const statuses = ['backlog', 'todo', 'staging', 'in_review', 'in_progress'] as const;
  const notes = '仅详情可见'.repeat(180);
  for (let i = 1; i <= 141; i++) {
    store.createTask({
      id: 'TASK-' + i, title: '优化项目任务列表与进度显示 ' + i, notes,
      status: i <= 100 ? 'done' : i === 101 ? 'canceled' : statuses[i % 5],
      priority: i % 2 ? 'High' : 'Low',
    });
  }
  for (let i = 1; i <= 8; i++) store.updateLedger({ historyEntry: '进度' + i, current: '核对看板' });
  const { call, frameBytes } = await session(t, home, store);
  const open = await call('open_workstream');
  const list = await call('list_tasks');
  for (const name of ['open_workstream', 'list_tasks']) assert.ok(frameBytes.get(name)! < 8192, name);
  assert.doesNotMatch(JSON.stringify([open, list]), /detectedClis|仅详情可见|planPath|githubIssue|"fields"|"links"/);
  const brief: WorkstreamBrief = open.structuredContent;
  assert.equal(brief.board.totalTasks, 141);
  assert.equal(brief.board.activeTasksTotal, 40);
  assert.equal(brief.board.doneTasksTotal, 100);
  assert.equal(brief.activeTasks.length, 15);
  assert.equal(brief.activeTasksTruncated, true);
  assert.deepEqual(brief.ledger.recentHistory.map(h => h.text), ['进度6', '进度7', '进度8']);
  assert.equal(brief.knownProjects, undefined);
  assert.match(open.content[0].text, /read_task/);
  const page = list.structuredContent;
  assert.equal(page.tasks.length, 30);
  assert.equal(page.tasksTotal, 40);
  assert.equal(page.allTasksTotal, 141);
  assert.equal(page.hasMore, true);
  assert.equal(page.limit, 30);
  assert.equal(page.offset, 0);
  assert.deepEqual(page.countsByStatus, { done: 100, canceled: 1, in_progress: 8, in_review: 8, staging: 8, todo: 8, backlog: 8 });
  assert.deepEqual(page.countsByStatus, brief.board.countsByStatus);
  assert.deepEqual(page.columns, brief.board.columns);
  for (const [index, expected] of brief.activeTasks.entries()) {
    assert.deepEqual(page.tasks[index], { ...expected, hasPlan: true });
    assert.equal(expected.status, index < 8 ? 'in_progress' : 'in_review');
  }
  assert.equal((await call('read_task', { taskId: page.tasks[0].id })).structuredContent.task.notes, notes);
  const tail = (await call('list_tasks', { offset: 30 })).structuredContent;
  assert.equal(tail.tasks.length, 10);
  assert.equal(tail.hasMore, false);
  assert.equal(tail.tasks.at(-1).status, 'backlog');
  const all = (await call('list_tasks', { includeDone: true, limit: 200 })).structuredContent;
  assert.equal(all.tasksTotal, 141);
  assert.equal(all.tasks.at(-1).status, 'canceled');
  assert.deepEqual(all.tasks.slice(0, 40), [...page.tasks, ...tail.tasks]);
  const done = (await call('list_tasks', { statuses: ['done'], limit: 4, offset: 94 })).structuredContent;
  assert.equal(done.tasksTotal, 100);
  assert.equal(done.limit, 4);
  assert.equal(done.offset, 94);
  assert.equal(done.hasMore, true);
  assert.deepEqual(done.tasks, all.tasks.slice(134, 138));
  assert.deepEqual(done.countsByStatus, page.countsByStatus);
  const canceled = (await call('list_tasks', { statuses: ['canceled'], includeDone: false })).structuredContent;
  assert.deepEqual(canceled.tasks, all.tasks.slice(-1));
  const takeover = (await call('take_over_workstream')).structuredContent;
  assert.equal(takeover.ledger.history.length, 5);
  assert.equal(takeover.state.workstreamDir, undefined);
});

it('长标题和大量交付并存时保留任务页与运行中的 Worker，打开项目不代替复核', async t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-live-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  for (let i = 1; i <= 30; i++) store.createTask({ title: '🚀测试标题'.repeat(100) });
  fs.unlinkSync(store.taskPlanPath('TASK-1'));
  const time = new Date().toISOString();
  for (let i = 0; i < 100; i++) {
    store.saveWorkerMeta({
      workerId: 'wrk_' + i, taskId: 'TASK-1', title: '内部详情', taskSource: 'native',
      role: 'research', provider: 'codex', model: 'm', reasoningEffort: 'low',
      status: i === 0 ? 'running' : i === 1 ? 'pending' : 'completed',
      orchestratorNotified: i === 2, createdAt: time, updatedAt: time,
    });
  }
  store.addAttentionItem({ note: '内部详情', target: 'readme.md' });
  const { call, rpc, frameBytes } = await session(t, home, store);
  const brief: WorkstreamBrief = (await call('open_workstream')).structuredContent;
  assert.equal(brief.workers.total, 100);
  assert.equal(brief.workers.unreviewed, 97);
  assert.equal(brief.workers.running, 1);
  assert.equal(brief.workers.pending, 1);
  assert.equal(brief.workers.truncated, true);
  assert.equal(brief.attentionItemsTotal, 1);
  assert.doesNotMatch(JSON.stringify(brief), /内部详情/);
  assert.deepEqual(brief.workers.active.slice(0, 2).map(w => w.workerId).sort(), ['wrk_0', 'wrk_1']);
  assert.ok(!brief.workers.active.some(w => w.workerId === 'wrk_2'));
  assert.equal(brief.activeTasks.length, 15);
  assert.equal(store.readWorkerMeta('wrk_3')?.orchestratorNotified, false);
  const page = (await call('list_tasks')).structuredContent;
  assert.equal(page.tasks.length, 30);
  assert.equal(page.tasks.find((task: { id: string }) => task.id === 'TASK-1').hasPlan, false);
  for (const name of ['open_workstream', 'list_tasks']) assert.ok(frameBytes.get(name)! < 8192, name);
  for (const args of [{ limit: 201 }, { limit: 0 }, { offset: -1 }, { offset: 1.5 }]) {
    const response = await rpc('tools/call', {
      name: 'list_tasks', arguments: { workspaceRoot: store.workspaceRoot, ...args },
    }, '非法分页参数', undefined, true);
    assert.ok(response.isError);
  }
});

function reviewProject(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-review-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: path.join(home, 'project'), pluginDataDir: path.join(home, 'data') });
  store.initializeProject();
  const worker = (workerId: string, status: 'running' | 'waiting' | 'completed') => {
    const time = new Date().toISOString();
    store.saveWorkerMeta({
      workerId, status, taskSource: store.getTaskSource(), taskId: 'TASK-1', title: '跟进任务',
      role: 'research', provider: 'codex', model: 'm', reasoningEffort: 'low',
      orchestratorNotified: false, createdAt: time, updatedAt: time,
    });
  };
  return { store, worker, connect: () => session(t, home, store) };
}

it('50 列 GitHub 看板保留准确计数与活跃 Worker，分页能逐条推进到末尾', async t => {
  const { store, worker, connect } = reviewProject(t);
  const projectId = 'PVT_kwDOA1B2C3D4E5F6';
  const statusColumns = Array.from({ length: 50 }, (_, i) => ({
    id: 'option-' + i, name: i === 0 ? 'Done' : '自定义开发流程看板阶段 ' + i,
  }));
  store.saveState({ githubProject: {
    enabled: true, projectId, statusFieldId: 'F', statusColumns, autoSyncOnTaskUpdate: false,
  } });
  const counts: Record<string, number> = { done: 100 };
  for (const { id } of statusColumns.slice(1)) counts[`gh:${projectId}:${id}`] = 0;
  const ids = new Set<string>();
  for (let i = 1; i <= 141; i++) {
    const status = i <= 100 ? 'done' : `gh:${projectId}:option-${i - 100}` as const;
    const id = 'TASK-' + i;
    store.createTask({ id, title: '复核任务'.repeat(85), status });
    if (status !== 'done') {
      counts[status]++;
      ids.add(id);
    }
  }
  worker('wrk_running', 'running');
  const { call, frameBytes } = await connect();
  const brief: WorkstreamBrief = (await call('open_workstream')).structuredContent;
  const first = (await call('list_tasks')).structuredContent;
  const single = (await call('list_tasks', { limit: 1 })).structuredContent;
  t.diagnostic(`默认页 ${first.tasks.length} 条，limit=1 返回 ${single.tasks.length} 条`);
  assert.ok(frameBytes.get('open_workstream')! < 8192);
  assert.deepEqual(brief.board.countsByStatus, counts);
  assert.equal(brief.board.totalTasks, 141);
  assert.equal(brief.board.columnsTruncated, true);
  assert.equal(first.columnsTruncated, true);
  assert.ok(brief.activeTasks.length > 0);
  assert.equal(brief.workers.active[0].workerId, 'wrk_running');
  assert.equal(single.tasks.length, 1);
  assert.equal(single.tasks[0].id, first.tasks[0].id);
  let offset = 0;
  for (;;) {
    const page = (await call('list_tasks', { offset })).structuredContent;
    assert.ok(frameBytes.get('list_tasks')! < 8192);
    assert.deepEqual(page.countsByStatus, counts);
    assert.equal(page.offset, offset);
    assert.equal(page.tasksTotal, 41);
    assert.ok(page.tasks.length > 0);
    for (const task of page.tasks) assert.ok(ids.delete(task.id), task.id);
    offset += page.tasks.length;
    assert.equal(page.hasMore, ids.size > 0);
    if (!page.hasMore) break;
  }
  assert.equal(offset, 41);
  const last = (await call('list_tasks', { statuses: [`gh:${projectId}:option-41`] })).structuredContent;
  assert.equal(last.tasks[0].id, 'TASK-141');
});

it('接手时 20 个长标题不挤掉运行中的 Worker、恢复监听提示和待复核数量', async t => {
  const { store, worker, connect } = reviewProject(t);
  for (let i = 0; i < 20; i++) store.createTask({ title: '长'.repeat(85), status: 'in_progress' });
  worker('wrk_live', 'running');
  worker('wrk_done', 'completed');
  const { call, frameBytes } = await connect();
  const result = await call('take_over_workstream');
  const text: string = result.content[0].text;
  t.diagnostic(`包含运行中 Worker ID ${text.includes('wrk_live')}，包含恢复监听提示 ${text.includes('attach a watcher')}`);
  assert.ok(text.includes('wrk_live'));
  assert.equal(result.structuredContent.workers.active[0].workerId, 'wrk_live');
  assert.equal(result.structuredContent.workers.unreviewed, 1);
  assert.match(text, /attach a watcher/);
  assert.match(text, /待复核 1/);
  assert.match(text, /省略/);
  assert.ok(frameBytes.get('take_over_workstream')! < 8192);
  assert.equal(store.readWorkerMeta('wrk_done')?.orchestratorNotified, false);
});

it('只有等待中的 Worker 时，简报保留该 Worker 并单独计数', async t => {
  const { store, worker, connect } = reviewProject(t);
  store.createTask({ title: '等待用户' });
  worker('wrk_wait', 'waiting');
  const { call } = await connect();
  const result = await call('open_workstream');
  const { workers } = result.structuredContent;
  t.diagnostic(JSON.stringify(workers));
  assert.equal(workers.total, 1);
  assert.equal(workers.waiting, 1);
  assert.equal(workers.running + workers.pending + workers.unreviewed, 0);
  assert.deepEqual(workers.active.map((w: { workerId: string }) => w.workerId), ['wrk_wait']);
  assert.match(result.content[0].text, /等待 1/);
});
