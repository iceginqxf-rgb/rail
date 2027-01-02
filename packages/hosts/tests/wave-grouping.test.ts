import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { GitHubProjectSync } from '../../core/server/github/github-sync.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { createDefaultMergePipelineDeps, runMergeAndVerifyPipeline } from '../../core/server/workers/merge-pipeline.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import { translate } from '../../ui/i18n/translate.js';
import type { TaskRecord, WorkerRunMeta } from '../../ui/types.js';
import { getWaveState, waveLabel } from '../../ui/utils/agent-groups.js';

const time = (minute: number) => new Date(Date.UTC(2026, 11, 31, 0, minute)).toISOString();

function run(id: string, start: number, end?: number): WorkerRunMeta {
  return {
    workerId: id, taskId: id, title: id, provider: 'codex', role: 'implementation', model: 'm',
    reasoningEffort: 'high', status: end === undefined ? 'running' : 'completed',
    orchestratorNotified: false, createdAt: time(start), finishedAt: end === undefined ? null : time(end),
  };
}

function wave(workers: WorkerRunMeta[], statuses: Record<string, TaskRecord['status']> = {}) {
  const tasks = workers.map(({ taskId: id }): TaskRecord => ({
    id, title: id, status: statuses[id] ?? 'in_review', stage: null, updatedAt: time(60), notes: '', links: [],
  }));
  return getWaveState({ workers, tasks });
}

const label = (state: ReturnType<typeof wave>) => waveLabel(state, (key, vars) => translate('zh-CN', key, vars), id => id);

it('双侧栏共用的单任务进度排除历史任务、已归档记录和终态任务', () => {
  const state = wave([
    run('审核', 0, 2), run('进行中', 1, 3), run('预发布', 2, 4), run('本次', 10),
    { ...run('过期尝试', 2, 12), taskId: '本次', updatedAt: time(30) },
    { ...run('归档', 3, 14), archived: true }, run('完成', 4, 15), run('取消', 4, 15),
  ], { 进行中: 'in_progress', 预发布: 'staging', 完成: 'done', 取消: 'canceled' });
  assert.deepEqual(state.activeWorkers.map(w => w.workerId), ['本次']);
  assert.equal(label(state), '批次 · 0/1 已完成');
});

it('按闭区间重叠链统计进度，最后一个锚点结束后隐藏', () => {
  const a = run('甲', 0, 3);
  const b = run('乙', 3);
  const c = run('丙', 5);
  assert.equal(label(wave([c, a, b])), '批次 · 1/3 已完成');
  assert.equal(label(wave([c, run('乙', 3, 6), a])), '批次 · 2/3 已完成');
  const finished = wave([a, run('乙', 3, 6), run('丙', 5, 7)]);
  assert.equal(finished.visible, false);
  assert.deepEqual(finished.activeWorkers, []);
});

