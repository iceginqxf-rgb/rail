import { after, describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GitHubProjectSync } from '../../core/server/github/github-sync.js';
import { adoptIssueIds } from '../../core/server/renumber.js';
import { inferRecordTaskSource, inferStateTaskSource, WorkstreamStore } from '../../core/server/storage.js';
import type { DetectedCliInfo, TaskRecord, WorkerRunMeta, WorkstreamSnapshot } from '../../core/server/types.js';
import { createDefaultMergePipelineDeps, runMergeAndVerifyPipeline } from '../../core/server/workers/merge-pipeline.js';
import { WorkerRunner } from '../../core/server/workers/runner.js';
import { TaskSourceConfirmDialog } from '../../ui/components/TaskSourceConfirmDialog.js';
import { I18nProvider, SUPPORTED_LOCALES, translate, type MessageKey, type SupportedLocale } from '../../ui/i18n/index.js';
import type { WorkstreamSnapshot as UiSnapshot } from '../../ui/types.js';

// SettingsTab imports icon files, which only Vite can load.
registerHooks({
  load: (url, context, next) =>
    url.endsWith('.svg') ? { format: 'module', source: 'export default ""', shortCircuit: true } : next(url, context),
});
const { countActiveAgents, getWaveState } = await import('../../ui/utils/agent-groups.js');
const { SettingsTab } = await import('../../ui/components/SettingsTab.js');

const repoRoot = path.resolve(import.meta.dirname, '..');
const tmpDirs: string[] = [];
after(() => {
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ws-source-')));
  tmpDirs.push(dir);
  return dir;
}

function newStore(root = tmpDir()): WorkstreamStore {
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(tmpDir(), 'data') });
  store.ensureLayout();
  return store;
}

/** A GitHub engine whose only way out (`gh`) is recorded and answered in memory. */
function fakeGitHub(store: WorkstreamStore, projectId = () => 'PVT_1') {
  const sync = new GitHubProjectSync(store);
  const calls: string[][] = [];
  let issues = 100;
  sync.detectRepo = async () => ({ owner: 'acme', repo: 'widgets' });
  (sync as unknown as { runGh: (args: string[]) => Promise<string> }).runGh = async (args) => {
    calls.push(args);
    const command = `${args[0]} ${args[1]}`;
    if (args.some((a) => a.includes('projectV2(number'))) {
      const status = { id: 'F_status', name: 'Status', options: [{ id: 'o_todo', name: 'Todo' }] };
      const itemId = args.find(a => a.startsWith('itemId='))?.slice('itemId='.length);
      return JSON.stringify({
        data: { item: itemId && { id: itemId, project: { id: projectId() }, statusValue: null }, user: { projectV2: {
          id: projectId(), title: 'Board', statusField: status,
          items: args.some(a => a.includes('items(first:')) ? { nodes: [], pageInfo: { hasNextPage: false } } : undefined,
        } } },
      });
    }
    if (command === 'api graphql') {
      return JSON.stringify({ data: { user: { projectV2: { items: { nodes: [] } } } } });
    }
    if (command === 'issue create') return `https://github.com/acme/widgets/issues/${++issues}`;
    if (command === 'project item-add') return JSON.stringify({ id: `PVTI_${projectId()}_${args.at(-3)?.split('/').pop()}` });
    if (command === 'pr view') return JSON.stringify({ url: 'https://github.com/acme/widgets/pull/7', state: 'MERGED' });
    return '';
  };
  return { sync, calls };
}

function meta(task: TaskRecord, patch: Partial<WorkerRunMeta> = {}): WorkerRunMeta {
  return {
    workerId: `wrk_${task.id}`,
    taskId: task.id,
    taskSource: task.taskSource,
    title: task.title,
    role: 'implementation',
    provider: 'codex',
    model: 'm',
    reasoningEffort: 'low',
    status: 'completed',
    orchestratorNotified: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...patch,
  };
}

