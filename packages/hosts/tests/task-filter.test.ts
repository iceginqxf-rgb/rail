import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  UNASSIGNED_AGENT_ID,
  STATUS_FILTER_ORDER,
  buildTaskStatusSelection,
  computeAgentCounts,
  computeStatusCounts,
  countActiveFilters,
  filterAndSortTasks,
  getTaskAgentIds,
  listFilterableAgents,
  toggleTaskStatusFilter,
  type TaskFilterState,
} from '../../ui/utils/task-filter';
import type { TaskRecord, WorkerRunMeta } from '../../ui/types';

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

function worker(partial: Partial<WorkerRunMeta> & { workerId: string; taskId: string }): WorkerRunMeta {
  return {
    title: `Worker ${partial.workerId}`,
    role: 'default',
    provider: 'droid',
    model: 'm',
    reasoningEffort: 'medium',
    status: 'running',
    orchestratorNotified: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  } as WorkerRunMeta;
}

function emptyWorkersByTask(): Map<string, WorkerRunMeta[]> {
  return new Map();
}

function state(partial: Partial<TaskFilterState>): TaskFilterState {
  return {
    statuses: [],
    agentIds: [],
    sortField: 'updatedAt',
    sortDirection: 'desc',
    query: '',
    ...partial,
  };
}

describe('STATUS_FILTER_ORDER', () => {
  it('uses the native seven-state order', () => {
    assert.deepEqual(STATUS_FILTER_ORDER, ['backlog', 'todo', 'in_progress', 'in_review', 'staging', 'done', 'canceled']);
  });
});

describe('getTaskAgentIds', () => {
  it('collects workerIds from workersByTask and session_id links, deduplicated', () => {
    const t = task({
      id: 'TASK-1',
      links: [{ session_id: 'sess-A' }, { session_id: 'sess-B' }, { pr_url: 'https://x/pull/1' }],
    });
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-1', taskId: 'TASK-1' }), worker({ workerId: 'sess-A', taskId: 'TASK-1' })]],
    ]);
    assert.deepEqual(getTaskAgentIds(t, wbt).sort(), ['sess-A', 'sess-B', 'w-1']);
  });

  it('returns UNASSIGNED_AGENT_ID when no workers or session links exist', () => {
    const t = task({ id: 'TASK-2' });
    assert.deepEqual(getTaskAgentIds(t, emptyWorkersByTask()), [UNASSIGNED_AGENT_ID]);
  });
});

describe('filterAndSortTasks - status multi-select', () => {
  const tasks = [
    task({ id: 'TASK-1', status: 'todo' }),
    task({ id: 'TASK-2', status: 'in_progress' }),
    task({ id: 'TASK-3', status: 'done' }),
    task({ id: 'TASK-4', status: 'in_review' }),
  ];

  it('empty statuses means all', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({}));
    assert.equal(out.length, 4);
  });

  it('multi-select keeps union of chosen statuses', () => {
    const out = filterAndSortTasks(
      tasks,
      emptyWorkersByTask(),
      state({ statuses: ['todo', 'done'] })
    );
    assert.deepEqual(out.map((t) => t.id).sort(), ['TASK-1', 'TASK-3']);
  });

  it('excluded statuses filter tasks, agent counts and active filter counts', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ excludedStatuses: ['done'] }));
    assert.deepEqual(out.map((t) => t.id).sort(), ['TASK-1', 'TASK-2', 'TASK-4']);
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-a', taskId: 'TASK-1' })]],
      ['TASK-3', [worker({ workerId: 'w-a', taskId: 'TASK-3' })]],
    ]);
    const counts = computeAgentCounts(tasks, wbt, { statuses: [], excludedStatuses: ['done'], query: '' });
    assert.equal(counts.byWorkerId['w-a'], 1);
    assert.equal(countActiveFilters({ statuses: ['todo'], excludedStatuses: ['done'], agentIds: [] }), 2);
  });
});

describe('controlled status filter selection', () => {
  const columns = [
    { key: 'todo' as const, label: 'Todo' },
    { key: 'done' as const, label: 'Done' },
  ];

  it('keeps is_not operators and clears only the excluded status when toggled', () => {
    const selected = buildTaskStatusSelection(columns, ['todo'], ['done']);
    assert.deepEqual(selected, [
      { key: 'todo', label: 'Todo' },
      { key: 'done', label: 'Done', operator: 'is_not' },
    ]);
    assert.deepEqual(toggleTaskStatusFilter(['todo'], ['done'], 'done'), {
      selected: ['todo'],
      excluded: [],
    });
    assert.deepEqual(toggleTaskStatusFilter(['todo'], ['done'], 'todo'), {
      selected: [],
      excluded: ['done'],
    });
    assert.deepEqual(toggleTaskStatusFilter(['todo'], [], 'done'), {
      selected: ['todo', 'done'],
      excluded: [],
    });
    assert.deepEqual(buildTaskStatusSelection(columns, [], []), []);
  });
});

