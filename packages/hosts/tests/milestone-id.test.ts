import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it } from 'node:test';
import { MarkdownView } from '../../ui/components/MarkdownView.js';
import type { TaskRecord, WorkerRunMeta } from '../../ui/types.js';
import { filterAndSortTasks, isMilestoneTask } from '../../ui/utils/task-filter.js';
import { resolveBackendAction } from '../../ui/utils/inbox-actions.js';
import { TaskRefSchema } from '../../core/server/schemas.js';
import { compactSnapshot, taskSummary } from '../../core/server/mcp-frame.js';
import { TaskReferences } from '../../core/server/search/references.js';
import { searchWorkstream } from '../../core/server/search/index.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import { session } from './fixtures/mcp-session.js';

function makeStore(prefix = 'rail-milestone-'): { store: WorkstreamStore; cleanup: () => void } {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const store = new WorkstreamStore({
    workspaceRoot: path.join(tmp, 'project'),
    pluginDataDir: path.join(tmp, 'data'),
  });
  store.initializeProject('Milestone test');
  return { store, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) };
}

function task(partial: Partial<TaskRecord> & { id: string }): TaskRecord {
  return {
    title: partial.id,
    notes: '',
    status: 'todo',
    stage: null,
    links: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  } as TaskRecord;
}