it('未复核失败和异常中断保留各自的波次，不跨越空闲间隔', () => {
  for (const status of ['failed', 'interrupted'] as const) {
    const failed = { ...run('失败', 0, 4), status, failureReason: 'process_exited_unexpectedly' };
    const state = wave([failed, run('同批', 2, 5), run('无关', 6, 7), run('新批', 9)], { 失败: 'done' });
    assert.deepEqual(state.activeWorkers.map(w => w.workerId), ['失败', '同批', '新批']);
    assert.ok(state.hasFailed);
    assert.equal(label(wave([failed])), '失败 · 失败');
    assert.equal(wave([{ ...failed, orchestratorNotified: true }]).visible, false);
  }
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ws-wave-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['-C', root, 'init', '-q'], { stdio: 'ignore' });
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: join(root, 'data') });
  const sync = new GitHubProjectSync(store);
  const options = ['In Progress', 'In Review', 'Done', 'QA', 'Staging'].map((name, i) => ({ id: String(i), name }));
  store.saveState({ taskSource: 'github_project', githubProject: {
    enabled: true, owner: 'org', repo: 'r', projectId: 'P', projectNumber: 1,
    statusFieldId: 'F', statusColumns: options, autoSyncOnTaskUpdate: false,
  } });
  const nodes = new Map<number, ReturnType<typeof card>>();
  function card(number: number, optionId: string | null, state = 'OPEN', stateReason = 'COMPLETED', kind = 'Issue') {
    const node = {
      id: 'item' + number, statusValue: optionId === null ? null : { optionId },
      content: { __typename: kind, id: 'node' + number, number, title: '任务' + number, state, stateReason,
        url: 'https://github.com/org/r/' + (kind === 'Issue' ? 'issues/' : 'pull/') + number,
        repository: { nameWithOwner: 'org/r' } },
    };
    nodes.set(number, node);
    return node;
  }
  const edits: number[] = [];
  const closes: number[] = [];
  const fail = new Set<number>();
  const onEdit = new Map<number, () => void>();
  const calls: string[][] = [];
  const runGh = async (args: string[]) => {
    calls.push(args);
    switch (args.slice(0, 2).join(' ')) {
      case 'api graphql': {
        const id = args.find(arg => arg.startsWith('itemId='))?.slice(7);
        const node = [...nodes.values()].find(node => node.id === id);
        return JSON.stringify({ data: {
          item: node && { ...node, project: { id: 'P' } },
          user: { projectV2: { id: 'P', statusField: { id: 'F', options },
            items: { nodes: [...nodes.values()], pageInfo: { hasNextPage: false } } } },
        } });
      }
      case 'pr merge': return '';
      case 'pr view': return JSON.stringify({
        state: 'MERGED', body: 'Closes #215, #216\nRefs #219\n<!-- Closes #219 -->\n~~~\nFixes #219\n~~~',
        closingIssuesReferences: [{ url: 'https://github.com/org/r/issues/217' }, { url: 'https://github.com/org/other/issues/219' }],
      });
      case 'issue view': return 'OPEN';
      case 'issue close': closes.push(Number(args[2])); return '';
      case 'project item-edit': {
        const id = args[args.indexOf('--id') + 1];
        const node = [...nodes.values()].find(node => node.id === id)!;
        const number = node.content.number;
        onEdit.get(number)?.();
        if (fail.has(number)) throw new Error('写入失败');
        node.statusValue = { optionId: args[args.indexOf('--single-select-option-id') + 1]! };
        edits.push(number);
        return '';
      }
      default: throw new Error(args.join(' '));
    }
  };
  t.mock.method(sync as unknown as { runGh: typeof runGh }, 'runGh', runGh);
  function addWorkers(number: number) {
    for (const status of ['completed', 'failed', 'interrupted', 'waiting'] as const) {
      store.saveWorkerMeta({
        ...run('wrk_' + number + status, 0, 2), taskId: 'TASK-' + number, taskSource: 'github_project',
        status, failureReason: null, updatedAt: time(2),
      });
    }
  }
  function checkDone(number: number) {
    const task = store.requireActiveTask('TASK-' + number);
    assert.equal(task.status, 'done');
    assert.equal(task.githubStatusPending, false);
    assert.equal(nodes.get(number)?.statusValue?.optionId, '2');
    for (const status of ['completed', 'failed', 'interrupted', 'waiting']) {
      const meta = store.requireActiveWorker('wrk_' + number + status);
      assert.equal(!!meta.archived, status !== 'waiting');
    }
  }
  return { store, sync, card, options, edits, closes, calls, fail, onEdit, addWorkers, checkDone };
}