describe('filterAndSortTasks - agent filtering', () => {
  it('filters by workerId from workersByTask', () => {
    const tasks = [task({ id: 'TASK-1' }), task({ id: 'TASK-2' })];
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-alpha', taskId: 'TASK-1' })]],
    ]);
    const out = filterAndSortTasks(tasks, wbt, state({ agentIds: ['w-alpha'] }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-1']);
  });

  it('filters by session_id inside task.links', () => {
    const tasks = [
      task({ id: 'TASK-1', links: [{ session_id: 'sess-1' }] }),
      task({ id: 'TASK-2' }),
    ];
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ agentIds: ['sess-1'] }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-1']);
  });

  it('UNASSIGNED_AGENT_ID keeps only tasks with no agent links', () => {
    const tasks = [
      task({ id: 'TASK-1' }),
      task({ id: 'TASK-2', links: [{ session_id: 'sess-1' }] }),
      task({ id: 'TASK-3' }),
    ];
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-2', [worker({ workerId: 'w-x', taskId: 'TASK-2' })]],
    ]);
    const out = filterAndSortTasks(tasks, wbt, state({ agentIds: [UNASSIGNED_AGENT_ID] }));
    assert.deepEqual(out.map((t) => t.id).sort(), ['TASK-1', 'TASK-3']);
  });

  it('multi-select agentIds is a union (any match keeps task)', () => {
    const tasks = [
      task({ id: 'TASK-1' }),
      task({ id: 'TASK-2' }),
      task({ id: 'TASK-3' }),
    ];
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-a', taskId: 'TASK-1' })]],
      ['TASK-2', [worker({ workerId: 'w-b', taskId: 'TASK-2' })]],
    ]);
    const out = filterAndSortTasks(tasks, wbt, state({ agentIds: ['w-a', 'w-b'] }));
    assert.deepEqual(out.map((t) => t.id).sort(), ['TASK-1', 'TASK-2']);
  });
});

describe('filterAndSortTasks - query', () => {
  it('matches id, title, notes case-insensitively', () => {
    const tasks = [
      task({ id: 'TASK-1', title: 'Fix login bug', notes: 'crash on submit' }),
      task({ id: 'TASK-2', title: 'Docs', notes: 'update README' }),
    ];
    assert.deepEqual(
      filterAndSortTasks(tasks, emptyWorkersByTask(), state({ query: 'LOGIN' })).map((t) => t.id),
      ['TASK-1']
    );
    assert.deepEqual(
      filterAndSortTasks(tasks, emptyWorkersByTask(), state({ query: 'readme' })).map((t) => t.id),
      ['TASK-2']
    );
    assert.deepEqual(
      filterAndSortTasks(tasks, emptyWorkersByTask(), state({ query: 'task-2' })).map((t) => t.id),
      ['TASK-2']
    );
  });
});

describe('computeStatusCounts', () => {
  it('keeps empty custom columns and counts by key under agent and text filters', () => {
    const keys = ['gh:P:qa', 'gh:P:empty', 'staging'] as const;
    const tasks = keys.map((status, i) => task({ id: `TASK-${i}`, status }));
    const counts = computeStatusCounts(tasks, new Map([['TASK-0', [worker({ workerId: 'w', taskId: 'TASK-0' })]]]),
      { agentIds: ['w'], query: 'TASK', keys });
    assert.equal(counts['gh:P:qa'], 1);
    assert.equal(counts['gh:P:empty'], 0);
    assert.equal(counts.staging, 0);
    assert.deepEqual(filterAndSortTasks(tasks, new Map(), {
      statuses: ['gh:P:qa'], agentIds: [], query: '', sortField: 'updatedAt', sortDirection: 'desc',
    }), [tasks[0]]);
  });
  it('counts statuses under query + agentIds but ignores statuses selection', () => {
    const tasks = [
      task({ id: 'TASK-1', status: 'todo' }),
      task({ id: 'TASK-2', status: 'todo' }),
      task({ id: 'TASK-3', status: 'done' }),
    ];
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-a', taskId: 'TASK-1' })]],
      ['TASK-2', [worker({ workerId: 'w-a', taskId: 'TASK-2' })]],
    ]);
    const counts = computeStatusCounts(tasks, wbt, { agentIds: ['w-a'], query: '' });
    assert.equal(counts.todo, 2);
    assert.equal(counts.done, 0);
    // query narrows further
    const counts2 = computeStatusCounts(tasks, wbt, { agentIds: ['w-a'], query: 'task-1' });
    assert.equal(counts2.todo, 1);
  });
});