const readJson = <T = Record<string, unknown>>(file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as T;
const writeJson = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const metaFile = (store: WorkstreamStore, id: string) => path.join(store.workerRunDir(id), 'meta.json');
const ids = (items: Array<{ id?: string; workerId?: string }>) => items.map((i) => i.workerId ?? i.id).sort();

/** One native task and one GitHub Project task, each with a finished worker; native is active. */
async function bothSources() {
  const store = newStore();
  const { sync, calls } = fakeGitHub(store);
  const native = store.createTask({ title: 'native one' });
  store.saveWorkerMeta(meta(native));
  await sync.bindProject({ projectNumber: 1 });
  const created = store.createTask({ title: 'board one' });
  const board = await sync.syncTask(created);
  store.saveWorkerMeta(meta(board));
  await sync.unbindProject();
  calls.length = 0;
  return { store, sync, calls, native, board };
}

describe('task source inference', () => {
  it('prefers the explicit value, then the binding', () => {
    assert.equal(inferStateTaskSource({}), 'native');
    assert.equal(inferStateTaskSource({ githubProject: { enabled: false } }), 'native');
    assert.equal(inferStateTaskSource({ githubProject: { enabled: true } }), 'github_project');
    assert.equal(inferStateTaskSource({ taskSource: 'native', githubProject: { enabled: true } }), 'native');
    assert.equal(inferRecordTaskSource({}, 'github_project'), 'github_project');
    assert.equal(inferRecordTaskSource({ taskSource: 'native' }, 'github_project'), 'native');
  });

  it('makes new projects and their records native', () => {
    const store = newStore();
    assert.equal(store.getState().taskSource, 'native');
    assert.equal(store.createTask({ title: 'a' }).taskSource, 'native');
  });

  it('keeps a pre-existing GitHub Project workspace, its tasks and worker ownership', async () => {
    const store = newStore();
    store.saveState({});
    const task = store.createTask({ title: 'legacy' });
    store.saveWorkerMeta(meta(task, { status: 'running' }));
    const state = readJson(path.join(store.workstreamDir, 'state.json'));
    delete state.taskSource;
    state.githubProject = { enabled: true, owner: 'acme', repo: 'widgets', projectNumber: 1, projectId: 'PVT_1' };
    writeJson(path.join(store.workstreamDir, 'state.json'), state);
    for (const file of [store.taskJsonPath(task.id), metaFile(store, `wrk_${task.id}`)]) {
      const record = readJson(file);
      delete record.taskSource;
      writeJson(file, record);
    }
    const onDisk = fs.readFileSync(store.taskJsonPath(task.id), 'utf8');

    assert.equal(store.getState().taskSource, 'github_project');
    assert.deepEqual(store.listTasks().tasks.map((t) => [t.id, t.taskSource]), [[task.id, 'github_project']]);
    assert.deepEqual(
      store.listWorkers().map((w) => [w.workerId, w.taskId, w.taskSource]),
      [[`wrk_${task.id}`, task.id, 'github_project']]
    );
    assert.equal(fs.readFileSync(store.taskJsonPath(task.id), 'utf8'), onDisk, 'reading rewrites nothing');

    // Once the running worker ends, unbinding pins the old source onto the old records.
    store.saveWorkerMeta({ ...store.readWorkerMeta(`wrk_${task.id}`)!, status: 'completed' });
    await fakeGitHub(store).sync.unbindProject();
    assert.equal(readJson(store.taskJsonPath(task.id)).taskSource, 'github_project');
    assert.equal(readJson(metaFile(store, `wrk_${task.id}`)).taskSource, 'github_project');
    assert.deepEqual(store.listTasks().tasks, []);
    assert.deepEqual(store.listWorkers(), []);
  });
});

describe('task source isolation', () => {
  it('lists, snapshots and counts only the active source', async () => {
    const { store, sync, native, board } = await bothSources();
    for (const task of [native, board]) {
      store.postThreadUpdate({ text: `about \`${task.id}\`` });
      store.queueQuestions({
        questions: [{ header: 'h', question: task.title, context: 'c', options: [] }],
        taskId: task.id,
      });
      store.addAttentionItem({ note: task.title, target: 'user', taskId: task.id });
      store.saveHandoff({
        workerId: `wrk_${task.id}`,
        taskId: task.id,
        successState: 'success',
        returnToOrchestrator: true,
        handoff: {
          salientSummary: 'x',
          whatWasImplemented: 'x',
          whatWasLeftUndone: '',
          verification: { commandsRun: [] },
          discoveredIssues: [],
        },
        timestamp: '2026-01-01T00:00:00Z',
      });
    }
    const check = (task: TaskRecord) => {
      const view = store.readActiveSourceView();
      assert.deepEqual(ids(view.tasks), [task.id]);
      assert.deepEqual(ids(view.workers), [`wrk_${task.id}`]);
      assert.deepEqual(Object.keys(view.handoffs), [`wrk_${task.id}`]);
      assert.deepEqual(view.pendingQuestions.map((q) => q.taskId), [task.id]);
      assert.deepEqual(view.attentionItems.map((a) => a.taskId), [task.id]);
      assert.deepEqual(view.threads.flatMap((p) => p.taskIds), [task.id]);
      assert.deepEqual(ids(store.listTasks().tasks), [task.id]);
      assert.deepEqual(ids(store.listWorkers()), [`wrk_${task.id}`]);
    };
    check(native);
    await sync.bindProject({ projectNumber: 1 });
    check(board);
  });

  it('refuses to dispatch, resume or deliver across sources', async () => {
    const { store, sync, native, board } = await bothSources();
    const runner = new WorkerRunner(store);
    const rejected = async (task: TaskRecord) => {
      assert.throws(() => store.requireActiveTask(task.id), /active task source/);
      assert.throws(() => store.requireActiveWorker(`wrk_${task.id}`), /active task source/);
      await assert.rejects(
        runner.spawnWorker({ taskId: task.id, title: 't', prompt: 'p' }),
        /active task source/
      );
      await assert.rejects(runner.resumeWorker(`wrk_${task.id}`, 'go'), /active task source/);
      const merged = await runMergeAndVerifyPipeline(
        createDefaultMergePipelineDeps({ store, runner, github: sync }),
        { taskId: task.id, action: 'accept' }
      );
      assert.equal(merged.ok, false);
      assert.match(JSON.stringify(merged), /active task source/);
      assert.equal(store.readTask(task.id)!.status, 'todo');
    };
    await rejected(board);
    await sync.bindProject({ projectNumber: 1 });
    await rejected(native);
  });

  it('rejects a worker whose source differs from its task, and a cross-source parent', async () => {
    const { store, native, board } = await bothSources();
    store.saveWorkerMeta(meta(board, { workerId: 'wrk_mixed', taskSource: 'native' }));
    await assert.rejects(new WorkerRunner(store).resumeWorker('wrk_mixed', 'go'), /different task sources/);
    assert.throws(() => store.createTask({ title: 'child', parentTaskId: board.id }), /share one task source/);
    assert.throws(() => store.updateTask(native.id, { parentTaskId: board.id }), /share one task source/);
  });

  it('forbids switching while any worker is running or pending', async () => {
    const { store, sync, calls, native, board } = await bothSources();
    const state = () => fs.readFileSync(path.join(store.workstreamDir, 'state.json'), 'utf8');
    for (const [task, status] of [
      [native, 'running'],
      [native, 'pending'],
      // A hidden worker blocks too, e.g. one left over from an interrupted switch.
      [board, 'running'],
    ] as const) {
      store.saveWorkerMeta(meta(task, { status }));
      const before = state();
      await assert.rejects(sync.bindProject({ projectNumber: 1 }), /running or pending/);
      await assert.rejects(sync.unbindProject(), /running or pending/);
      assert.throws(() => store.saveState({ taskSource: 'github_project' }), /running or pending/);
      assert.equal(state(), before);
      store.saveWorkerMeta(meta(task));
    }
    assert.deepEqual(calls, []);
  });

  it('refuses a bind when a worker starts while the board is being looked up', async () => {
    const { store, native } = await bothSources();
    // Rebinding uses previousRepo, so start the worker during the metadata request itself.
    const { sync } = fakeGitHub(store, () => {
      store.saveWorkerMeta(meta(native, { status: 'running' }));
      return 'PVT_1';
    });
    await assert.rejects(sync.bindProject({ projectNumber: 1 }), /running or pending/);
    assert.equal(store.getState().taskSource, 'native');
    assert.equal(store.getState().githubProject.enabled, false);
  });
});

describe('GitHub sync and task source', () => {
  it('makes zero Issue or Project calls in native mode, even for board tasks left on disk', async () => {
    const { store, sync, calls, native, board } = await bothSources();
    await sync.syncTask(native);
    await sync.syncTask(store.readTask(board.id)!);
    await sync.pullFromProject();
    await sync.syncAllTasks();
    assert.equal(sync.maybeAutoSync(0), false);
    assert.deepEqual(calls, []);
  });

  it('never turns a native task into an Issue after binding', async () => {
    const { store, sync, calls, native } = await bothSources();
    await sync.bindProject({ projectNumber: 1 });
    await sync.syncTask(store.readTask(native.id)!);
    await sync.syncAllTasks();
    assert.deepEqual(calls.filter((c) => c[0] === 'issue' && c[1] === 'create'), []);
    assert.equal(store.readTask(native.id)!.githubIssue ?? null, null);
  });

  it('keeps both sides intact across unbind and rebind of the same board', async () => {
    const { store, sync, calls, native, board } = await bothSources();
    const files = [native, board].flatMap((t) => [
      store.taskJsonPath(t.id),
      store.taskPlanPath(t.id),
      metaFile(store, `wrk_${t.id}`),
    ]);
    const snapshot = () => files.map((f) => fs.readFileSync(f, 'utf8'));
    const before = snapshot();

    await sync.bindProject({ projectNumber: 1 });
    assert.equal(store.getState().taskSource, 'github_project');
    await sync.unbindProject();
    const config = store.getState().githubProject;
    assert.equal(store.getState().taskSource, 'native');
    assert.deepEqual([config.enabled, config.owner, config.repo], [false, undefined, undefined]);
    await sync.bindProject({ projectNumber: 1 });

    assert.deepEqual(snapshot(), before);
    assert.deepEqual(calls.filter((c) => c.includes('item-add') || c.includes('create')), []);
  });

  it('preserves disabled auto-sync on reconnect unless explicitly overridden or switching boards', async () => {
    const store = newStore();
    let id = 'P1';
    const { sync } = fakeGitHub(store, () => id);
    await sync.bindProject({ projectNumber: 1, autoSyncOnTaskUpdate: false });
    await sync.unbindProject();
    assert.equal((await sync.bindProject({ projectNumber: 1 })).autoSyncOnTaskUpdate, false);
    assert.equal(store.getState().githubProject.autoSyncOnTaskUpdate, false);
    assert.equal((await sync.bindProject({ projectNumber: 1, autoSyncOnTaskUpdate: true })).autoSyncOnTaskUpdate, true);
    await sync.bindProject({ projectNumber: 1, autoSyncOnTaskUpdate: false });
    id = 'P2';
    assert.equal((await sync.bindProject({ projectNumber: 2 })).autoSyncOnTaskUpdate, true);
  });

  it('adds existing issues to a different board on rebind', async () => {
    let projectId = 'PVT_1';
    const store = newStore();
    const { sync, calls } = fakeGitHub(store, () => projectId);
    await sync.bindProject({ projectNumber: 1 });
    const task = await sync.syncTask(store.createTask({ title: 'board one' }));
    await sync.unbindProject();
    projectId = 'PVT_2';
    await sync.bindProject({ projectNumber: 2 });
    assert.equal(store.readTask(task.id)!.githubIssue!.projectItemId, undefined);
    calls.length = 0;
    await sync.syncTask(store.readTask(task.id)!);
    assert.equal(calls.some((c) => c[1] === 'create'), false);
    assert.equal(store.readTask(task.id)!.githubIssue!.projectItemId, 'PVTI_PVT_2_101');
  });

  it('still merges and links pull requests in native mode without touching Issues', async () => {
    const { store, sync, calls, native } = await bothSources();
    store.updateTask(native.id, { addLinks: [{ pr_url: 'https://github.com/acme/widgets/pull/7' }] });
    const res = await sync.mergePullRequest({ prNumber: 7, expectedRepo: 'acme/widgets' });
    assert.equal(res.taskId, native.id);
    assert.equal(store.readTask(native.id)!.status, 'done');
    assert.deepEqual([...new Set(calls.map((c) => c[0]))], ['pr']);
  });

  it('does not move a hidden task when its pull request is merged', async () => {
    const { store, sync, calls, board } = await bothSources();
    store.updateTask(board.id, { addLinks: [{ pr_url: 'https://github.com/acme/widgets/pull/7' }] });
    const res = await sync.mergePullRequest({ prNumber: 7, expectedRepo: 'acme/widgets' });
    assert.equal(res.taskId, null);
    assert.equal(store.readTask(board.id)!.status, 'todo');
    assert.deepEqual([...new Set(calls.map((c) => c[0]))], ['pr']);
  });
});

describe('task source over MCP', () => {
  async function withServer<T>(run: (call: Client['callTool']) => Promise<T>, home = tmpDir(), setup?: string) {
    const client = new Client({ name: 'task-source-test', version: '0.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', import.meta.resolve('tsx'), ...(setup ? ['--import', setup] : []), path.join(repoRoot, '../core/server', 'index.ts')],
        cwd: home,
        env: { ...(process.env as Record<string, string>), HOME: home, PATH: home + path.delimiter + process.env.PATH, PLUGIN_DATA: tmpDir(), WORKSTREAM_DATA_DIR: tmpDir() },
      })
    );
    try {
      return await run(client.callTool.bind(client));
    } finally {
      await client.close();
    }
  }

  async function callAtInboxLock(
    store: WorkstreamStore, request: Parameters<Client['callTool']>[0],
    interleave: (resume: () => void) => void, phase: 'before' | 'release' | 'publish' = 'before'
  ) {
    const home = tmpDir();
    const setup = path.join(home, 'pause.mjs');
    // Pause at a specific filesystem boundary in the MCP process, without timing assumptions.
    fs.writeFileSync(setup, `
      import fs from 'node:fs';
      const phase = ${JSON.stringify(phase)};
      const inbox = ${JSON.stringify(path.join(store.workstreamDir, 'locks', 'pending-questions.lock'))};
      function wait(file) {
        const deadline = Date.now() + 5000;
        while (!fs.existsSync(file)) {
          if (Date.now() > deadline) throw Error('Competing writer timed out');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
        }
      }
      function pause() {
        fs.writeFileSync('ready', '');
        wait('resume');
      }
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        if ((phase === 'before' && to === inbox) ||
            (phase === 'publish' && to === ${JSON.stringify(store.questionsPath)})) {
          fs.renameSync = rename;
          pause();
        }
        return rename(from, to);
      };
      const remove = fs.rmdirSync;
      fs.rmdirSync = dir => {
        remove(dir);
        if (dir === inbox) {
          fs.rmdirSync = remove;
          if (phase === 'release') pause();
          if (phase === 'publish') wait('updated');
        }
      };
    `);
    return withServer(async call => {
      const pending = call(request);
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(path.join(home, 'ready')) && Date.now() < deadline) await delay(5);
      const resume = () => fs.writeFileSync(path.join(home, 'resume'), '');
      try {
        assert.ok(fs.existsSync(path.join(home, 'ready')), 'MCP writer reached the lock');
        interleave(resume);
      } finally {
        resume();
        fs.writeFileSync(path.join(home, 'updated'), '');
      }
      return pending;
    }, home, setup);
  }

  for (const name of ['queue_ask_user', 'finalize_task_review']) {
    it(name + ' queues against the original Issue when another process swaps task IDs', async () => {
      const store = newStore();
      const repo = { owner: 'org', repo: 'r' };
      store.saveState({ githubProject: { ...store.getState().githubProject, ...repo, enabled: true } });
      const pr = (number: number) => 'https://github.com/org/r/pull/' + number;
      for (const [id, number] of [['TASK-1', 2], ['TASK-2', 1]] as const) {
        store.createTask({ id, title: 'Issue ' + number, links: [{ pr_url: pr(number) }],
          importedIssue: { ...repo, number, url: 'https://github.com/org/r/issues/' + number } });
      }
      const question = { header: 'Review', question: 'Ready?', context: 'Issue 2', options: ['Yes', 'No'] };
      const finalize = name === 'finalize_task_review';
      const result = await callAtInboxLock(store, { name, arguments: {
        workspaceRoot: store.workspaceRoot, taskId: 'TASK-2',
        ...(finalize ? { summary: 'Reviewed', prUrl: pr(20), question } : { questions: [question] }),
      } }, () => assert.equal(adoptIssueIds(store), 2));
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      const [card] = store.listQuestionSets();
      assert.equal(card.taskId, 'TASK-2');
      assert.equal(store.requireActiveTask(card.taskId).githubIssue?.number, 2);
      assert.deepEqual(card.prUrls, finalize ? [pr(2), pr(20)] : [pr(2)]);
      assert.deepEqual(store.computeWaitingTaskIds([], [card]), ['TASK-2']);
      assert.equal(store.requireActiveTask('TASK-2').status, 'in_review');
      assert.equal(store.requireActiveTask('TASK-1').status, 'todo');
    });
  }

  function deliveryFixture() {
    const store = newStore();
    const repo = { owner: 'org', repo: 'r' };
    store.saveState({ githubProject: { ...store.getState().githubProject, ...repo, enabled: true, autoSyncOnTaskUpdate: false } });
    for (const [id, number] of [['TASK-1', 2], ['TASK-2', 1]] as const) {
      store.createTask({ id, title: 'Issue ' + number, status: 'in_review',
        importedIssue: { ...repo, number, url: 'https://github.com/org/r/issues/' + number } });
    }
    const question = { header: 'Review', question: 'Ready?', context: 'Issue 2', options: ['Yes', 'No'] };
    const card = store.queueQuestions({ taskId: 'TASK-1', questions: [question] });
    const request = { name: 'app_merge_and_verify', arguments: {
      workspaceRoot: store.workspaceRoot, taskId: card.taskId, action: 'accept', questionSetId: card.id,
      answers: [{ header: question.header, question: question.question, answer: 'Yes' }],
    } };
    return { store, card, request };
  }

  it('app_merge_and_verify follows Issue #2 when IDs swap immediately after claim', async () => {
    const { store, request } = deliveryFixture();
    const result = await callAtInboxLock(store, request, () => {
      assert.equal(store.listQuestionSets()[0].status, 'answered');
      assert.equal(adoptIssueIds(store), 2);
    }, 'release');
    assert.equal(store.requireActiveTask('TASK-1').githubIssue?.number, 1);
    assert.equal(store.requireActiveTask('TASK-1').status, 'in_review', 'Issue #1 must not be delivered');
    assert.equal(store.requireActiveTask('TASK-2').githubIssue?.number, 2);
    assert.equal(store.requireActiveTask('TASK-2').status, 'done');
    assert.equal((result.structuredContent as { ok: boolean }).ok, true);
  });

  it('app_merge_and_verify reports stale approval when the old ID disappears before claim', async () => {
    const { store, request, card } = deliveryFixture();
    store.deleteTask('TASK-2');
    const result = await callAtInboxLock(store, request, () => assert.equal(adoptIssueIds(store), 1));
    assert.deepEqual(store.listQuestionSets(), [{ ...card, taskId: 'TASK-2' }]);
    assert.equal(store.requireActiveTask('TASK-2').status, 'in_review');
    assert.equal((result.structuredContent as { staleApproval: boolean }).staleApproval, true);
  });

  it('app_merge_and_verify blocks a PR writer during answer publication and rejects delivery', async t => {
    const { store, request } = deliveryFixture();
    let blocked = false;
    const result = await callAtInboxLock(store, request, resume => {
      assert.equal(store.listQuestionSets()[0].status, 'pending');
      // Let the claim commit when updateTask first contends for its task lock.
      t.mock.method(Atomics, 'wait', () => { blocked = true; resume(); return 'timed-out'; }, { times: 1 });
      store.updateTask('TASK-1', { addLinks: [{ pr_url: 'https://github.com/org/r/pull/2' }] });
    }, 'publish');
    const task = store.requireActiveTask('TASK-1');
    assert.equal(task.githubIssue?.number, 2);
    assert.equal(task.status, 'in_review', 'Issue #2 now requires PR review');
    assert.equal(blocked, true);
    assert.equal(store.listQuestionSets()[0].status, 'answered');
    assert.equal((result.structuredContent as { ok: boolean }).ok, false);
    assert.match(JSON.stringify(result.content), /pull request/i);
  });

  for (const change of ['renumber', 'new PR', 'replacement', 'missing Issue']) {
    it('rechecks delivery at the done write after ' + change, async () => {
      const { store, request } = deliveryFixture();
      const deps = createDefaultMergePipelineDeps({ store, runner: new WorkerRunner(store), github: fakeGitHub(store).sync });
      const complete = deps.completeTask;
      deps.completeTask = identity => {
        const task = store.requireActiveTask('TASK-1');
        if (change === 'renumber') assert.equal(adoptIssueIds(store), 2);
        if (change === 'new PR') store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/org/r/pull/2' }] });
        if (change === 'missing Issue') store.updateTask(task.id, { githubIssue: null });
        if (change === 'replacement') {
          fs.writeFileSync(store.taskJsonPath(task.id), JSON.stringify({ ...task, createdAt: '2000-01-01T00:00:00Z' }));
        }
        return complete(identity);
      };
      const result = await runMergeAndVerifyPipeline(deps, { ...request.arguments, taskId: '#2', action: 'accept' });
      assert.equal(store.listQuestionSets()[0].status, 'answered');
      assert.equal(store.requireActiveTask('TASK-1').status, 'in_review');
      assert.equal(store.requireActiveTask('TASK-2').status, change === 'renumber' ? 'done' : 'in_review');
      assert.equal(result.ok, change === 'renumber', result.error ?? '');
      if (result.ok) assert.equal(result.deliveredTaskId, 'TASK-2');
      else assert.match(result.error!, /Could not mark .* done/);
    });
  }

  for (const change of ['swaps task IDs', 'links a PR']) {
    it('app_merge_and_verify keeps approval pending when another process ' + change + ' before claim', async () => {
      const { store, card, request } = deliveryFixture();
      const swap = change === 'swaps task IDs';
      const result = await callAtInboxLock(store, request, () => {
        if (swap) assert.equal(adoptIssueIds(store), 2);
        else store.updateTask('TASK-1', { addLinks: [{ pr_url: 'https://github.com/org/r/pull/2' }] });
      });
      for (const id of ['TASK-1', 'TASK-2']) {
        const task = store.requireActiveTask(id);
        assert.equal(task.status, 'in_review', 'Issue #' + task.githubIssue?.number + ' must remain in review');
      }
      const taskId = swap ? 'TASK-2' : 'TASK-1';
      assert.equal(store.requireActiveTask(taskId).githubIssue?.number, 2);
      assert.deepEqual(store.listQuestionSets(), [{ ...card, taskId }]);
      assert.equal(result.isError, true);
      assert.equal((result.structuredContent as { staleApproval: boolean }).staleApproval, true);
    });
  }

  const success = {
    successState: 'success' as const, returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Completed the predecessor research and verified the implementation plan.',
      whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [],
      salientSummary: 'Prepared research report.',
    },
  };
  const dispatch = { title: 'follow-up', prompt: 'Prepare the next worker.', provider: 'antigravity' };
  function seed(store: WorkstreamStore, task: TaskRecord, patch: Partial<WorkerRunMeta> = {}) {
    const worker = meta(task, {
      role: 'research', orchestratorNotified: false, finishedAt: task.createdAt, ...patch,
    });
    worker.handoffPath = store.saveHandoff({
      ...success, workerId: worker.workerId, taskId: task.id, timestamp: task.createdAt,
    });
    store.saveWorkerMeta(worker);
    return store.readWorkerMeta(worker.workerId)!;
  }

  it('adopts sole research after dispatch, preserves Wave and ignores late acknowledgements', async () => {
    const store = newStore();
    const taskId = store.createTask({ title: 'research to implementation' }).id;
    await withServer(async call => {
      const invoke = async (name: string, args: Record<string, unknown> = {}) => {
        const res = await call({ name, arguments: { workspaceRoot: store.workspaceRoot, ...args } });
        assert.notEqual(res.isError, true, name + JSON.stringify(res.content));
        return res.structuredContent as Record<string, unknown>;
      };
      const spawn = async (role: string) => (await invoke('spawn_worker', { ...dispatch, taskId, role })).worker as WorkerRunMeta;
      const { workerId } = await spawn('research');
      const read = () => store.requireActiveWorker(workerId);
      // The client can read the frame before the server's successful write callback runs.
      const afterDelivery = async () => {
        const deadline = Date.now() + 2000;
        while (!read().orchestratorNotified && Date.now() < deadline) await delay(10);
        return read();
      };
      const submit = () => invoke('submit_handoff', { workerId, taskId, ...success });
      await submit();
      assert.equal(store.readTask(taskId)?.status, 'in_review');
      await invoke('app_get_worker_transcript', { workerId });
      await invoke('update_task', { taskId, status: 'in_progress', addLinks: [{ document: { path: 'research.md' } }] });
      await invoke('update_ledger', { current: 'reviewed' });
      const before = read();
      assert.equal(before.orchestratorNotified, false);
      const next = await spawn('implementation');
      assert.equal(next.status, 'running');
      assert.equal(next.orchestratorNotified, false);
      assert.deepEqual(read(), { ...before, orchestratorNotified: true });
      const snap = await invoke('app_get_snapshot') as unknown as UiSnapshot;
      const wave = getWaveState(snap);
      assert.equal(wave.visible, true);
      assert.deepEqual(ids(wave.activeWorkers), [next.workerId]);
      assert.deepEqual(countActiveAgents(snap), { waitingCount: 0, runningCount: 1 });

      for (const name of ['app_ack_worker_event', 'list_workers', 'get_worker_logs', 'update_task', 'finalize_task_review']) {
        const finishedAt = read().finishedAt;
        await invoke('send_worker_message', { workerId, message: 'Check another case.' });
        await invoke('app_ack_worker_event', { workerId });
        assert.equal(read().orchestratorNotified, false);
        await submit();
        await invoke('list_workers', { workerId: next.workerId });
        await invoke('app_ack_worker_event', { workerId, finishedAt });
        const current = read();
        assert.equal(current.orchestratorNotified, false);
        const args = name === 'update_task' ? { taskId, status: 'in_review' }
          : name === 'finalize_task_review' ? { taskId, summary: 'done', question: {
            header: 'Review', context: 'Result ready', question: 'Accept?', options: ['Yes', 'No'],
          } } : { workerId };
        await invoke(name, args);
        const delivered = name === 'list_workers' || name === 'get_worker_logs' ? await afterDelivery() : read();
        assert.deepEqual(delivered, { ...current, orchestratorNotified: true });
        assert.equal(store.requireActiveWorker(next.workerId).orchestratorNotified, false);
      }
      assert.deepEqual(countActiveAgents(await invoke('app_get_snapshot') as unknown as UiSnapshot),
        { waitingCount: 2, runningCount: 0 });
      await invoke('send_worker_message', { workerId, message: 'One more question.' });
      await submit();
      await invoke('app_archive_worker', { workerId, archived: true });
      const archived = read();
      assert.equal(archived.orchestratorNotified, false);
      await invoke('list_workers');
      assert.deepEqual(await afterDelivery(), { ...archived, orchestratorNotified: true });
    });
  });

  it('validates an explicit predecessor before dispatch and acknowledges only that review', async () => {
    const store = newStore();
    const task = store.createTask({ title: 'review to rework' });
    const other = store.createTask({ title: 'other' });
    const review = seed(store, task, { role: 'review', archived: false });
    const siblings = [
      seed(store, other),
      seed(store, task, { workerId: 'hidden', taskSource: 'github_project' }),
      seed(store, task, { workerId: 'failed', status: 'failed' }),
      seed(store, task, { workerId: 'live', status: 'running', finishedAt: null }),
      seed(store, task, { workerId: 'writer', role: 'implementation' }),
      seed(store, task, { workerId: 'partial' }),
      seed(store, task, { workerId: 'mismatch' }),
    ];
    store.saveHandoff({ ...store.readHandoff('partial')!, successState: 'partial' });
    store.saveHandoff({ ...store.readHandoff('mismatch')!, taskId: other.id });
    await withServer(async call => {
      const spawn = (reviewedWorkerId: string) => call({
        name: 'spawn_worker', arguments: { ...dispatch, workspaceRoot: store.workspaceRoot, taskId: task.id, reviewedWorkerId },
      });
      for (const w of siblings) assert.equal((await spawn(w.workerId)).isError, true, w.workerId);
      assert.equal(store.listAllWorkers().length, siblings.length + 1);
      const result = await spawn(review.workerId);
      assert.notEqual(result.isError, true, JSON.stringify(result.content));
      assert.deepEqual(store.requireActiveWorker(review.workerId), { ...review, orchestratorNotified: true });
      for (const w of siblings) assert.deepEqual(store.readWorkerMeta(w.workerId), w);
      const fresh = seed(store, task, { workerId: 'another' });
      assert.equal((await spawn(fresh.workerId)).isError, true); // occupied write slot
      assert.deepEqual(store.requireActiveWorker(fresh.workerId), fresh);
    });
  });

  it('never infers adoption for parallel, failed, partial, waiting or ambiguous handoffs', async () => {
    await withServer(async call => {
      for (const scenario of ['running', 'pending', 'failed', 'waiting', 'completed', 'partial', 'review', 'readOnly', 'default'] as const) {
        const store = newStore();
        const task = store.createTask({ title: scenario });
        const old = seed(store, task, { role: scenario === 'review' ? 'review' : 'research' });
        if (scenario === 'partial') store.saveHandoff({ ...store.readHandoff(old.workerId)!, successState: 'partial' });
        if (scenario === 'running' || scenario === 'pending' || scenario === 'failed' || scenario === 'waiting' || scenario === 'completed') {
          seed(store, task, { workerId: 'sibling', status: scenario });
        }
        const result = await call({ name: 'spawn_worker', arguments: {
          ...dispatch, workspaceRoot: store.workspaceRoot, taskId: task.id, role: scenario === 'readOnly' ? 'review' : 'default',
        } });
        assert.notEqual(result.isError, true, scenario + JSON.stringify(result.content));
        assert.deepEqual(ids(store.listWorkers().filter(w => w.orchestratorNotified)),
          scenario === 'default' ? [old.workerId] : [], scenario);
      }
    });
  });

  it('leaves reviewed results pending on missing CLI and process launch errors', async () => {
    const store = newStore();
    const task = store.createTask({ title: 'launch errors' });
    const old = seed(store, task);
    const home = tmpDir();
    // Override detection in the child so no installed CLI is ever invoked.
    const setup = path.join(home, 'stub.mjs');
    fs.writeFileSync(setup, `
      import { WORKER_ADAPTERS } from '${import.meta.resolve('../../core/server/workers/adapters.ts')}';
      for (const provider of ['pi', 'droid']) {
        const adapter = WORKER_ADAPTERS[provider];
        adapter.detect = () => ({ provider, available: provider === 'pi', suggestedModels: [] });
        adapter.buildStartCommand = () => ({ command: './missing-cli', cwd: process.cwd(), args: [] });
      }
    `);
    await withServer(async call => {
      for (const provider of ['droid', 'pi']) {
        const result = await call({ name: 'spawn_worker', arguments: {
          ...dispatch, provider, workspaceRoot: store.workspaceRoot, taskId: task.id, reviewedWorkerId: old.workerId,
        } });
        assert.notEqual(result.isError, true, JSON.stringify(result.content));
        const started = (result.structuredContent as { worker: WorkerRunMeta }).worker;
        assert.equal(started.pid, null);
        if (provider === 'droid') assert.equal(started.failureReason, 'cli_not_found');
        assert.deepEqual(store.requireActiveWorker(old.workerId), old);
      }
    }, home, setup);
  });

  it('checks source, membership and read-only status keys at the task endpoints', async () => {
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    const native = store.createTask({ title: 'native' });
    await withServer(async call => {
      const invoke = (name: string, args: Record<string, unknown>) =>
        call({ name, arguments: { workspaceRoot, ...args } });
      const reject = async (taskId: string, status: string, visible = false) => {
        for (const name of ['create_task', 'update_task', 'list_tasks']) {
          const res = await invoke(name, name === 'create_task' ? { title: 'invalid', status }
            : name === 'list_tasks' ? { statuses: [status] } : { taskId, status });
          assert.equal(Boolean(res.isError), !(visible && name === 'list_tasks'), name + ' ' + status);
        }
      };
      await reject(native.id, 'gh:P:Q');
      store.saveState({ githubProject: {
        enabled: true, autoSyncOnTaskUpdate: false, projectId: 'P', statusFieldId: 'F',
        statusColumns: [{ name: 'QA', id: 'Q' }, { name: 'Staging', id: 'S' }],
      } });
      const unset = store.createTask({ title: 'unset', status: 'gh:P:',
        importedIssue: { owner: 'org', repo: 'r', number: 1, url: 'https://github.com/org/r/issues/1' } });
      await reject(unset.id, 'gh:P:', true);
      for (const status of ['QA', 'gh:other:Q', 'gh:P:unknown', 'done']) await reject(unset.id, status);
      const created = await invoke('create_task', { title: 'QA task', status: 'gh:P:Q', stage: 'test' });
      assert.notEqual(created.isError, true);
      const taskId = (created.structuredContent as { task: TaskRecord }).task.id;
      const update = await invoke('update_task', { taskId, status: 'staging' });
      assert.notEqual(update.isError, true);
      assert.equal(store.readTask(taskId)?.githubStatusPending, true);
      assert.equal(store.readTask(taskId)?.stage, 'test');
      await invoke('update_task', { taskId, status: 'gh:P:Q' });
      const listed = await invoke('list_tasks', { statuses: ['gh:P:Q'] });
      const { tasks, columns } = listed.structuredContent as { tasks: TaskRecord[]; columns: { key: string }[] };
      assert.deepEqual(ids(tasks), [taskId]);
      assert.deepEqual(columns.map(c => c.key), ['gh:P:Q', 'staging', 'gh:P:']);
    });
  });

  it('update_task links an existing child to its parent without editing the project status', async () => {
    const home = tmpDir();
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
if [ "$1" = auth ]; then echo fake; exit 0; fi
echo "$@" >> "$HOME/calls"
echo '{}'
`, { mode: 0o755 });
    const store = newStore();
    store.saveState({ githubProject: {
      enabled: true, autoSyncOnTaskUpdate: true, projectId: 'P', projectNumber: 1, statusFieldId: 'F',
      owner: 'org', repo: 'r', statusColumns: [{ name: 'QA', id: 'Q' }],
    } });
    const imported = (number: number) => store.createTask({
      title: 'Issue ' + number, status: 'gh:P:Q',
      importedIssue: {
        owner: 'org', repo: 'r', number, url: `https://github.com/org/r/issues/${number}`,
        projectItemId: 'item' + number, nodeId: 'issue' + number,
      },
    });
    const parent = imported(1);
    const child = imported(2);
    await withServer(async call => {
      const res = await call({ name: 'update_task', arguments: {
        workspaceRoot: store.workspaceRoot, taskId: child.id, parentTaskId: parent.id,
      } });
      assert.notEqual(res.isError, true);
    }, home);
    const calls = fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^api graphql .*addSubIssue\(.*parentId=issue1 .*subId=issue2$/);
    const updated = store.requireActiveTask(child.id);
    assert.equal(updated.parentTaskId, parent.id);
    assert.equal(updated.status, 'gh:P:Q');
    assert.equal(updated.githubStatusPending, false);
  });

  it('lists no boards and writes nothing for an uninitialized project', async () => {
    const workspaceRoot = tmpDir();
    await withServer(async (call) => {
      for (const name of ['app_get_snapshot', 'app_list_github_projects']) {
        const res = await call({ name, arguments: { workspaceRoot } });
        assert.notEqual(res.isError, true, name);
      }
    });
    assert.deepEqual(fs.readdirSync(workspaceRoot), []);
  });

  it('requires the displayed repo and returns unconfirmed merges through both MCP entry points', async () => {
    const home = tmpDir();
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'acme', repo: 'widgets' } });
    const task = store.createTask({ title: 'PR', status: 'in_review' });
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/acme/widgets/pull/7' }] });
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '{"state":"OPEN"}'; fi
`, { mode: 0o755 });
    await withServer(async call => {
      const merge = (expectedRepo: string) => call({
        name: 'app_merge_pr', arguments: { workspaceRoot, prNumber: 7, expectedRepo, expectedHeadOid: 'a'.repeat(40) },
      });
      assert.equal((await merge('other/widgets')).isError, true);
      assert.equal(fs.existsSync(path.join(home, 'calls')), false);
      const single = await merge('acme/widgets');
      assert.equal(single.isError, true);
      assert.equal((single.structuredContent as { merged: boolean }).merged, false);
      const q = { header: 'PR', question: 'Merge acme/widgets#7 and acme/widgets#8?', context: '', options: ['Merge'] };
      const set = store.queueQuestions({ taskId: task.id, questions: [q] });
      const batch = await call({ name: 'app_merge_and_verify', arguments: {
        workspaceRoot, expectedRepo: 'acme/widgets', prNumbers: [7, 8],
        questionSetId: set.id, answers: [{ header: q.header, question: q.question, answer: 'Merge' }],
      } });
      assert.deepEqual((batch.structuredContent as { mergedPrs: number[] }).mergedPrs, []);
      assert.equal(store.readTask(task.id)?.status, 'in_review');
      assert.doesNotMatch(fs.readFileSync(path.join(home, 'calls'), 'utf8'), /issue|merge 8|delete-branch|DELETE/);
    }, home);
  });

  it('rejects an inflated approval before recording answers or invoking gh, even for the same repo', async () => {
    const home = tmpDir();
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'org', repo: 'one' } });
    const task = store.createTask({ title: 'review' });
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/org/one/pull/7' }] });
    const question = 'org/one#8 尚未审查，是否合并 PR #7？';
    const card = store.queueQuestions({ taskId: task.id, questions: [
      { header: '审批', question, context: '', options: ['合并', '暂缓'] },
    ] });
    const log = path.join(home, 'calls');
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '{"state":"OPEN"}'; fi
`, { mode: 0o755 });
    await withServer(async call => {
      const submit = (prNumbers: number[], patch: Record<string, unknown> = {}) => call({
        name: 'app_merge_and_verify', arguments: {
          workspaceRoot, prNumbers, expectedRepo: 'org/one', questionSetId: card.id,
          answers: [{ header: '审批', question, answer: '合并' }], ...patch,
        },
      });
      for (const numbers of [[8, 7], [7, 8], [8], [7, 7]]) {
        assert.equal((await submit(numbers)).isError, true);
      }
      assert.equal((await submit([7], { answers: [] })).isError, true);
      assert.equal((await submit([7], { questionSetId: undefined })).isError, true);
      assert.equal((await submit([7], { answers: [{ header: '审批', question, answer: '暂缓' }] })).isError, true);
      assert.equal((await submit([8], { answers: [{ header: '审批', question: '合并 PR #8？', answer: '合并' }] })).isError, true);
      assert.equal(store.listQuestionSets()[0].status, 'pending');
      assert.equal(fs.existsSync(log), false);
      assert.notEqual((await submit([7])).isError, true);
      const calls = fs.readFileSync(log, 'utf8');
      assert.match(calls, /^pr merge 7 -R org\/one/m);
      assert.doesNotMatch(calls, /pr (merge|view) 8|pulls\/8/);
      assert.equal((await submit([7])).isError, true);
    }, home);
  });

  it('checks question wording and persisted selection limits before recording or merging', async () => {
    const home = tmpDir();
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'org', repo: 'one' } });
    const options = ['合并 org/one#7', '合并 org/one#8'];
    const q = { header: '审批', question: '是否合并？', context: '', options };
    const custom = store.queueQuestions({ questions: [{
      ...q, question: 'PR #7 是否合并？', context: 'https://github.com/org/one/pull/7', options: ['合并', '暂缓'],
    }] });
    const single = store.queueQuestions({ questions: [{ ...q, multiSelect: false }] });
    const implicit = store.queueQuestions({ questions: [q] });
    const multi = store.queueQuestions({ questions: [{ ...q, multiSelect: true }] });
    const first = { ...q, question: '合并 org/one#7？', options: ['合并'] };
    const confirm = store.queueQuestions({ questions: [
      first, { ...q, question: '确认现在执行以上操作？', options: ['否 (Recommended)', '是'] },
    ] });
    const both = store.queueQuestions({ questions: [first, { ...q, question: '合并 org/one#8？' }] });
    const recommended = '合并 PR #174 和 PR #175 (Recommended)';
    const batch = store.queueQuestions({ questions: [{
      ...q, question: '是否合并 org/one#174 和 org/one#175？', options: [recommended],
    }] });
    const log = path.join(home, 'calls');
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
case "$1 $2 $3" in
  auth*) echo fake ;;
  "pr view 7"|"pr view 174") echo '{"state":"MERGED"}' ;;
  *) echo '{"state":"OPEN"}' ;;