it('一个 PR 同时完成正文、GitHub 关闭引用和多个显式链接的任务，归档终态 Worker', async (t: TestContext) => {
  const f = fixture(t);
  for (const n of [215, 216, 217, 218, 219]) f.card(n, '1');
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  for (const n of [215, 216, 217, 218]) f.addWorkers(n);
  f.store.updateTask('TASK-218', { status: 'done', githubStatusPending: false });
  for (const n of [215, 218]) f.store.updateTask('TASK-' + n, { addLinks: [{ pr_url: 'https://github.com/org/r/pull/300' }] });
  const result = await f.sync.mergePullRequest({ prNumber: 300, expectedRepo: 'org/r', deleteBranch: false });
  if (!result.merged) throw new Error(result.reason);
  assert.deepEqual(result.syncErrors, []);
  assert.deepEqual(result.taskIds.sort(), ['TASK-215', 'TASK-216', 'TASK-217', 'TASK-218']);
  assert.deepEqual(f.edits.sort(), [215, 216, 217, 218]);
  assert.deepEqual(f.closes.sort(), [215, 216, 217, 218]);
  for (const n of f.edits) f.checkDone(n);
  assert.equal(f.store.requireActiveTask('TASK-219').status, 'in_review');
});

it('关闭 Issue 后对账只修正标准进行中和待审核列，保留自定义列、空列、未计划和未合并 PR', async (t: TestContext) => {
  const f = fixture(t);
  f.card(1, '0');
  f.card(2, '1');
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  f.addWorkers(1);
  f.addWorkers(2);
  f.store.updateTask('TASK-1', { status: 'in_review' });
  f.card(1, '0', 'CLOSED');
  f.card(2, '1', 'CLOSED');
  f.card(3, '3', 'CLOSED');
  f.card(4, null, 'CLOSED');
  f.card(5, '1', 'CLOSED', 'NOT_PLANNED');
  f.card(6, '0', 'CLOSED', '', 'PullRequest');
  f.card(7, '1', 'CLOSED');
  f.card(8, '4', 'CLOSED');
  f.card(9, '2', 'CLOSED');
  f.fail.add(2);
  assert.deepEqual((await f.sync.syncAllTasks()).errors.map(e => e.taskId), ['TASK-2']);
  assert.ok(f.store.requireActiveTask('TASK-2').githubStatusPending);
  f.store.updateTask('TASK-9', { status: 'in_progress' });
  f.fail.clear();
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  assert.ok(f.calls.some(args => args[3]?.includes('stateReason')));
  f.checkDone(1);
  f.checkDone(2);
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9].map(n => f.store.requireActiveTask('TASK-' + n).status),
    ['gh:P:3', 'gh:P:', 'in_review', 'in_progress', 'done', 'staging', 'done']);
  assert.equal((await f.sync.syncAllTasks()).synced, 0);
  assert.deepEqual(f.edits.sort(), [1, 2, 7]);
});

it('合并流水线逐项处理任务，一个看板写入失败不阻断其他任务并保留重试', async (t: TestContext) => {
  const f = fixture(t);
  f.card(215, '0');
  f.card(216, '1');
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  f.fail.add(215);
  execFileSync('git', ['-C', f.store.workspaceRoot, 'remote', 'add', 'origin', 'https://github.com/org/r.git'], { stdio: 'ignore' });
  const deps = createDefaultMergePipelineDeps({ store: f.store, github: f.sync, runner: new WorkerRunner(f.store) });
  deps.capabilities = () => ({ defaultBranch: 'main', hasGitRepo: true, hasGitWorktree: true, hasGitHubRemote: true });
  deps.workspaceRepositories = () => [{
    targetRepo: 'r',
    workspaceRoot: f.store.workspaceRoot,
    githubRepo: 'org/r',
    name: 'r',
    path: '.',
  }];
  deps.runCommand = async () => ({ exitCode: 0, stdout: 'fbd2407', stderr: '' });
  const result = await runMergeAndVerifyPipeline(deps, { prNumbers: [300], expectedRepo: 'org/r', verify: false });
  assert.deepEqual(result.mergedPrs, [300]);
  assert.deepEqual(result.cleanupResults.map(r => r.taskId).sort(), ['TASK-215', 'TASK-216']);
  assert.deepEqual(result.syncErrors, ['TASK-215 完成状态或归档同步失败']);
  assert.ok(f.store.requireActiveTask('TASK-215').githubStatusPending);
  assert.deepEqual(f.edits, [216]);
  f.fail.clear();
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  assert.deepEqual(f.edits, [216, 215]);
});