describe('computeAgentCounts', () => {
  it('counts unassigned and per-workerId under statuses + query', () => {
    const tasks = [
      task({ id: 'TASK-1', status: 'todo' }),
      task({ id: 'TASK-2', status: 'done' }),
      task({ id: 'TASK-3', status: 'todo' }),
    ];
    const wbt = new Map<string, WorkerRunMeta[]>([
      ['TASK-1', [worker({ workerId: 'w-a', taskId: 'TASK-1' })]],
      ['TASK-2', [worker({ workerId: 'w-a', taskId: 'TASK-2' })]],
    ]);
    // TASK-3 has no links -> unassigned
    const all = computeAgentCounts(tasks, wbt, { statuses: [], query: '' });
    assert.equal(all.unassigned, 1);
    assert.equal(all.byWorkerId['w-a'], 2);

    // status filter to 'todo' only: TASK-2 (done) excluded -> w-a count drops to 1
    const todoOnly = computeAgentCounts(tasks, wbt, { statuses: ['todo'], query: '' });
    assert.equal(todoOnly.unassigned, 1);
    assert.equal(todoOnly.byWorkerId['w-a'], 1);
  });
});

describe('listFilterableAgents', () => {
  it('keeps workers with linked tasks or currently selected, sorted by recency desc', () => {
    const workers = [
      worker({ workerId: 'w-old', taskId: 'TASK-1', updatedAt: '2026-01-01T00:00:00Z' }),
      worker({ workerId: 'w-new', taskId: 'TASK-2', updatedAt: '2026-01-05T00:00:00Z' }),
      worker({ workerId: 'w-orphan', taskId: 'TASK-9', updatedAt: '2026-01-09T00:00:00Z' }),
      worker({ workerId: 'w-selected', taskId: 'TASK-8', updatedAt: '2026-01-02T00:00:00Z' }),
    ];
    const totals = { 'w-old': 1, 'w-new': 2 };
    const out = listFilterableAgents(workers, totals, ['w-selected']);
    // w-orphan excluded (no tasks, not selected); w-selected included via selection
    assert.deepEqual(
      out.map((w) => w.workerId),
      ['w-new', 'w-selected', 'w-old']
    );
  });
});

describe('filterAndSortTasks - sorting', () => {
  const base = '2026-01-01T00:00:00.000Z';
  const tasks = [
    task({ id: 'TASK-3', updatedAt: '2026-01-03T00:00:00Z', createdAt: '2026-01-01T00:00:00Z' }),
    task({ id: 'TASK-1', updatedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-03T00:00:00Z' }),
    task({ id: 'TASK-2', updatedAt: '2026-01-02T00:00:00Z', createdAt: '2026-01-02T00:00:00Z' }),
  ];

  it('updatedAt desc = newest first', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ sortField: 'updatedAt', sortDirection: 'desc' }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-3', 'TASK-2', 'TASK-1']);
  });

  it('updatedAt asc = oldest first', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ sortField: 'updatedAt', sortDirection: 'asc' }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-1', 'TASK-2', 'TASK-3']);
  });

  it('createdAt desc sorts by creation time', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ sortField: 'createdAt', sortDirection: 'desc' }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-1', 'TASK-2', 'TASK-3']);
  });

  it('createdAt asc sorts by creation time ascending', () => {
    const out = filterAndSortTasks(tasks, emptyWorkersByTask(), state({ sortField: 'createdAt', sortDirection: 'asc' }));
    assert.deepEqual(out.map((t) => t.id), ['TASK-3', 'TASK-2', 'TASK-1']);
  });

  it('same timestamp falls back to TASK-N numeric order deterministically', () => {
    const tied = [
      task({ id: 'TASK-10', updatedAt: base }),
      task({ id: 'TASK-2', updatedAt: base }),
      task({ id: 'TASK-1', updatedAt: base }),
    ];
    const desc = filterAndSortTasks(tied, emptyWorkersByTask(), state({ sortDirection: 'desc' }));
    const asc = filterAndSortTasks(tied, emptyWorkersByTask(), state({ sortDirection: 'asc' }));
    // identical timestamps -> deterministic numeric id order regardless of direction
    assert.deepEqual(desc.map((t) => t.id), ['TASK-1', 'TASK-2', 'TASK-10']);
    assert.deepEqual(asc.map((t) => t.id), ['TASK-1', 'TASK-2', 'TASK-10']);
  });
});

describe('countActiveFilters', () => {
  it('sums statuses + agentIds lengths', () => {
    assert.equal(countActiveFilters({ statuses: [], agentIds: [] }), 0);
    assert.equal(countActiveFilters({ statuses: ['todo'], agentIds: [] }), 1);
    assert.equal(countActiveFilters({ statuses: ['todo', 'done'], agentIds: ['w-1'] }), 3);
    assert.equal(countActiveFilters({ statuses: [], agentIds: [UNASSIGNED_AGENT_ID, 'w-2'] }), 2);
  });
});