esac
`, { mode: 0o755 });
    await withServer(async call => {
      const submit = (card: typeof single, prNumbers: number[], ...replies: (string | string[])[]) => {
        return call({ name: 'app_merge_and_verify', arguments: {
          workspaceRoot, expectedRepo: 'org/one', questionSetId: card.id, prNumbers,
          answers: replies.map((answer, i) => {
            const { header, question } = card.questions[i] ?? card.questions[0];
            return { header, question, answer };
          }),
        } });
      };
      for (const reply of ['可以合并吗', 'PR #7 是否合并', 'Can we merge', '合并？']) {
        assert.equal((await submit(custom, [7], reply)).isError, true, reply);
      }
      for (const card of [single, implicit]) {
        assert.equal((await submit(card, [7, 8], options)).isError, true);
        assert.equal((await submit(card, [7], [options[0], options[0]])).isError, true);
        assert.equal((await submit(card, [7], ...options)).isError, true);
        assert.equal((await call({ name: 'app_answer_question', arguments: {
          workspaceRoot, questionSetId: card.id, answers: [{ header: q.header, question: q.question, answer: options }],
        } })).isError, true);
      }
      assert.equal((await submit(multi, [7, 8], [options[0], '合并 PR #8'])).isError, true);
      assert.equal((await submit(multi, [7], options)).isError, true);
      for (const reply of ['否 (Recommended)', '否。', 'No.', '继续', '是']) {
        assert.equal((await submit(confirm, [7], '合并', reply)).isError, true, reply);
      }
      assert.equal((await submit(both, [7, 8], '仅合并 PR #7', '合并 org/one#8')).isError, true);
      assert.equal((await submit(both, [7, 8], 'Merge only PR #7', 'Merge org/one#8')).isError, true);
      assert.ok(store.listQuestionSets().every(card => card.status === 'pending' && !card.answers));
      assert.equal(fs.existsSync(log), false);

      const result = await submit(multi, [7, 8], [...options, options[0]]);
      assert.notEqual(result.isError, true);
      assert.deepEqual(store.listQuestionSets().find(c => c.id === multi.id)?.answers?.[0].answer, options);
      assert.notEqual((await submit(both, [7, 8], '合并', '合并 org/one#8')).isError, true);
      assert.notEqual((await submit(batch, [174, 175], recommended)).isError, true);
      assert.equal(store.listQuestionSets().find(c => c.id === batch.id)?.answers?.[0].answer, recommended);
      const calls = fs.readFileSync(log, 'utf8');
      assert.deepEqual(calls.match(/^pr merge \d+/gm), [
        'pr merge 7', 'pr merge 8', 'pr merge 7', 'pr merge 8', 'pr merge 174', 'pr merge 175',
      ]);
    }, home);
  });

  it('rejects borrowed repository identity and cross-question vetoes before any write or gh call', async () => {
    const home = tmpDir();
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    const bind = (repo: string) => store.saveState({
      githubProject: { ...store.getState().githubProject, owner: 'org', repo },
    });
    bind('two');
    const first = { header: '审批', question: '合并 org/one#7？', context: '', options: ['合并'] };
    const stale = store.queueQuestions({ questions: [
      { ...first, question: '是否合并？', options: ['合并 PR #7', '合并 org/one#7'] },
    ] });
    bind('one');
    const hold = '暂缓合并 org/one#7';
    const pair = (options: string[], context = '') => store.queueQuestions({ questions: [
      first, { header: '补充', question: '还有其他要求？', context, options },
    ] });
    const custom = pair(['继续']);
    const selected = pair([hold, '继续']);
    const other = pair(['暂缓合并 org/one#8']);
    const background = pair(['继续'], '另有 PR #8 待审查');
    const task = store.createTask({ title: 'review' });
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/org/one/pull/7' }] });
    const conflicting = store.queueQuestions({ taskId: task.id, questions: [
      { ...first, question: '是否合并？', context: 'PR 8 已通过评审' },
    ] });
    assert.deepEqual(conflicting.prUrls, ['https://github.com/org/one/pull/7']);
    const log = path.join(home, 'calls');
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '{"state":"OPEN"}'; fi
`, { mode: 0o755 });
    await withServer(async call => {
      const submit = (card: typeof stale, reply?: string) => call({
        name: 'app_merge_and_verify', arguments: {
          workspaceRoot, expectedRepo: 'org/one', prNumbers: [7], questionSetId: card.id,
          answers: card.questions.map(({ header, question, options }, i) => ({
            header, question, answer: i === 1 && reply ? reply : options[0],
          })),
        },
      });
      assert.equal((await submit(stale)).isError, true);
      assert.equal((await submit(custom, hold)).isError, true);
      assert.equal((await submit(selected)).isError, true);
      assert.equal((await submit(custom, '先暂缓合并')).isError, true);
      assert.equal((await submit(background, '暂缓合并所有 PR')).isError, true);
      assert.equal((await submit(custom, '暂缓合并所有 PR，等 PR #8 审完')).isError, true);
      assert.equal((await submit(custom, 'Hold all PR merges until PR #8 is reviewed')).isError, true);
      assert.equal((await submit(other)).isError, true);
      assert.equal((await submit(conflicting)).isError, true);
      assert.equal((await submit(custom)).isError, true);
      assert.ok(store.listQuestionSets().every(c => c.status === 'pending' && !c.answers));
      assert.equal(fs.existsSync(log), false);
    }, home);
  });

  it('queues and verifies a structured PR wave over stdio before recording any answers', async () => {
    const home = tmpDir();
    const origin = tmpDir();
    const workspaceRoot = tmpDir();
    execFileSync('git', ['init', '-q', '-b', 'main', origin]);
    execFileSync('git', ['-C', origin, 'commit', '-qm', 'initial', '--allow-empty']);
    execFileSync('git', ['clone', '-q', origin, workspaceRoot]);
    const store = newStore(workspaceRoot);
    const bind = (repo: string) => store.saveState({
      githubProject: { ...store.getState().githubProject, owner: 'org', repo },
    });
    bind('one');
    const log = path.join(home, 'calls');
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '{"state":"MERGED"}'; fi
`, { mode: 0o755 });
    const mergeAction = { optionIndex: 1, repo: 'Org/ONE', prNumbers: [178, 179] };
    const q = { header: '审批', question: '如何处理本波次？', context: '另有 PR #7 待审', options: ['合并 org/one#7', '执行'], mergeAction };
    await withServer(async call => {
      const queue = (patch = {}) => call({ name: 'queue_ask_user', arguments: {
        workspaceRoot, questions: [{ ...q, ...patch }],
      } });
      for (const patch of [{ multiSelect: true }, { mergeAction: { ...mergeAction, optionIndex: 2 } },
        { mergeAction: { ...mergeAction, prNumbers: [178, 178] } }]) {
        assert.equal((await queue(patch)).isError, true);
      }
      assert.deepEqual(store.listQuestionSets(), []);
      const queued = await queue();
      assert.notEqual(queued.isError, true);
      const [card] = store.listQuestionSets();
      assert.deepEqual(card.questions, [q]);
      assert.equal(card.taskId, null);
      const answer = { header: q.header, question: q.question, answer: '执行' };
      const submit = (patch = {}) => call({ name: 'app_merge_and_verify', arguments: {
        workspaceRoot, expectedRepo: 'ORG/one', questionSetId: card.id, prNumbers: [178, 179],
        answers: [answer], deleteBranch: false, verify: false, ...patch,
      } });
      for (const value of [q.options[0], '执行 ', '合并 org/one#178', ['执行', '执行']]) {
        assert.equal((await submit({ answers: [{ ...answer, answer: value }] })).isError, true);
      }
      assert.equal((await submit({ answers: [{ ...answer, custom: true }] })).isError, true);
      assert.equal((await submit({ prNumbers: [179, 178] })).isError, true);
      assert.equal((await submit({ prNumbers: [], taskId: 'TASK-1', action: 'accept' })).isError, true);
      bind('two');
      assert.equal((await submit()).isError, true);
      assert.equal((await submit({ expectedRepo: 'org/two' })).isError, true);
      assert.deepEqual(store.listQuestionSets(), [card]);
      assert.equal(fs.existsSync(log), false);
      bind('one');
      const result = await submit();
      const wave = result.structuredContent as { ok: boolean; mergedPrs: number[] };
      assert.equal(wave.ok, true, JSON.stringify(result.content));
      assert.deepEqual(wave.mergedPrs, [178, 179]);
      assert.deepEqual(store.listQuestionSets()[0].answers, [answer]);
      assert.deepEqual(fs.readFileSync(log, 'utf8').match(/^pr merge .+$/gm), [
        'pr merge 178 -R org/one --squash', 'pr merge 179 -R org/one --squash',
      ]);
      assert.equal((await submit()).isError, true);
    }, home);
  });

  it('rejects old clients substituting a new binding for a persisted PR approval', async () => {
    const home = tmpDir();
    const store = newStore();
    const workspaceRoot = store.workspaceRoot;
    const bind = (repo: string) => store.saveState({
      githubProject: { ...store.getState().githubProject, owner: 'org', repo },
    });
    bind('one');
    const task = store.createTask({ title: 'review' });
    const url = 'https://github.com/org/one/pull/7';
    store.updateTask(task.id, { addLinks: [{ pr_url: url }] });
    const question = { header: 'PR', question: 'Merge PR #7?', context: '', options: ['Merge'] };
    const linked = store.queueQuestions({ taskId: task.id, questions: [question] });
    const explicit = store.queueQuestions({ questions: [{ ...question, context: url }] });
    const unclear = store.queueQuestions({ questions: [question] });
    bind('two');
    store.updateTask(task.id, { addLinks: [{ pr_url: 'https://github.com/org/two/pull/7' }] });
    assert.deepEqual(store.listQuestionSets()[0].prUrls, [url]);
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '{"state":"OPEN"}'; fi
`, { mode: 0o755 });
    await withServer(async call => {
      const submit = (questionSetId: string, expectedRepo: string, prNumber = 7) =>
        call({ name: 'app_merge_and_verify', arguments: {
          workspaceRoot, expectedRepo, prNumbers: [prNumber], questionSetId,
          answers: [{ header: 'PR', question: question.question, answer: 'Merge' }],
        } });
      for (const card of [linked, explicit, unclear]) {
        assert.equal((await submit(card.id, 'org/two')).isError, true);
      }
      assert.equal((await submit(linked.id, 'org/one', 8)).isError, true);
      assert.ok(store.listQuestionSets().every(q => q.status === 'pending'));
      assert.ok(!fs.existsSync(path.join(home, 'calls')));
      bind('one');
      const valid = await submit(linked.id, 'org/one');
      assert.notEqual(valid.isError, true);
      assert.match(fs.readFileSync(path.join(home, 'calls'), 'utf8'), /pr merge 7 -R org\/one/);
    }, home);
  });

  it('skips gh and all workspace writes until state.json exists, even on forced PR refresh', async () => {
    const home = tmpDir();
    const log = path.join(home, 'calls');
    fs.writeFileSync(path.join(home, 'gh'), `#!/bin/sh
echo "$@" >> "$HOME/calls"
if [ "$1" = auth ]; then echo fake; else echo '[]'; fi
`, { mode: 0o755 });
    const remote = tmpDir();
    execFileSync('git', ['init', '-q'], { cwd: remote });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/widgets.git'], { cwd: remote });
    const residual = tmpDir();
    fs.mkdirSync(path.join(residual, '.workstream'));
    await withServer(async (call) => {
      const list = async (workspaceRoot: string, forceRefresh: boolean) => {
        const res = await call({ name: 'app_list_prs', arguments: { workspaceRoot, forceRefresh } });
        assert.notEqual(res.isError, true);
        return res.structuredContent;
      };
      for (const root of [tmpDir(), residual, remote]) {
        const snapshot = () => fs.readdirSync(root, { recursive: true }).sort();
        const before = snapshot();
        for (const refresh of [false, true]) {
          assert.deepEqual(await list(root, refresh), { repo: null, prs: [] });
        }
        assert.deepEqual(snapshot(), before);
      }
      assert.equal(fs.existsSync(log), false);
      for (const workspaceRoot of [path.join(home, 'missing'), path.parse(home).root]) {
        const res = await call({ name: 'app_list_prs', arguments: { workspaceRoot } });
        assert.equal(res.isError, true);
      }
      newStore(remote).saveState({ title: 'initialized' });
      for (const refresh of [false, false, true]) {
        assert.deepEqual(await list(remote, refresh), { repo: 'acme/widgets', prs: [] });
      }
      assert.equal(fs.readFileSync(log, 'utf8').match(/^pr list/gm)?.length, 2);
    }, home);
  });

  it('rejects hidden, mismatched and missing handoff targets before writing in either source', async () => {
    const { store, native, board } = await bothSources();
    const submission = {
      successState: 'success' as const,
      returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'Verified that the worker and its task belong to the active source.',
        whatWasLeftUndone: '',
        verification: { commandsRun: [] },
        discoveredIssues: [],
        salientSummary: 'Original worker result.',
      },
    };
    for (const task of [native, board]) {
      store.saveHandoff({ ...submission, workerId: meta(task).workerId, taskId: task.id, timestamp: task.createdAt });
    }
    await withServer(async (call) => {
      for (const [active, hidden] of [[native, board], [board, native]]) {
        store.saveState({ taskSource: active.taskSource });
        const other = store.createTask({ title: 'unrelated task' });
        const worker = meta(active).workerId;
        const hiddenWorker = meta(hidden).workerId;
        const snapshot = () => [
          ...[active, hidden, other].map((task) => store.readTask(task.id)),
          store.readWorkerMeta(worker), store.readWorkerMeta(hiddenWorker), store.listHandoffs(),
        ];
        const before = snapshot();
        for (const [workerId, taskId] of [
          [hiddenWorker, hidden.id], [hiddenWorker, active.id], [worker, hidden.id],
          [worker, other.id], [worker, 'TASK-missing'], ['wrk_missing', active.id],
        ]) {
          const res = await call({
            name: 'submit_handoff',
            arguments: { workspaceRoot: store.workspaceRoot, ...submission, workerId, taskId },
          });
          assert.equal(res.isError, true, `${workerId} -> ${taskId}`);
          assert.deepEqual(snapshot(), before);
        }
        const valid = await call({
          name: 'submit_handoff',
          arguments: { workspaceRoot: store.workspaceRoot, ...submission, workerId: worker, taskId: active.id },
        });
        assert.notEqual(valid.isError, true);
        assert.equal(store.readTask(active.id)?.status, 'in_review');
      }
    });
  });

  it('refreshes Codex models from visible cache, top-level defaults or suggestions independently of login', async () => {
    const home = tmpDir();
    const bin = path.join(home, '.local', 'bin');
    const dir = path.join(home, '.codex');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(dir);
    for (const name of ['droid', 'claude', 'pi']) {
      fs.writeFileSync(path.join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    }
    fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1 $2" = "login status" ]; then
  cat "$HOME/status"
  grep -q "^Not logged in" "$HOME/status" && exit 1
  exit 0
fi
echo codex-cli 1.0.0
`, { mode: 0o755 });
    const cache = path.join(dir, 'models_cache.json');
    const config = (toml: string) => fs.writeFileSync(path.join(dir, 'config.toml'), 'unrelated = "PRIVATE_CONFIG"\n' + toml);
    await withServer(async (call) => {
      const refresh = async (status = 'Not logged in') => {
        fs.writeFileSync(path.join(home, 'status'), status);
        const res = await call({ name: 'app_refresh_cli_status', arguments: {} });
        assert.notEqual(res.isError, true);
        assert.doesNotMatch(JSON.stringify(res), /PRIVATE_CONFIG/);
        const { clis } = res.structuredContent as unknown as { clis: DetectedCliInfo[] };
        const cli = clis.find((c) => c.provider === 'codex')!;
        assert.equal(cli.authStatus, status === 'Not logged in' ? 'unauthenticated' :
          status === 'Logged in' ? 'authenticated' : 'unknown');
        return cli;
      };
      const suggestions = (await refresh()).suggestedModels;
      config('developer_instructions = """\nmodel = "PRIVATE_CONFIG"\n"""');
      assert.deepEqual((await refresh()).suggestedModels, suggestions);
      config('model = " toml-model " # default\nmodel_reasoning_effort = "low"');
      const toml = await refresh();
      assert.deepEqual(toml.suggestedModels, ['toml-model', ...suggestions]);
      assert.deepEqual(toml.modelOptions?.[0], { id: 'toml-model', label: 'toml-model', defaultReasoningEffort: 'low' });
      writeJson(cache, { models: [
        { slug: 'cached', display_name: 'Cached', visibility: 'list', default_reasoning_level: 'high',
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
        { slug: 'hidden', visibility: 'hidden' },
      ] });
      const cached = await refresh('Logged in');
      assert.deepEqual(cached.suggestedModels, ['cached']);
      assert.deepEqual(cached.modelOptions?.[0], { id: 'cached', label: 'Cached',
        supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' });
      fs.writeFileSync(cache, '{broken');
      assert.deepEqual((await refresh('unrecognized')).modelOptions, toml.modelOptions);
      writeJson(cache, { models: [] });
      config(`model = "${suggestions[1]}"\nmodel_reasoning_effort = "bogus"`);
      const duplicate = await refresh();
      assert.equal(duplicate.suggestedModels[0], suggestions[1]);
      assert.equal(duplicate.modelOptions?.[0].defaultReasoningEffort, undefined);
      assert.equal(duplicate.suggestedModels.length, suggestions.length);
      for (const invalid of ['[desktop]\nmodel = "nested"', 'model = " "', 'model = "bad" invalid']) {
        config(invalid);
        assert.deepEqual((await refresh()).suggestedModels, suggestions);
      }
      writeJson(cache, { models: [{ slug: 'hidden', visibility: 'hidden' }, { slug: suggestions[0], visibility: 'hide' }] });
      config('model = "hidden"');
      assert.deepEqual((await refresh()).suggestedModels, suggestions.slice(1));
    }, home);
  });

  it('hides and rejects the other source on every tool', async () => {
    const { store, native, board } = await bothSources();
    const workspaceRoot = store.workspaceRoot;
    await withServer(async (call) => {
      const data = async <T>(name: string, args: Record<string, unknown> = {}) => {
        const res = await call({ name, arguments: { workspaceRoot, ...args } });
        assert.notEqual(res.isError, true, `${name} ${JSON.stringify(res.content)}`);
        return res.structuredContent as unknown as T;
      };
      const snap = await data<WorkstreamSnapshot>('app_get_snapshot');
      assert.equal(snap.state.taskSource, 'native');
      assert.deepEqual(ids(snap.tasks), [native.id]);
      assert.deepEqual(ids(snap.workers), [`wrk_${native.id}`]);
      assert.deepEqual(ids((await data<{ tasks: TaskRecord[] }>('list_tasks')).tasks), [native.id]);
      assert.deepEqual(ids((await data<{ workers: WorkerRunMeta[] }>('list_workers')).workers), [`wrk_${native.id}`]);

      const taskId = board.id;
      const workerId = `wrk_${board.id}`;
      const rejected: Array<[string, Record<string, unknown>]> = [
        ['read_task', { taskId }],
        ['finalize_task_review', { taskId, summary: 's' }],
        ['app_send_worker_message', { workerId, message: 'a follow-up that is long enough' }],
        ['app_archive_worker', { workerId, archived: true }],
        ['app_ack_worker_event', { workerId }],
        ['update_task', { taskId, status: 'done' }],
        ['delete_task', { taskId }],
        ['spawn_worker', { taskId, title: 'task', prompt: 'a brief that is long enough' }],
        ['spawn_validator', { taskId }],
        ['send_worker_message', { workerId, message: 'a follow-up that is long enough' }],
        ['get_worker_logs', { workerId }],
        ['app_get_worker_transcript', { workerId }],
        ['app_merge_and_verify', { taskId, action: 'accept' }],
      ];
      for (const [name, args] of rejected) {
        const res = await call({ name, arguments: { workspaceRoot, ...args } });
        assert.match(JSON.stringify(res), /active task source/, name);
      }
      assert.equal(store.readTask(taskId)!.status, 'todo');

      store.saveWorkerMeta(meta(native, { status: 'pending' }));
      for (const [name, args] of [
        ['app_bind_github_project', { projectNumber: 1 }],
        ['github_bind_project', { projectNumber: 1 }],
        ['app_unbind_github_project', {}],
      ] as const) {
        const res = await call({ name, arguments: { workspaceRoot, ...args } });
        assert.equal(res.isError, true, name);
        assert.match(JSON.stringify(res.content), /running or pending/, name);
      }
    });
  });
});

describe('task source Settings UI', () => {
  const render = (locale: SupportedLocale, child: ReactElement) =>
    renderToStaticMarkup(createElement(I18nProvider, { rawLocale: locale, children: child }));
  const escaped = (locale: SupportedLocale, key: MessageKey, vars?: Record<string, string | number>) =>
    renderToStaticMarkup(createElement('i', null, translate(locale, key, vars))).slice(3, -4);
  const noop = () => {};

  it('confirms bind and unbind with isolation and sync terms in every locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const action of ['bind', 'unbind'] as const) {
        const props = { action, project: 'Board', onConfirm: noop, onCancel: noop };
        const html = render(locale, createElement(TaskSourceConfirmDialog, { ...props, busyCount: 0 }));
        assert.match(html, /^<dialog [^>]*class="ws-modal"/);
        for (const part of ['Isolation', 'Sync'] as const) {
          assert.ok(html.includes(escaped(locale, `settings.taskSource.confirm.${action}${part}`)));
        }
        assert.equal(html.match(/<button /g)?.length, 2);
        assert.ok(!html.includes('disabled=""'));
        assert.ok(!html.includes('{{'));

        const busy = render(locale, createElement(TaskSourceConfirmDialog, { ...props, busyCount: 2 }));
        assert.ok(busy.includes(escaped(locale, 'settings.taskSource.busy', { count: 2 })));
        assert.match(busy, /<button [^>]*class="ws-btn primary"[^>]*disabled=""/);
      }
    }
  });

  function settings(
    state: Partial<UiSnapshot['state']>,
    running: boolean,
    locale: SupportedLocale = 'en'
  ): string {
    const snapshot = {
      state: {
        workspaceRoot: '/w',
        initialized: true,
        taskSource: 'native',
        githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
        ...state,
      },
      workers: running ? [{ status: 'running' }] : [],
      profiles: { defaultProfile: { provider: 'codex', model: 'm', reasoningEffort: 'low' } },
      detectedClis: [],
    } as unknown as UiSnapshot;
    const props = {
      snapshot,
      hostLocale: locale,
      uiLanguage: 'auto' as const,
      onChangeLanguage: noop,
      delegationMode: 'default' as const,
      onChangeDelegationMode: noop,
      onSaveProfile: noop,
      onTriggerGitHubSync: noop,
      onRefreshClis: noop,
      onRefreshCliStatus: noop,
      onInstallCli: noop,
      onListGitHubProjects: async () => ({ owner: null, repo: null, projects: [] }),
      onBindGitHubProject: async () => {},
      onUnbindGitHubProject: async () => {},
    };
    return render(locale, createElement(SettingsTab, props));
  }

  const boundState = {
    taskSource: 'github_project' as const,
    githubProject: { enabled: true, autoSyncOnTaskUpdate: true, projectNumber: 1 },
  };
  const unbindButton = (html: string) =>
    html.match(/<button[^>]*>Unbind, use private tasks<\/button>/)?.[0];

  it('shows the current source and disables unbinding while a worker runs', () => {
    assert.ok(settings({}, false).includes(escaped('en', 'settings.taskSource.nativeDesc')));
    assert.equal(unbindButton(settings({}, false)), undefined);

    const idle = settings(boundState, false);
    assert.ok(idle.includes(escaped('en', 'settings.taskSource.githubDesc')));
    assert.ok(!unbindButton(idle)!.includes('disabled'));
    assert.ok(!idle.includes('ws-source-busy'));

    const busy = settings(boundState, true);
    assert.ok(unbindButton(busy)!.includes('disabled'));
  });

  it('renders the running count as a localized status for either source', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const message = escaped(locale, 'settings.taskSource.busy', { count: 1 });
      if (locale === 'zh-CN') assert.equal(message, '1 个 Worker 运行中，暂不可切换任务源');
      for (const source of [{}, boundState]) {
        const html = settings(source, true, locale);
        assert.ok(html.includes(`<div class="ws-source-busy" role="status">${message}</div>`));
      }
    }
  });

  it('asks an uninitialized project to initialize first', () => {
    const html = settings({ initialized: false }, false);
    assert.ok(html.includes(escaped('en', 'settings.taskSource.initFirst')));
    assert.ok(!html.includes(escaped('en', 'settings.noProjects')));
  });

  it('names the mode in the section title, not as a badge inside the card', () => {
    const html = settings(boundState, false);
    // The section title carries the mode; the card itself has no mode badge or description.
    assert.ok(html.includes(`Task source · ${escaped('en', 'settings.githubProject')}`));
    assert.ok(!html.includes('ws-badge info'));
    // The mode name appears once, in the section title — no badge inside the card.
    assert.equal(html.split(escaped('en', 'settings.githubProject')).length - 1, 1);
    // The description moved below the card.
    assert.ok(html.includes(escaped('en', 'settings.taskSource.githubDesc')));
    assert.ok(html.indexOf('ws-source-desc') > html.indexOf('ws-source-foot'));
  });

  it('gives the sync status the project path size and colour without the mono face', () => {
    const html = settings(boundState, false);
    assert.ok(html.includes('ws-source-foot'));
    assert.ok(!html.includes('ws-card-status'));
    // The repo path keeps the project card's mono look; the sync status shares its size and
    // colour but stays in the sans face, as `.ws-source-status` defines it.
    const pathLine = html.match(/<div class="ws-mono ws-card-path">([^<]+)/);
    assert.ok(pathLine, 'repo path drawn with the project path classes');
    const statusLine = html.match(/<span class="ws-source-status">/);
    assert.ok(statusLine, 'sync status drawn with its own meta styling');
    assert.ok(!html.includes('ws-mono ws-source-status'), 'sync status is not monospace');
    const css = fs.readFileSync(path.join(repoRoot, '../ui/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // Collect every declaration block whose selector list mentions `selector` (rules may group).
    const declsFor = (selector: string) => {
      const out: string[] = [];
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selectors = m[1].split(',').map((s) => s.trim());
        if (selectors.includes(selector)) out.push(m[2]);
      }
      return out.join(' ');
    };
    const pathDecl = `${declsFor('.ws-mono')} ${declsFor('.ws-card-path')}`;
    const statusDecl = declsFor('.ws-source-status');
    for (const token of ['--text-tertiary', '--text-meta-size', '--leading-meta']) {
      assert.ok(pathDecl.includes(token), `project path keeps ${token}`);
      assert.ok(statusDecl.includes(token), `sync status matches project path ${token}`);
    }
    assert.ok(pathDecl.includes('var(--ws-mono)'), 'project path stays monospace');
    assert.ok(!statusDecl.includes('var(--ws-mono)'), 'sync status drops the mono face');
  });

  it('keeps the mode name out of the title until the project is initialized', () => {
    const bound = { ...boundState, initialized: true };
    const on = settings(bound, false);
    assert.ok(on.includes(`Task source · ${escaped('en', 'settings.githubProject')}`));
    const off = settings({ ...bound, initialized: false }, false);
    // Uninitialized: the title is just "Task source", with no mode suffix.
    assert.ok(off.includes(`>${escaped('en', 'settings.taskSource.title')}<`));
    assert.ok(!off.includes(`Task source ·`));
    assert.ok(!off.includes(escaped('en', 'settings.githubProject')));
  });

  it('renders the mode description below the card, not inside it', () => {
    const html = settings(boundState, false);
    const footAt = html.indexOf('ws-source-foot');
    // Find the task-source card (the ws-card that contains ws-source-foot) and pair its divs.
    const cardTag = html.lastIndexOf('<div', html.lastIndexOf('class="ws-card"', footAt));
    const tagRe = /<\/?div\b[^>]*>/g;
    tagRe.lastIndex = cardTag;
    let depth = 0, cardClose = -1, m: RegExpExecArray | null;
    while ((m = tagRe.exec(html))) {
      depth += m[0].startsWith('</') ? -1 : 1;
      if (depth === 0) { cardClose = m.index; break; }
    }
    assert.ok(cardClose > 0, 'task-source card close found');
    const descAt = html.indexOf('ws-source-desc');
    assert.ok(descAt > cardClose, 'ws-source-desc follows the card close');
  });
});

it('archives terminal workers only on a remote transition to Done or Canceled', async () => {
  const store = newStore();
  const { sync } = fakeGitHub(store);
  await sync.bindProject({ projectNumber: 1 });
  const columns = ['Todo', 'Done', 'Canceled', 'In Progress'].map(name => ({ id: 'o_' + name.toLowerCase().replace(' ', '_'), name }));
  store.saveState({ githubProject: { ...store.getState().githubProject, statusColumns: columns } });
  const remote = columns.slice(1).map(({ id, name }, i) => {
    const number = i + 1;
    const itemId = 'pv_' + number;
    const url = 'https://github.com/acme/widgets/issues/' + number;
    const task = store.createTask({ title: name, status: 'todo', importedIssue: {
      owner: 'acme', repo: 'widgets', number, url, projectItemId: itemId, lastSyncedAt: new Date().toISOString(),
    } });
    store.saveWorkerMeta(meta(task, { workerId: id, orchestratorNotified: false }));
    store.saveWorkerMeta(meta(task, { workerId: id + '_kept', archived: false }));
    for (const status of ['pending', 'running', 'waiting'] as const) {
      store.saveWorkerMeta(meta(task, { workerId: id + '_' + status, status, orchestratorNotified: false }));
    }
    return { title: name, repo: 'acme/widgets', number, itemId, url, statusOptionId: id };
  });
  sync.pullFromProject = async () => remote;
  const result = await sync.syncAllTasks();
  assert.deepEqual(result.errors, []);
  assert.equal(result.pulledUpdated, 3);
  for (const { statusOptionId: id } of remote) {
    const worker = store.readWorkerMeta(id)!;
    const terminal = id !== 'o_in_progress';
    assert.equal(worker.archived, terminal ? true : undefined);
    assert.equal(worker.orchestratorNotified, terminal);
    assert.equal(store.readWorkerMeta(id + '_kept')!.archived, false);
    for (const status of ['pending', 'running', 'waiting']) {
      const active = store.readWorkerMeta(id + '_' + status)!;
      assert.equal(active.archived, undefined, active.workerId);
      assert.equal(active.orchestratorNotified, false, active.workerId);
    }
  }
});