it('恢复实现 Worker 后只按本轮起点计算重叠，复核完成不能遮蔽锚点', () => {
  const resumed = { ...run('实现', 0), turnStartedAt: time(20) };
  const idle = run('历史', 6, 9);
  const review = { ...run('复核', 12, 16), taskId: '实现', role: 'review' as const };
  for (const workers of [[idle, resumed], [resumed, idle, review], [review, idle, resumed]]) {
    const state = wave(workers);
    assert.equal(label(state), '批次 · 0/1 已完成');
    assert.deepEqual(state.activeWorkers, [resumed]);
  }
  const ended = { ...resumed, status: 'completed' as const, finishedAt: time(23) };
  assert.equal(label(wave([idle, review, ended, run('并行', 22)])), '批次 · 1/2 已完成');
});

it('关闭后写入失败，用户改到 QA 或清空时取消自动完成，显式选列仍生效', async (t: TestContext) => {
  const f = fixture(t);
  for (const n of [1, 2, 3]) {
    f.card(n, '1', 'CLOSED');
    f.fail.add(n);
  }
  assert.equal((await f.sync.syncAllTasks()).errors.length, 3);
  f.fail.clear();
  f.card(1, '3', 'CLOSED');
  f.card(2, null, 'CLOSED');
  f.card(3, '3', 'CLOSED');
  f.store.updateTask('TASK-3', { status: 'done' });
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  assert.deepEqual(f.edits, [3]);
  for (const [id, status] of [['TASK-1', 'gh:P:3'], ['TASK-2', 'gh:P:']] as const) {
    const task = f.store.requireActiveTask(id);
    assert.equal(task.status, status);
    assert.equal(task.githubStatusPending, false);
  }
  assert.equal((await f.sync.syncAllTasks()).synced, 0);
});

it('确认合并后以远端当前列为准，只完成进行中和待审核任务', async (t: TestContext) => {
  const f = fixture(t);
  for (const n of [215, 216, 217, 218, 220, 221]) f.card(n, n === 216 ? null : '1');
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  for (const n of [218, 220, 221]) {
    f.store.updateTask('TASK-' + n, { addLinks: [{ pr_url: 'https://github.com/org/r/pull/300' }] });
  }
  f.addWorkers(215);
  f.addWorkers(216);
  f.card(215, '3');
  f.card(217, '0');
  f.card(220, '4');
  f.card(221, '已删除');
  const result = await f.sync.mergePullRequest({ prNumber: 300, expectedRepo: 'org/r', deleteBranch: false });
  if (!result.merged) throw new Error(result.reason);
  assert.deepEqual(f.edits.sort(), [217, 218]);
  assert.deepEqual([215, 216, 217, 218, 220, 221].map(n => f.store.requireActiveTask('TASK-' + n).status),
    ['gh:P:3', 'gh:P:', 'done', 'done', 'staging', 'in_review']);
  for (const n of [215, 216]) {
    assert.equal(f.store.requireActiveTask('TASK-' + n).githubStatusPending, false);
    assert.ok(!f.store.requireActiveWorker('wrk_' + n + 'completed').archived);
  }
});

it('合并后的自动写入失败，直接重试也须重新读取远端自定义列', async (t: TestContext) => {
  const f = fixture(t);
  f.card(215, '1');
  await f.sync.syncAllTasks();
  f.fail.add(215);
  await f.sync.mergePullRequest({ prNumber: 300, expectedRepo: 'org/r', deleteBranch: false });
  f.fail.clear();
  f.card(215, '3');
  const task = await f.sync.syncTask(f.store.requireActiveTask('TASK-215'));
  assert.equal(task.status, 'gh:P:3');
  assert.equal(task.githubStatusPending, false);
  assert.deepEqual(f.edits, []);
});