describe('native MILE-N identifiers', () => {
  it('allocates MILE-N for milestone creates while keeping explicit ids and legacy updates stable', () => {
    const { store, cleanup } = makeStore('rail-mile-id-');
    try {
      const first = store.createTask({ title: 'First milestone', milestone: true });
      assert.equal(first.id, 'MILE-1');
      assert.equal(first.fields.milestone, true);

      const second = store.createTask({
        title: 'Second milestone',
        fields: { milestone: true, targetDate: '2026-03-01' },
      });
      assert.equal(second.id, 'MILE-2');
      assert.equal(second.fields.milestone, true);
      assert.equal(second.fields.targetDate, '2026-03-01');

      const ordinary = store.createTask({ title: 'Ordinary task' });
      assert.equal(ordinary.id, 'TASK-1');

      const explicit = store.createTask({ id: 'CUSTOM', title: 'Explicit', milestone: true });
      assert.equal(explicit.id, 'CUSTOM');
      assert.equal(explicit.fields.milestone, true);

      // Marking an existing task afterwards never changes its primary id.
      const marked = store.updateTask('TASK-1', { fields: { milestone: true } });
      assert.equal(marked.id, 'TASK-1');
      assert.equal(marked.fields.milestone, true);

      const cancelled = store.updateTask('MILE-1', { fields: { milestone: false } });
      assert.equal(cancelled.id, 'MILE-1');
      assert.equal(cancelled.fields.milestone, false);
    } finally {
      cleanup();
    }
  });

  it('never reuses the highest TASK-N or MILE-N number after deletion', () => {
    const { store, cleanup } = makeStore('rail-mile-watermark-');
    try {
      const m1 = store.createTask({ title: 'M1', milestone: true });
      const m2 = store.createTask({ title: 'M2', milestone: true });
      assert.equal(m1.id, 'MILE-1');
      assert.equal(m2.id, 'MILE-2');
      assert.equal(store.deleteTask('MILE-2').deleted, true);
      assert.equal(store.createTask({ title: 'M3', milestone: true }).id, 'MILE-3');

      const t1 = store.createTask({ title: 'T1' });
      assert.equal(t1.id, 'TASK-1');
      assert.equal(store.deleteTask('TASK-1').deleted, true);
      assert.equal(store.createTask({ title: 'T2' }).id, 'TASK-2');
    } finally {
      cleanup();
    }
  });

  it('scans tasks/ and renumbered/ids.json when choosing the next milestone id', () => {
    const { store, cleanup } = makeStore('rail-mile-scan-');
    try {
      fs.mkdirSync(path.join(store.tasksDir, 'MILE-9'), { recursive: true });
      fs.mkdirSync(path.join(store.workstreamDir, 'renumbered', '2026-01-01T00-00-00-000Z'), {
        recursive: true,
      });
      fs.writeFileSync(
        path.join(store.workstreamDir, 'renumbered', '2026-01-01T00-00-00-000Z', 'ids.json'),
        JSON.stringify({ 'TASK-4': 'MILE-12' })
      );
      assert.equal(store.nextMilestoneId(), 'MILE-13');
      assert.equal(store.createTask({ title: 'Next', milestone: true }).id, 'MILE-13');
    } finally {
      cleanup();
    }
  });

  it('keeps MILE-N recognized across thread posts, search references and Markdown links', async () => {
    const { store, cleanup } = makeStore('rail-mile-refs-');
    try {
      const milestone = store.createTask({ title: 'Release milestone', milestone: true });
      assert.equal(milestone.id, 'MILE-1');
      const post = store.postThreadUpdate({ text: 'Ready `MILE-1` and `TASK-2`.' });
      assert.deepEqual(post.taskIds, ['MILE-1', 'TASK-2']);

      const references = new TaskReferences({ enabled: false, autoSyncOnTaskUpdate: false });
      references.register(milestone);
      const [mileRef, dangling] = [...references.inText(`See MILE-1 and TASK-9`)];
      assert.equal(mileRef, 'MILE-1');
      assert.equal(dangling, null);
      const hits = await searchWorkstream({ workspaceRoot: store.workspaceRoot, query: 'Release milestone' });
      assert.equal(hits[0]?.taskId, 'MILE-1');

      const html = renderToStaticMarkup(
        createElement(MarkdownView, { text: '`MILE-1` `TASK-2` `MILE-0`', onTaskClick() {} })
      );
      assert.ok(html.includes('<button type="button" class="ws-inline-task">MILE-1</button>'));
      assert.ok(html.includes('<button type="button" class="ws-inline-task">TASK-2</button>'));
      assert.ok(html.includes('<code class="ws-inline-code">MILE-0</code>'));

      assert.equal(TaskRefSchema.safeParse('MILE-12').success, true);
      assert.match(
        TaskRefSchema.safeParse('bad id!').error?.issues[0]?.message ?? '',
        /TASK-188 or MILE-12/
      );
    } finally {
      cleanup();
    }
  });

  it('accepts milestone:true on the create_task MCP tool', async (t) => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-mile-mcp-')));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const store = new WorkstreamStore({
      workspaceRoot: path.join(home, 'project'),
      pluginDataDir: path.join(home, 'data'),
    });
    store.initializeProject('MCP milestone');
    const { call } = await session(t, home, store);
    const created = await call('create_task', { title: 'MCP milestone', milestone: true });
    frameAssert(created);
    const saved = (created.structuredContent as { task: TaskRecord }).task;
    assert.equal(saved.id, 'MILE-1');
    assert.equal(saved.fields?.milestone, true);
  });
});

function frameAssert(result: { structuredContent?: unknown }) {
  assert.ok(result.structuredContent);
}

describe('UI milestone detection and MILE-N sorting', () => {
  it('detects explicit, parent and compacted MILE-N tasks while honoring cancellation', () => {
    assert.equal(isMilestoneTask(task({ id: 'TASK-5', fields: { milestone: true } }), false), true);
    assert.equal(isMilestoneTask(task({ id: 'TASK-6' }), true), true);
    assert.equal(isMilestoneTask(task({ id: 'MILE-7' }), false), true);
    assert.equal(isMilestoneTask(task({ id: 'MILE-7', fields: {} }), false), false);
    assert.equal(isMilestoneTask(task({ id: 'MILE-7', fields: { milestone: false } }), false), false);
    assert.equal(
      isMilestoneTask(task({ id: 'MILE-7', fields: { milestone: false } }), true),
      true
    );
    assert.equal(
      isMilestoneTask(
        task({ id: 'MILE-7', parentTaskId: 'TASK-1', fields: undefined as unknown as TaskRecord['fields'] }),
        false
      ),
      false
    );
    assert.equal(isMilestoneTask(task({ id: 'TASK-7' }), false), false);

    const huge = task({
      id: 'MILE-9',
      fields: { milestone: true, targetDate: '2026-12-31', notes: 'x'.repeat(400) },
    });
    const compacted = JSON.parse(JSON.stringify(
      taskSummary(huge as unknown as Parameters<typeof taskSummary>[0])
    )) as TaskRecord;
    assert.deepEqual(compacted.fields, { milestone: true });
    assert.equal(isMilestoneTask(compacted, false), true);

    const cancelledHuge = task({
      id: 'MILE-10',
      fields: { milestone: false, targetDate: '2026-12-31', notes: 'x'.repeat(400) },
    });
    const cancelledCompacted = JSON.parse(JSON.stringify(
      taskSummary(cancelledHuge as unknown as Parameters<typeof taskSummary>[0])
    )) as TaskRecord;
    assert.deepEqual(cancelledCompacted.fields, { milestone: false });
    assert.equal(isMilestoneTask(cancelledCompacted, false), false);

    const explicitHuge = task({
      id: 'TASK-11',
      fields: { milestone: true, notes: 'x'.repeat(400) },
    });
    const explicitCompacted = taskSummary(explicitHuge as unknown as Parameters<typeof taskSummary>[0]);
    assert.deepEqual(explicitCompacted.fields, { milestone: true });
    assert.equal(isMilestoneTask(explicitCompacted as TaskRecord, false), true);

    const unmarkedHuge = task({
      id: 'MILE-12',
      fields: { targetDate: '2026-12-31', notes: 'x'.repeat(400) },
    });
    const unmarkedCompacted = JSON.parse(JSON.stringify(
      taskSummary(unmarkedHuge as unknown as Parameters<typeof taskSummary>[0])
    )) as TaskRecord;
    assert.equal('fields' in unmarkedCompacted, false);

    const missingFields = task({ id: 'MILE-13' });
    const missingCompacted = JSON.parse(JSON.stringify(
      taskSummary(missingFields as unknown as Parameters<typeof taskSummary>[0])
    )) as TaskRecord;
    assert.equal('fields' in missingCompacted, false);
    assert.equal(isMilestoneTask(missingCompacted, false), true);
  });

  it('keeps cancelled, explicit and MILE-prefix milestone semantics identical after extreme snapshot compaction', () => {
    const tasks = [
      task({
        id: 'MILE-15',
        title: 'Cancelled ' + 't'.repeat(200),
        notes: 'n'.repeat(400),
        status: 'in_progress',
        fields: { milestone: false, targetDate: '2026-12-31', notes: 'x'.repeat(400) },
      }),
      task({
        id: 'TASK-20',
        title: 'Explicit ' + 't'.repeat(200),
        notes: 'n'.repeat(400),
        status: 'in_progress',
        fields: { milestone: true, notes: 'x'.repeat(400) },
      }),
      task({
        id: 'MILE-21',
        title: 'Prefix ' + 't'.repeat(200),
        notes: 'n'.repeat(400),
        status: 'in_progress',
        fields: undefined as unknown as TaskRecord['fields'],
      }),
      task({
        id: 'TASK-22',
        title: 'Plain ' + 't'.repeat(200),
        notes: 'n'.repeat(400),
        status: 'in_progress',
        fields: { notes: 'x'.repeat(400) },
      }),
      ...Array.from({ length: 24 }, (_, index) => task({
        id: `TASK-${30 + index}`,
        title: 'Filler ' + 't'.repeat(200),
        notes: 'n'.repeat(400),
        status: 'in_progress',
        fields: { notes: 'x'.repeat(400) },
      })),
    ];
    const snapshot = {
      state: {
        active: true,
        initialized: true,
        title: 'Snapshot',
        workspaceRoot: '/tmp/workspace',
        workstreamDir: '/tmp/workspace/.workstream',
        taskSource: 'native',
        githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      tasks,
      workers: [],
      handoffs: {},
      sharedFiles: [],
      pendingQuestions: [],
      attentionItems: [],
      threads: [],
      ledger: {
        progressEstimate: 0,
        current: '',
        history: [],
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      knownProjects: [],
      padding: 'p'.repeat(470 * 1024),
    } as unknown as Parameters<typeof compactSnapshot>[0];

    const compacted = compactSnapshot(snapshot);
    const cancelled = compacted.tasks.find((item) => item.id === 'MILE-15');
    const explicit = compacted.tasks.find((item) => item.id === 'TASK-20');
    const prefixOnly = compacted.tasks.find((item) => item.id === 'MILE-21');
    const plain = compacted.tasks.find((item) => item.id === 'TASK-22');
    assert.ok(cancelled && explicit && prefixOnly && plain);
    assert.equal(cancelled.notes, '');
    assert.equal(explicit.notes, '');
    assert.deepEqual(cancelled.fields, { milestone: false });
    assert.deepEqual(explicit.fields, { milestone: true });
    assert.equal('fields' in prefixOnly, false);
    assert.equal('fields' in plain, false);
    for (const original of tasks) {
      const after = compacted.tasks.find((item) => item.id === original.id);
      if (!after) continue;
      assert.equal(
        isMilestoneTask(after as TaskRecord, false),
        isMilestoneTask(original, false),
        original.id
      );
    }
  });

  it('sorts MILE-N and TASK-N by numeric suffix and searches MILE ids', () => {
    const tasks = [
      task({ id: 'TASK-10', updatedAt: '2026-01-01T00:00:00.000Z' }),
      task({ id: 'MILE-2', updatedAt: '2026-01-01T00:00:00.000Z' }),
      task({ id: 'TASK-2', updatedAt: '2026-01-01T00:00:00.000Z' }),
      task({ id: 'MILE-10', updatedAt: '2026-01-01T00:00:00.000Z' }),
    ];
    const workers = new Map<string, WorkerRunMeta[]>();
    const sorted = filterAndSortTasks(tasks, workers, {
      statuses: [],
      agentIds: [],
      sortField: 'updatedAt',
      sortDirection: 'desc',
      query: '',
    });
    assert.deepEqual(sorted.map((item) => item.id), ['MILE-2', 'TASK-2', 'MILE-10', 'TASK-10']);
    assert.deepEqual(
      filterAndSortTasks(tasks, workers, {
        statuses: [],
        agentIds: [],
        sortField: 'updatedAt',
        sortDirection: 'desc',
        query: 'mile-10',
      }).map((item) => item.id),
      ['MILE-10']
    );
  });

  it('treats an answer naming another MILE task as an unclear local scope', () => {
    const milestone = task({ id: 'MILE-1', status: 'in_review' });
    const card = {
      id: 'qs_m',
      owner: 'orchestrator',
      taskId: 'MILE-1',
      status: 'pending' as const,
      questions: [{
        header: '验收',
        question: '是否验收通过？',
        context: '',
        options: ['验收通过', '暂缓'],
      }],
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const context = {
      tasks: [milestone],
      workers: [{
        workerId: 'wrk_1',
        taskId: 'MILE-1',
        title: 'Worker',
        role: 'implementation' as const,
        provider: 'codex' as const,
        model: 'm',
        reasoningEffort: 'medium' as const,
        status: 'completed' as const,
        branchName: 'ws/wrk_1',
        orchestratorNotified: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
      capabilities: {
        hasGitRepo: true,
        hasGitWorktree: false,
        defaultBranch: 'main',
        hasGitHubRemote: false,
      },
    };
    const answer = (text: string) => [{
      header: '验收',
      question: '是否验收通过？',
      answer: text,
    }];
    assert.deepEqual(resolveBackendAction(card, answer('验收通过'), context), {
      kind: 'accept',
      taskId: 'MILE-1',
    });
    assert.equal(resolveBackendAction(card, answer('验收通过 MILE-2'), context), null);
  });
});