it('写入超时后重读卡片，不能在内部重试时覆盖新选列', async (t: TestContext) => {
  const f = fixture(t);
  f.card(1, '0', 'CLOSED');
  f.onEdit.set(1, () => {
    f.onEdit.delete(1);
    f.card(1, '3', 'CLOSED');
    throw new Error('ETIMEDOUT');
  });
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  assert.equal(f.calls.filter(args => args[1] === 'item-edit').length, 1);
  assert.equal(f.store.requireActiveTask('TASK-1').status, 'gh:P:3');
  assert.deepEqual(f.edits, []);
});

it('关闭纠正失败后重新打开 Issue，直接重试放弃自动完成', async (t: TestContext) => {
  const f = fixture(t);
  f.card(1, '1', 'CLOSED');
  f.fail.add(1);
  assert.equal((await f.sync.syncAllTasks()).errors.length, 1);
  f.card(1, '1', 'OPEN');
  f.fail.clear();
  const task = await f.sync.syncTask(f.store.requireActiveTask('TASK-1'));
  assert.equal(task.status, 'in_review');
  assert.equal(task.githubStatusPending, false);
  assert.deepEqual(f.edits, []);
});

it('Done 列被删除后不重试旧目标，也不在合并时改动卡片', async (t: TestContext) => {
  const f = fixture(t);
  f.card(1, '1', 'CLOSED');
  f.card(215, '0');
  f.fail.add(1);
  assert.equal((await f.sync.syncAllTasks()).errors.length, 1);
  f.fail.clear();
  f.options.splice(2, 1);
  await f.sync.mergePullRequest({ prNumber: 300, expectedRepo: 'org/r', deleteBranch: false });
  assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
  assert.equal(f.store.requireActiveTask('TASK-1').status, 'in_review');
  assert.equal(f.store.requireActiveTask('TASK-215').status, 'in_progress');
  assert.deepEqual(f.edits, []);
  assert.equal((await f.sync.syncAllTasks()).synced, 0);
});

for (const source of ['merge', 'issue'] as const) {
  it(`${source === 'merge' ? '合并 PR' : '关闭 Issue'} 后自动完成失败时，Worker 交接和两次同步均保留 QA 与空列`, async (t: TestContext) => {
    const f = fixture(t);
    for (const n of [215, 216]) {
      f.card(n, '0', source === 'merge' ? 'OPEN' : 'CLOSED');
      f.fail.add(n);
    }
    const pull = await f.sync.syncAllTasks();
    if (source === 'merge') {
      assert.deepEqual(pull.errors, []);
      const result = await f.sync.mergePullRequest({ prNumber: 300, expectedRepo: 'org/r', deleteBranch: false });
      if (!result.merged) throw new Error(result.reason);
      assert.equal(result.syncErrors.length, 2);
    } else {
      assert.equal(pull.errors.length, 2);
    }

    f.fail.clear();
    f.card(215, '3', 'CLOSED');
    f.card(216, null, 'CLOSED');
    for (const id of ['TASK-215', 'TASK-216']) {
      const pending = f.store.requireActiveTask(id);
      assert.equal(pending.status, 'in_progress');
      assert.equal(pending.githubAutoDone, source);
      f.store.requestTaskReview(id);
      assert.deepEqual(f.store.requireActiveTask(id), pending);
    }
    for (let round = 0; round < 2; round++) {
      assert.deepEqual((await f.sync.syncAllTasks()).errors, []);
      assert.deepEqual(f.edits, []);
      assert.equal(f.store.requireActiveTask('TASK-215').status, 'gh:P:3');
      assert.equal(f.store.requireActiveTask('TASK-216').status, 'gh:P:');
    }
  });
}
