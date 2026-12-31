import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { GitHubProjectSync, selectTasksNeedingPush } from '../../core/server/github/github-sync.js';
import { adoptIssueIds } from '../../core/server/renumber.js';
import { TaskRefSchema, TaskStatusSchema } from '../../core/server/schemas.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import type { WorkerRunMeta } from '../../core/server/types.js';
import { projectStatus, statusColumns, statusIndex, STANDARD_STATUSES } from '../../core/server/task-status.js';

it('indexes canonical, ambiguous, numeric and legacy options without guessing from names', () => {
  const names = ['QA', '10', '2', 'QA', 'constructor', '__proto__', 'Almost Done', 'Done', 'done',
    'in REVIEW ', 'Cancelled', 'Canceled', ' todo', 'TODO', '验收🚀'];
  const project = { projectId: 'P:1', statusFieldId: 'F', statusColumns: names.map((name, i) => ({ name, id: String(i) })) };
  const { byId, byKey, byName } = statusIndex(project);
  assert.deepEqual([...byKey.values()].map(c => c.label), names);
  assert.equal(byName.get('QA'), undefined);
  for (const [i, key] of byId) {
    const canonical = new Map([['7', 'done'], ['9', 'in_review'], ['11', 'canceled']]);
    assert.equal(key, canonical.get(i) ?? 'gh:P%3A1:' + i);
    assert.equal(byKey.get(key)?.optionId, i);
    assert.equal(TaskStatusSchema.parse(key), key);
  }
  const legacy = statusIndex({ projectId: 'P', statusOptions: { Cancelled: 'A', QA: 'B' } });
  assert.equal(legacy.byId.get('A'), 'canceled');
  assert.equal(legacy.byId.get('B'), 'gh:P:B');
  assert.equal(projectStatus('p:', 'a:/'), 'gh:p%3A:a%3A%2F');
  for (const bad of ['gh::', 'gh:a:b:c', 'gh:a:%', 'gh:P:%51', 'QA', '__proto__']) {
    assert.equal(TaskStatusSchema.safeParse(bad).success, false);
  }
  assert.deepEqual(statusColumns(null, []).map(c => c.key), STANDARD_STATUSES);
  assert.equal(statusColumns({ ...project, statusColumns: [] }, [{ status: 'done' }])[0].writable, false);
});

function item(id: string, optionId: string | null, repo = 'org/r', number = 1) {
  return {
    id, statusValue: optionId === null ? null : { optionId, name: 'Todo' }, // Intentionally misleading.
    content: { __typename: 'Issue', number, id: 'I' + id, title: 'Title', url: `https://github.com/${repo}/issues/${number}`,
      repository: { nameWithOwner: repo } },
  };
}

async function fixture(t: TestContext, mock: 'runGh' | 'runGhOnce' = 'runGh') {
  const root = mkdtempSync(join(tmpdir(), 'ws-board-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: join(root, 'data') });
  const sync = new GitHubProjectSync(store);
  const board = {
    id: 'P',
    options: ['Todo', 'Staging', 'QA', 'Blocked', 'Backlog', 'Done', 'Ready for Release'].map(name => ({ name, id: name[0] === 'B' ? name : name[0] })),
    nodes: [item('A', 'T')],
    incomplete: false,
    failView: false,
    onCreate: () => {},
    onAdd: () => {},
    afterAdd: () => {},
    loseAddResponse: false,
    onEdit: () => {},
  };
  const calls: string[][] = [];
  sync.detectRepo = async () => ({ owner: 'org', repo: 'r' });
  (sync as unknown as Record<typeof mock, (args: string[]) => Promise<string>>)[mock] = async args => {
    calls.push(args);
    const command = args.slice(0, 2).join(' ');
    if (args.some(arg => arg.includes('addSubIssue('))) return '{}';
    if (command === 'api graphql') {
      const query = args[3];
      assert.match(query, /statusField: field/);
      const pull = query.includes('items(first:');
      if (pull) assert.match(query, /statusValue:[\s\S]+optionId name/);
      const itemId = args.find(arg => arg.startsWith('itemId='))?.slice('itemId='.length);
      const selected = board.nodes.find(node => node.id === itemId);
      return JSON.stringify({ data: { item: selected && { ...selected, project: { id: board.id } }, user: { projectV2: {
        id: board.id, statusField: { id: 'F', options: board.options },
        items: pull ? { nodes: board.nodes, pageInfo: { hasNextPage: board.incomplete } } : undefined,
      } } } });
    }
    if (command === 'issue create') {
      board.onCreate();
      return 'https://github.com/org/r/issues/8';
    }
    if (command === 'issue view') {
      if (board.failView) throw new Error('network');
      return 'I8';
    }
    if (command === 'project item-add') {
      board.onAdd();
      const url = new URL(args[args.indexOf('--url') + 1]);
      const [, owner, repo, , number] = url.pathname.split('/');
      if (!board.nodes.some(n => n.id === 'added')) {
        board.nodes.push(item('added', null, `${owner}/${repo}`, Number(number)));
      }
      board.afterAdd();
      if (board.loseAddResponse) throw new Error('item-add timeout');
      return '{"id":"added"}';
    }
    if (command === 'project item-edit') {
      board.onEdit();
      const target = board.nodes.find(node => node.id === args[args.indexOf('--id') + 1]);
      assert.ok(target, 'editing a missing item');
      target.statusValue = { optionId: args[args.indexOf('--single-select-option-id') + 1], name: 'Todo' };
      return '';
    }
    throw new Error(command);
  };
  await sync.bindProject({ projectNumber: 1 });
  const edits = () => calls.filter(c => c[1] === 'item-edit');
  // The first item, or what was created here: a draft until its Issue, number 8, is open.
  const task = () => ['TASK-1', 'TASK-8', 'TASK-77', 'DRAFT-1', 'GH-org-new-3'].map(id => store.readTask(id)).find(found => found !== null)!;
  return { store, sync, board, calls, edits, task };
}

it('preserves option IDs on first pull, repeated transitions, metadata repairs and transfers', async t => {
  const { board, sync, store, edits, task } = await fixture(t);
  board.nodes.push(item('B', 'Q', 'org/other'));
  for (const [id, key] of [['T','todo'], ['Q','gh:P:Q'], ['Blocked','gh:P:Blocked'], [null,'gh:P:'],
    ['S','staging'], ['Backlog','backlog'], ['R','gh:P:R']] as const) {
    board.nodes[0] = item('A', id);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, key);
    assert.equal(task().githubStatusPending, false);
    assert.equal(store.listTasks().tasks.find(other => other.githubIssue?.repo === 'other')!.status, 'gh:P:Q');
    if (key !== 'todo') store.requestTaskReview(task().id);
    await sync.syncTask(store.updateTask(task().id, { notes: 'note' }));
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, key);
  }
  board.nodes[0] = item('A', 'Q', 'org/new', 3);
  await sync.syncAllTasks();
  assert.equal(task().githubIssue?.repo, 'new');
  assert.equal(task().githubIssue?.number, 3);
  const before = task().updatedAt;
  board.options.find(o => o.id === 'Q')!.name = 'Quality';
  board.options.reverse();
  await sync.syncAllTasks();
  assert.equal(store.listTasks().tasks.length, 2);
  assert.equal(task().updatedAt, before);
  assert.deepEqual(store.getState().githubProject.statusColumns, board.options);
  assert.deepEqual(edits(), []);
});

it('writes exactly the chosen IDs, serializes rapid moves, and preserves pending targets on deletion', async t => {
  const { sync, store, board, edits, task } = await fixture(t);
  await sync.syncAllTasks();
  store.updateTask(task().id, { status: 'gh:P:Q' });
  await sync.syncAllTasks();
  assert.deepEqual(edits(), [['project', 'item-edit', '--project-id', 'P', '--id', 'A', '--field-id', 'F', '--single-select-option-id', 'Q']]);
  assert.equal(task().githubStatusPending, false);
  let later: Promise<unknown> | undefined;
  board.onEdit = () => {
    board.onEdit = () => {};
    later = sync.syncTask(store.updateTask(task().id, { status: 'done' }));
  };
  await sync.syncTask(store.updateTask(task().id, { status: 'gh:P:Blocked' }));
  await later;
  assert.deepEqual(edits().map(c => c.at(-1)), ['Q', 'Blocked', 'D']);
  assert.equal(task().githubStatusPending, false);
  store.updateTask(task().id, { status: 'staging' });
  board.options.find(o => o.id === 'S')!.id = 'replacement';
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusPending, true);
  assert.equal(edits().length, 3);
  board.nodes[0] = item('A', 'replacement');
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusOptionId, 'S');
  store.updateTask(task().id, { status: 'staging' }); // Explicitly accept the new option.
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().githubStatusPending, false);
  assert.equal(edits().length, 3);
});

it('keeps cached columns and pauses writes on partial pages, unreadable items or unresolved IDs', async t => {
  const { store, sync, board, edits } = await fixture(t);
  store.createTask({ title: 'Title', status: 'staging' });
  const cached = store.getState().githubProject.statusColumns;
  board.options.reverse();
  board.incomplete = true;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  board.incomplete = false;
  board.nodes = [item('A', 'invalid')];
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  Object.assign(board.nodes[0], { statusValue: null, content: null });
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.deepEqual(store.getState().githubProject.statusColumns, cached);
  assert.deepEqual(edits(), []);
});

it('does not recreate an Issue on retry or add a foreign custom column to a new board', async t => {
  const { store, sync, board, calls, task } = await fixture(t);
  board.failView = true;
  await assert.rejects(sync.syncTask(store.createTask({ title: 'Title', status: 'gh:P:Q' })), /network/);
  board.failView = false;
  await sync.syncTask(task());
  assert.equal(calls.filter(c => c[1] === 'create').length, 1);
  board.id = 'P2';
  board.nodes = [];
  await sync.bindProject({ projectNumber: 2 });
  calls.length = 0;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().status, 'gh:P:Q');
  assert.equal(store.getStatusColumns().at(-1)?.writable, false);
  assert.equal(calls.some(c => c[0] === 'project'), false);
  board.nodes.push(item('B', 'S', 'org/r', 8));
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'staging');
});

it('never claims a foreign [TASK-N] or writes its custom status, even with the same issue number', async t => {
  const { board, sync, store, edits, task } = await fixture(t);
  store.createTask({ title: 'Local' });
  const foreign = item('foreign', 'Q', 'org/other', 8);
  foreign.content.title = '[DRAFT-1] Foreign';
  board.nodes = [foreign];

  for (let round = 0; round < 2; round++) {
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(foreign.statusValue?.optionId, 'Q');
    assert.equal(task().githubIssue?.repo, 'r');
    assert.equal(task().githubIssue?.number, 8);
    assert.equal(store.listTasks().tasks.length, 2);
    const imported = store.requireActiveTask('GH-org-other-8');
    assert.equal(imported.githubIssue?.projectItemId, 'foreign');
    assert.equal(imported.status, 'gh:P:Q');
  }
  assert.deepEqual(edits().map(args => args[args.indexOf('--id') + 1]), ['added']);
});

it('imports a same-repository prefix collision separately without moving the existing QA item', async t => {
  const { board, sync, store, task, edits } = await fixture(t);
  store.createTask({ title: 'Unrelated new task' });
  const remote = item('existing', 'Q', 'org/r', 77);
  remote.content.title = '[TASK-1] Existing remote';
  board.nodes = [remote];

  for (let round = 0; round < 2; round++) {
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(remote.statusValue?.optionId, 'Q');
    assert.equal(task().githubIssue?.number, 8);
    assert.equal(task().status, 'todo');
    assert.equal(store.listTasks().tasks.length, 2);
    const imported = store.requireActiveTask('TASK-77');
    assert.equal(imported.githubIssue?.number, 77);
    assert.equal(imported.title, 'Existing remote');
    assert.equal(imported.status, 'gh:P:Q');
  }
  assert.deepEqual(edits().map(c => c[c.indexOf('--id') + 1]), ['added']);
});

it('adopts the board status on a matching marker and title even for a new pending task', async t => {
  const { board, sync, store, task, edits, calls } = await fixture(t);
  store.createTask({ title: 'Existing remote' });
  board.nodes = [item('existing', 'Q', 'org/r', 77)];
  board.nodes[0].content.title = 'Existing remote';
  Object.assign(board.nodes[0].content, { body: 'Notes\n\n<!-- harness-workstream:task DRAFT-1 -->' });
  for (let round = 0; round < 2; round++) {
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().githubIssue?.number, 77);
    assert.equal(task().status, 'gh:P:Q');
    assert.equal(task().githubStatusOptionId, 'Q');
    assert.equal(task().githubStatusPending, false);
    assert.equal(store.listTasks().tasks.length, 1);
  }
  assert.deepEqual(edits(), []);
  assert.equal(calls.some(c => c[1] === 'create'), false);
});

it('sends addSubIssue on a parent-only update without writing Status, even for an unset child', async t => {
  const { board, sync, store, calls } = await fixture(t);
  board.nodes.push(item('child', null, 'org/r', 2));
  await sync.syncAllTasks();
  calls.length = 0;
  const child = store.updateTask('TASK-2', { parentTaskId: 'TASK-1' });
  assert.equal(child.githubStatusPending, false);
  const linked = await sync.syncTask(child);
  assert.equal(linked.status, 'gh:P:');
  assert.equal(linked.githubStatusPending, false);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].some(arg => arg.includes('addSubIssue(')));
  assert.ok(calls[0].includes('parentId=IA'));
  assert.ok(calls[0].includes('subId=Ichild'));
});

async function legacyIssue(t: TestContext, status: 'todo' | 'done', newer: boolean, itemLinked: boolean) {
  const context = await fixture(t, 'runGhOnce');
  const { sync, store, task } = context;
  await sync.syncAllTasks();
  const legacy = task();
  legacy.status = status;
  legacy.githubIssue!.lastSyncedAt = '2025-01-02T00:00:00Z';
  legacy.updatedAt = newer ? '2025-01-03T00:00:00Z' : '2025-01-01T00:00:00Z';
  if (!itemLinked) delete legacy.githubIssue!.projectItemId;
  delete legacy.githubStatusPending;
  delete legacy.githubStatusOptionId;
  writeFileSync(store.taskJsonPath(legacy.id), JSON.stringify(legacy));
  return { ...context, legacy };
}

it('freezes the pre-edit legacy timestamp so a notes edit cannot overwrite remote Done', async t => {
  const { board, store, sync, task, edits } = await legacyIssue(t, 'todo', false, true);
  board.nodes = [item('A', 'D')];
  const edited = store.updateTask(task().id, { notes: 'local notes' });
  assert.ok(edited.updatedAt > edited.githubIssue!.lastSyncedAt!);
  await sync.syncTask(edited);
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.deepEqual(edits(), []);
  assert.equal(edited.githubStatusPending, false);
  assert.equal(task().status, 'done');
  assert.equal(task().githubStatusOptionId, 'D');
  assert.equal(task().notes, 'local notes');
});

for (const remote of ['T', 'Q']) {
  it(`preserves a pre-existing legacy change across notes edits without guessing about option ${remote}`, async t => {
    const { board, store, sync, task, edits } = await legacyIssue(t, 'done', true, true);
    board.nodes = [item('A', remote)];
    const edited = store.updateTask(task().id, { notes: 'local notes' });
    assert.equal(edited.githubStatusPending, true);
    assert.equal(edited.githubStatusOptionId, 'D');
    await sync.syncTask(edited);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, remote === 'T' ? 'done' : 'gh:P:Q');
    assert.deepEqual(edits().map(c => c.at(-1)), remote === 'T' ? ['D'] : []);
    assert.equal(task().githubStatusPending, false);
  });
}

for (const hasItem of [true, false]) {
  it(`checks the board before syncing an older Issue-only task after a notes edit (item present: ${hasItem})`, async t => {
    const { board, sync, store, task, calls, edits } = await legacyIssue(t, 'done', false, false);
    board.nodes = hasItem ? [item('A', 'Q')] : [];
    const edited = store.updateTask(task().id, { notes: 'local notes' });
    assert.equal(edited.githubStatusPending, false);
    await sync.syncTask(edited);
    assert.equal(calls.some(c => c[1] === 'item-add'), false);
    const first = await sync.syncAllTasks();
    assert.deepEqual(first.errors, []);
    assert.equal(first.pushed, hasItem ? 0 : 1);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, hasItem ? 'gh:P:Q' : 'done');
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().githubStatusInferred, undefined);
    assert.deepEqual(edits().map(c => c.at(-1)), hasItem ? [] : ['D']);
  });
}

for (const explicit of [false, true]) {
  it(`distinguishes a default Todo from a selected Todo during item-add (explicit: ${explicit})`, async t => {
    const { board, sync, store, task, edits } = await fixture(t, 'runGhOnce');
    board.nodes = [];
    board.afterAdd = () => { board.nodes[0] = item('added', 'Blocked', 'org/r', 8); };
    await sync.syncTask(store.createTask({ title: 'Title', status: explicit ? 'todo' : undefined }));
    assert.equal(board.nodes[0].statusValue?.optionId, explicit ? 'T' : 'Blocked');
    assert.equal(task().status, explicit ? 'todo' : 'gh:P:Blocked');
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().githubStatusRestore, undefined);
    assert.deepEqual(edits().map(c => c.at(-1)), explicit ? ['T'] : []);
  });
}

for (const timeout of [false, true]) {
  it(`keeps concurrent Blocked on an Issue-only legacy task after a notes edit (item-add timeout: ${timeout})`, async t => {
    const { board, sync, store, task, calls, edits } = await legacyIssue(t, 'todo', false, false);
    board.nodes = [];
    const edited = store.updateTask(task().id, { notes: 'metadata only' });
    assert.equal(edited.githubStatusPending, false);
    await sync.syncTask(edited);
    const attempts: typeof edited[] = [];
    board.onAdd = () => { attempts.push(task()); };
    board.afterAdd = () => {
      board.afterAdd = () => {};
      board.nodes[0] = item('added', 'Blocked');
      if (timeout) throw new Error('item-add timeout');
    };

    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(board.nodes[0].statusValue?.optionId, 'Blocked');
    assert.equal(task().status, 'gh:P:Blocked');
    assert.equal(task().githubStatusOptionId, 'Blocked');
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().githubStatusRestore, undefined);
    assert.equal(task().notes, edited.notes);
    assert.equal(attempts.length, timeout ? 2 : 1);
    for (const saved of attempts) {
      assert.equal(saved.githubStatusPending, true);
      assert.equal(saved.githubStatusRestore, true);
      assert.equal(saved.githubStatusOptionId, 'T');
    }
    assert.equal(calls.filter(c => c.includes('itemId=added')).length, 1);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.deepEqual(edits(), []);
  });
}

for (const failFirst of [false, true]) {
  it(`pins legacy Issue-only Done before item-add and keeps it after ${failFirst ? 'retry' : 'two syncs'}`, async t => {
    const { board, sync, task, legacy, calls, edits } = await legacyIssue(t, 'done', true, false);
    board.nodes = [];
    const snapshots: typeof legacy[] = [];
    board.onAdd = () => { snapshots.push(task()); };
    if (failFirst) board.onEdit = () => { throw new Error('network'); };
    const first = await sync.syncAllTasks();
    assert.deepEqual(snapshots, [{ ...legacy, githubStatusPending: true, githubStatusRestore: true, githubStatusOptionId: 'D' }]);
    assert.equal(first.pushed, failFirst ? 0 : 1);
    assert.equal(task().githubIssue?.projectItemId, 'added');
    assert.equal(task().githubStatusPending, failFirst);
    assert.equal(task().githubStatusOptionId, 'D');
    assert.equal(task().status, 'done');
    assert.equal(board.nodes.at(0)?.statusValue?.optionId, failFirst ? undefined : 'D');
    if (failFirst) {
      assert.deepEqual(first.errors, [{ taskId: legacy.id, error: 'network' }]);
      board.onEdit = () => {};
      const retry = await sync.syncAllTasks();
      assert.deepEqual(retry.errors, []);
      assert.equal(retry.pushed, 1);
    } else {
      assert.deepEqual(first.errors, []);
    }
    const next = await sync.syncAllTasks();
    assert.deepEqual(next.errors, []);
    assert.equal(next.pushed, 0);
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().status, 'done');
    assert.equal(board.nodes.at(0)?.statusValue?.optionId, 'D');
    assert.equal(calls.some(c => c[1] === 'create'), false);
    assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
    assert.deepEqual(edits().map(c => c.at(-1)), failFirst ? ['D', 'D', 'D', 'D'] : ['D']);
  });
}

async function unlinkedLegacyDone(t: TestContext) {
  const context = await fixture(t);
  const { board, store } = context;
  board.nodes = [];
  const legacy = store.createTask({ title: 'Title', status: 'done' });
  delete legacy.githubStatusPending;
  delete legacy.githubStatusOptionId;
  writeFileSync(store.taskJsonPath(legacy.id), JSON.stringify(legacy));
  return { ...context, legacy };
}

it('pins legacy Done before Issue creation and keeps it through the next pull', async t => {
  const { board, sync, task, legacy, edits } = await unlinkedLegacyDone(t);
  const snapshots: typeof legacy[] = [];
  board.onCreate = () => { snapshots.push(task()); };
  const first = await sync.syncAllTasks();
  assert.deepEqual(first.errors, []);
  assert.equal(first.pushed, 1);
  assert.deepEqual(snapshots, [{ ...legacy, githubStatusPending: true, githubStatusRestore: true, githubStatusOptionId: 'D' }]);
  assert.deepEqual(edits(), [['project', 'item-edit', '--project-id', 'P', '--id', 'added', '--field-id', 'F', '--single-select-option-id', 'D']]);
  assert.equal(board.nodes[0].statusValue?.optionId, 'D');
  assert.equal(task().githubStatusPending, false);
  const second = await sync.syncAllTasks();
  assert.deepEqual(second.errors, []);
  assert.equal(second.pushed, 0);
  assert.equal(edits().length, 1);
  assert.equal(task().status, 'done');
  assert.equal(task().githubStatusOptionId, 'D');
});

it('retries the first legacy Done edit on the existing item without importing unset', async t => {
  const { board, sync, task, calls, edits } = await unlinkedLegacyDone(t);
  board.onEdit = () => { throw new Error('network'); };
  const first = await sync.syncAllTasks();
  assert.equal(first.pushed, 0);
  assert.deepEqual(first.errors, [{ taskId: 'DRAFT-1', error: 'network' }]);
  assert.equal(task().githubIssue?.projectItemId, 'added');
  assert.equal(task().githubStatusPending, true);
  assert.equal(task().githubStatusOptionId, 'D');
  assert.equal(task().status, 'done');
  assert.equal(board.nodes.at(0)?.statusValue, null);
  board.onEdit = () => {};
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().githubStatusPending, false);
  assert.equal(board.nodes[0].statusValue?.optionId, 'D');
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'done');
  assert.equal(calls.filter(c => c[1] === 'create').length, 1);
  assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
  // Three failed attempts followed by one successful write on the next pull.
  assert.deepEqual(edits().map(c => c.at(-1)), ['D', 'D', 'D', 'D']);
});

it('never migrates unlinked Done to a replacement option or across boards', async t => {
  const { board, sync, task, calls, edits } = await unlinkedLegacyDone(t);
  board.options.find(o => o.id === 'D')!.id = 'D2';
  for (let round = 0; round < 2; round++) {
    assert.equal((await sync.syncAllTasks()).errors.length, 1);
    assert.equal(task().githubStatusOptionId, 'D');
    assert.equal(task().githubStatusPending, true);
    assert.equal(calls.some(c => c[1] === 'create'), false);
  }
  board.id = 'P2';
  await sync.bindProject({ projectNumber: 2 });
  assert.equal(task().githubStatusPending, false);
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(board.nodes[0].statusValue, null);
  assert.deepEqual(edits(), []);
});

it('restores Done once on the replacement item and keeps it on the next pull', async t => {
  const { board, sync, calls, edits, task } = await fixture(t);
  board.nodes = [item('old', 'D')];
  await sync.syncAllTasks();
  assert.equal(task().githubStatusPending, false);
  board.nodes = [];
  for (let round = 0; round < 2; round++) {
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().githubIssue?.projectItemId, 'added');
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().status, 'done');
    assert.equal(board.nodes[0].statusValue?.optionId, 'D');
  }
  assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
  assert.deepEqual(edits(), [['project', 'item-edit', '--project-id', 'P', '--id', 'added', '--field-id', 'F', '--single-select-option-id', 'D']]);
});

it('retries a failed same-board restore without re-adding or accepting the temporary unset value', async t => {
  const { board, sync, calls, task } = await fixture(t);
  board.nodes = [item('old', 'Q')];
  await sync.syncAllTasks();
  board.nodes = [];
  board.onEdit = () => { throw new Error('network'); };
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusPending, true);
  assert.equal(task().githubIssue?.projectItemId, 'added');
  board.onEdit = () => {};
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().status, 'gh:P:Q');
  assert.equal(board.nodes[0].statusValue?.optionId, 'Q');
});

for (const scenario of ['lost add response', 'edit reset', 'already set on add'] as const) {
  it(`never overwrites Blocked during automatic recovery with real gh retries: ${scenario}`, async t => {
    const { board, sync, task, calls, edits } = await fixture(t, 'runGhOnce');
    board.nodes = [item('old', 'Q')];
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    board.nodes = [];
    board.afterAdd = () => {
      board.afterAdd = () => {};
      if (scenario === 'edit reset') return;
      board.nodes[0] = item('added', 'Blocked');
      if (scenario === 'lost add response') throw new Error('timeout');
    };
    board.onEdit = () => {
      board.onEdit = () => {};
      if (scenario !== 'edit reset') return;
      board.nodes[0] = item('added', 'Blocked');
      throw new Error('read ECONNRESET');
    };

    const result = await sync.syncAllTasks();
    assert.deepEqual(result.errors, []);
    assert.equal(board.nodes[0].statusValue?.optionId, 'Blocked');
    assert.equal(task().status, 'gh:P:Blocked');
    assert.equal(task().githubStatusOptionId, 'Blocked');
    assert.equal(task().githubIssue?.projectItemId, 'added');
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().githubStatusRestore, undefined);
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(calls.filter(c => c[1] === 'item-add').length, scenario === 'lost add response' ? 2 : 1);
    assert.equal(calls.filter(c => c.includes('itemId=added')).length, scenario === 'edit reset' ? 2 : 1);
    // Only the failed attempt while Status was still empty is allowed.
    assert.equal(edits().length, scenario === 'edit reset' ? 1 : 0);
  });
}

it('rechecks an empty item before retrying an automatic restore after ECONNRESET', async t => {
  const { board, sync, task, calls } = await fixture(t, 'runGhOnce');
  board.nodes = [item('old', 'Q')];
  await sync.syncAllTasks();
  board.nodes = [];
  board.onEdit = () => {
    board.onEdit = () => {};
    throw new Error('ECONNRESET');
  };
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.deepEqual(calls.filter(c => c.includes('itemId=added') || c[1] === 'item-edit').map(c => c[1]),
    ['graphql', 'item-edit', 'graphql', 'item-edit']);
  assert.equal(board.nodes[0].statusValue?.optionId, 'Q');
  assert.equal(task().githubStatusPending, false);
});

it('does not treat a status with a missing option ID as empty during automatic recovery', async t => {
  const { board, sync, task, edits } = await fixture(t, 'runGhOnce');
  board.nodes = [item('old', 'Q')];
  await sync.syncAllTasks();
  board.nodes = [];
  board.afterAdd = () => { Object.assign(board.nodes[0], { statusValue: { name: 'Blocked' } }); };
  const result = await sync.syncAllTasks();
  assert.match(result.errors[0].error, /Missing GitHub Status option ID/);
  assert.equal(task().githubStatusPending, true);
  assert.equal(task().githubStatusOptionId, 'Q');
  assert.deepEqual(edits(), []);
});

it('leaves a new local choice pending when an automatic restore is interrupted', async t => {
  const { board, sync, store, task, edits } = await fixture(t, 'runGhOnce');
  board.nodes = [item('old', 'Q')];
  await sync.syncAllTasks();
  board.nodes = [];
  board.onEdit = () => {
    board.onEdit = () => {};
    board.nodes[0] = item('added', 'Blocked');
    store.updateTask(task().id, { status: 'done' });
    throw new Error('ECONNRESET');
  };
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'done');
  assert.equal(task().githubStatusPending, true);
  assert.equal(task().githubStatusRestore, undefined);
  assert.equal(board.nodes[0].statusValue?.optionId, 'Blocked');
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(board.nodes[0].statusValue?.optionId, 'D');
  assert.equal(task().githubStatusPending, false);
  assert.deepEqual(edits().map(c => c.at(-1)), ['Q', 'D']);
});

async function lostRestoreResponse(t: TestContext) {
  const context = await fixture(t);
  const { board, sync, task, edits } = context;
  board.nodes = [item('old', 'Q')];
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  const original = task();
  const beforeAdd: typeof original[] = [];
  board.nodes = [];
  board.onAdd = () => { beforeAdd.push(task()); };
  board.loseAddResponse = true;
  const first = await sync.syncAllTasks();
  assert.deepEqual(first.errors, [{ taskId: original.id, error: 'item-add timeout' }]);
  assert.equal(first.pushed, 0);
  assert.equal(board.nodes[0].statusValue, null);
  assert.deepEqual(edits(), []);
  for (const saved of [beforeAdd[0], task()]) {
    assert.equal(saved.githubStatusPending, true);
    assert.equal(saved.githubStatusOptionId, 'Q');
    assert.equal(saved.status, 'gh:P:Q');
    assert.equal(saved.updatedAt, original.updatedAt);
  }
  board.loseAddResponse = false;
  return context;
}

it('repairs the temporary unset status after a lost item-add response exactly once', async t => {
  const { board, sync, task, calls, edits } = await lostRestoreResponse(t);
  const retry = await sync.syncAllTasks();
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.pushed, 1);
  assert.equal(task().githubIssue?.projectItemId, 'added');
  assert.equal(task().status, 'gh:P:Q');
  assert.equal(task().githubStatusOptionId, 'Q');
  assert.equal(task().githubStatusPending, false);
  assert.equal(board.nodes[0].statusValue?.optionId, 'Q');
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
  assert.deepEqual(edits(), [['project', 'item-edit', '--project-id', 'P', '--id', 'added', '--field-id', 'F', '--single-select-option-id', 'Q']]);
});

for (const [optionId, status] of [['Q', 'gh:P:Q'], ['Blocked', 'gh:P:Blocked'], ['D', 'done']] as const) {
  it(`accepts nonempty ${optionId} after an item-add timeout without overwriting it`, async t => {
    const { board, sync, task, store, calls, edits } = await lostRestoreResponse(t);
    board.nodes[0] = item('added', optionId);
    await sync.syncTask(store.updateTask(task().id, { notes: 'metadata only' }));
    for (let round = 0; round < 2; round++) {
      assert.deepEqual((await sync.syncAllTasks()).errors, []);
      assert.equal(task().githubIssue?.projectItemId, 'added');
      assert.equal(task().status, status);
      assert.equal(task().githubStatusOptionId, optionId);
      assert.equal(task().githubStatusPending, false);
    }
    assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
    assert.deepEqual(edits(), []);
  });
}

it('keeps the restore across an incomplete pull and honors a subsequent explicit local choice', async t => {
  const { board, sync, task, store, calls, edits } = await lostRestoreResponse(t);
  board.incomplete = true;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  assert.equal(task().githubStatusPending, true);
  assert.equal(task().githubStatusOptionId, 'Q');
  assert.deepEqual(edits(), []);
  board.incomplete = false;
  board.nodes[0] = item('added', 'Blocked');
  store.updateTask(task().id, { status: 'done' });
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().status, 'done');
  assert.equal(board.nodes[0].statusValue?.optionId, 'D');
  assert.deepEqual(edits().map(c => c.at(-1)), ['D']);
  assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
});

it('does not turn a pending local edit into an automatic restore on item-add timeout', async t => {
  const { board, sync, task, store, edits } = await fixture(t);
  await sync.syncAllTasks();
  store.updateTask(task().id, { status: 'gh:P:Q' });
  board.nodes = [];
  board.loseAddResponse = true;
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  board.nodes[0] = item('added', 'D');
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'gh:P:Q');
  assert.equal(task().githubStatusPending, false);
  assert.deepEqual(edits().map(c => c.at(-1)), ['Q']);
});

it('drops a timed-out restore on board switch even if the new board has the same option IDs', async t => {
  const { board, sync, task, edits } = await lostRestoreResponse(t);
  board.id = 'P2';
  board.nodes = [item('other', null)];
  await sync.bindProject({ projectNumber: 2 });
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().githubStatusRestore, undefined);
  assert.equal(task().githubStatusOptionId, undefined);
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'gh:P2:');
  assert.deepEqual(edits(), []);
});

it('does not restore a deleted option by name or carry Done over to a different board', async t => {
  const { board, sync, edits, store, task } = await fixture(t);
  board.nodes = [item('old', 'D')];
  await sync.syncAllTasks();
  // Records written before the fix cleared their option ID on successful sync.
  const legacy = task();
  assert.equal(legacy.githubStatusOptionId, 'D');
  delete legacy.githubStatusOptionId;
  writeFileSync(store.taskJsonPath(legacy.id), JSON.stringify(legacy));
  board.nodes = [];
  board.options.find(o => o.id === 'D')!.id = 'replacement';
  for (let round = 0; round < 2; round++) {
    assert.equal((await sync.syncAllTasks()).errors.length, 1);
    assert.equal(task().status, 'done');
    assert.equal(task().githubStatusOptionId, 'D');
    assert.equal(task().updatedAt, legacy.updatedAt);
    assert.deepEqual(board.nodes, []);
  }
  board.id = 'P2';
  await sync.bindProject({ projectNumber: 2 });
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().githubIssue?.projectItemId, 'added');
  assert.deepEqual(edits(), []);
});

for (const immediate of [false, true]) {
  it(`restores a missing item to replacement Done only after explicit reselection (${immediate ? 'immediate' : 'full'} sync)`, async t => {
    const { board, sync, store, task, calls, edits } = await fixture(t);
    board.nodes = [item('old', 'D')];
    await sync.syncAllTasks();
    board.nodes = [];
    board.options.find(o => o.id === 'D')!.id = 'D2';
    assert.equal((await sync.syncAllTasks()).errors.length, 1);
    store.updateTask(task().id, { notes: 'ordinary edit' });
    assert.equal((await sync.syncAllTasks()).errors.length, 1);
    assert.equal(task().githubStatusOptionId, 'D');
    assert.equal(task().githubStatusPending, false);
    assert.equal(board.nodes.length, 0);
    assert.deepEqual(edits(), []);

    const selected = store.updateTask(task().id, { status: 'done' });
    assert.equal(selected.githubStatusOptionId, 'D2');
    assert.equal(selected.githubStatusPending, true);
    if (immediate) await sync.syncTask(selected);
    else assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().githubStatusPending, false);
    assert.equal(task().githubStatusOptionId, 'D2');
    assert.equal(task().githubIssue?.projectItemId, 'added');
    assert.equal(board.nodes.at(0)?.statusValue?.optionId, 'D2');
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.equal(task().status, 'done');
    assert.equal(calls.filter(c => c[1] === 'item-add').length, 1);
    assert.deepEqual(edits().map(c => c.at(-1)), ['D2']);
    assert.equal(store.updateTask(task().id, { status: 'done' }).githubStatusPending, false);
  });
}

it('checks the full board before restoring a stale item and reuses a re-added Issue', async t => {
  const { board, sync, store, task, calls, edits } = await fixture(t);
  board.nodes = [item('old', 'D')];
  await sync.syncAllTasks();
  board.nodes = [];
  board.options.find(o => o.id === 'D')!.id = 'D2';
  assert.equal((await sync.syncAllTasks()).errors.length, 1);
  const selected = store.updateTask(task().id, { status: 'done' });
  board.incomplete = true;
  await assert.rejects(sync.syncTask(selected), /Incomplete/);
  assert.equal(task().githubStatusPending, true);
  board.incomplete = false;
  board.nodes = [item('re-added', 'D2')];
  await sync.syncTask(task());
  assert.equal(task().githubIssue?.projectItemId, 're-added');
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().githubStatusOptionId, 'D2');
  assert.deepEqual(edits(), []);
  assert.equal(calls.some(c => c[1] === 'item-add'), false);
});

for (const linked of [true, false]) {
  it(`keeps the legacy target pinned when Done is replaced (${linked ? 'item ID' : 'Issue link only'})`, async t => {
    const { board, sync, store, task, edits, legacy } = await legacyIssue(t, 'done', true, linked);
    board.options.find(o => o.id === 'D')!.id = 'D2';

    for (let round = 0; round < 2; round++) {
      const result = await sync.syncAllTasks();
      assert.equal(task().githubStatusOptionId, 'D');
      assert.equal(task().githubStatusPending, true);
      assert.equal(task().updatedAt, legacy.updatedAt);
      assert.equal(result.errors.length, 1);
      assert.equal(board.nodes[0].statusValue?.optionId, 'T');
      assert.deepEqual(edits(), []);
    }

    store.updateTask(legacy.id, { status: 'done' });
    assert.deepEqual((await sync.syncAllTasks()).errors, []);
    assert.deepEqual(edits().map(args => args.at(-1)), ['D2']);
    assert.equal(task().githubStatusOptionId, 'D2');
    assert.equal(task().githubStatusPending, false);
  });
}

for (const [from, to, before, after] of [
  ['QA', 'Staging', 'gh:P:Q', 'staging'],
  ['Staging', 'QA', 'staging', 'gh:P:Q'],
] as const) {
  it(`acknowledges a pending ${from} → ${to} rename by ID without editing the remote item`, async t => {
    const { board, sync, store, task, calls } = await fixture(t);
    board.options = [{ id: 'T', name: 'Todo' }, { id: 'Q', name: from }];
    await sync.syncAllTasks();
    const pending = store.updateTask(task().id, { status: before });
    board.options[1].name = to;
    board.nodes[0] = item('A', 'Q');
    const directory = { ...store.getState().githubProject, statusColumns: board.options };
    for (let round = 0; round < 2; round++) {
      const result = await sync.syncAllTasks();
      assert.deepEqual(result.errors, []);
      assert.equal(task().status, after);
      assert.equal(task().githubStatusOptionId, 'Q');
      assert.equal(task().githubStatusPending, false);
      assert.equal(task().updatedAt, pending.updatedAt);
    }
    assert.deepEqual(selectTasksNeedingPush([pending], [
      { itemId: 'A', repo: 'org/r', number: 1, title: 'Title', statusOptionId: 'Q' },
    ], directory), []);
    assert.deepEqual(calls.filter(c => c[0] === 'project'), []);
  });
}

it('pushes a renamed option by its original ID when the item still has a different status', async t => {
  const { board, sync, store, task, edits } = await fixture(t);
  await sync.syncAllTasks();
  store.updateTask(task().id, { status: 'staging' });
  board.options.find(o => o.id === 'S')!.name = 'Acceptance';
  board.options.push({ id: 'S2', name: 'Staging' });
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.equal(task().status, 'gh:P:S');
  assert.equal(task().githubStatusOptionId, 'S');
  assert.equal(task().githubStatusPending, false);
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.deepEqual(edits().map(args => args.at(-1)), ['S']);
});

it('re-resolves renamed targets on immediate sync and skips an already matching item', async t => {
  const { board, sync, store, task, edits, calls } = await fixture(t);
  board.nodes.push(item('parent', 'T', 'org/r', 2));
  await sync.syncAllTasks();
  await sync.syncTask(store.updateTask(task().id, { parentTaskId: 'TASK-2' }));
  calls.length = 0;
  const pending = store.updateTask(task().id, { status: 'gh:P:Q' });
  board.options = [{ id: 'T', name: 'Todo' }, { id: 'Q', name: 'Staging' }];
  board.nodes[0] = item('A', 'Q');
  await sync.syncTask(pending);
  assert.equal(task().status, 'staging');
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().githubStatusOptionId, 'Q');
  assert.deepEqual(edits(), []);
  assert.ok(!calls.some(args => args.some(arg => arg.includes('addSubIssue('))));

  store.updateTask(task().id, { status: 'todo' });
  board.options[0].name = 'Waiting';
  await sync.syncTask(task());
  assert.equal(task().status, 'gh:P:T');
  assert.equal(task().githubStatusPending, false);
  assert.equal(task().githubStatusOptionId, 'T');
  assert.deepEqual(edits().map(args => args.at(-1)), ['T']);
});

it('numbers a task on the board by its Issue, whatever its title says', async t => {
  const { board, sync, store } = await fixture(t);
  const native = store.createTask({ title: 'Native', taskSource: 'native' });
  const titled = (id: string, number: number, title: string) => {
    const node = item(id, 'T', 'org/r', number);
    node.content.title = title;
    return node;
  };
  board.nodes = [titled('A', 1, 'Plain'), titled('B', 2, '[TASK-3] Second'), titled('C', 3, '[TASK-3] Third')];
  assert.deepEqual((await sync.syncAllTasks()).errors, []);
  assert.deepEqual(Object.fromEntries(store.listTasks().tasks.map(task => [task.title, task.id])),
    { Plain: 'GH-1', Second: 'TASK-2', Third: 'TASK-3' }, 'A native task keeps its number');
  assert.equal(native.id, 'TASK-1');
  assert.equal(store.taskLabel('GH-1'), 'TASK-1');
  assert.equal(store.resolveTaskId('TASK-1'), 'GH-1', 'The active source comes first');
  assert.equal((await sync.syncAllTasks()).pulledCreated, 0);
});

it('renumbers only structured references when an ID is also a status and GitHub owner', async t => {
  const { store } = await fixture(t);
  store.saveState({ githubProject: { ...store.getState().githubProject, owner: 'todo', repo: 'repo' } });
  const issue = (number: number) => ({
    owner: 'todo', repo: 'repo', number, nodeId: 'GH-1', projectItemId: 'todo',
    url: `https://github.com/todo/repo/issues/${number}`,
  });
  const task = store.createTask({
    id: 'todo', title: 'todo', notes: 'GH-1 todo', importedIssue: issue(7),
    fields: { taskId: 'todo', path: 'tasks/todo/plan.md', tags: ['GH-1', 'todo'] },
    links: [
      { url: { url: issue(7).url, label: 'todo' } }, { pr_url: 'https://github.com/todo/repo/pull/1' },
      { document: { path: 'shared/tasks/todo/plan.md' } }, { document: { path: 'tasks/todo-notes' } },
      { experiment: { path: 'tasks/GH-1/todo/test', label: 'GH-1' } },
      { document: { path: 'tasks/todo' } },
    ],
  });
  store.createTask({ id: 'GH-1', parentTaskId: 'todo', title: 'GH-1', importedIssue: issue(1) });
  const plan = readFileSync(store.taskPlanPath('todo'), 'utf8');
  store.saveWorkerMeta({ workerId: 'wrk_a', taskId: 'todo', taskSource: 'github_project',
    title: 'todo GH-1', status: 'completed', latestActivity: issue(7).url } as WorkerRunMeta);
  const question = store.queueQuestions({ taskId: 'todo', owner: 'todo', questions: [
    { header: 'todo', context: issue(7).url, question: 'GH-1', options: ['todo', 'GH-1'] },
  ] });
  const attention = store.addAttentionItem({ taskId: 'GH-1', target: 'tasks/todo/plan.md', note: 'todo' });
  const post = store.postThreadUpdate({ text: 'todo GH-1', attachments: ['tasks/GH-1/plan.md', issue(7).url] });
  const handoff = { taskId: 'GH-1', workerId: 'todo', handoff: { salientSummary: 'todo GH-1' } };
  writeFileSync(join(store.handoffsDir, 'todo.json'), JSON.stringify(handoff));
  const state = { ...store.getState(), taskId: 'todo', title: 'GH-1 todo' };
  writeFileSync(store.statePath, JSON.stringify(state));

  assert.equal(adoptIssueIds(store), 2);
  assert.deepEqual(readdirSync(store.tasksDir).sort(), ['TASK-1', 'TASK-7']);
  const moved = store.requireActiveTask('TASK-7');
  assert.equal(moved.status, 'todo');
  assert.deepEqual(moved.githubIssue, issue(7));
  assert.deepEqual(moved, { ...task, id: 'TASK-7', links: [
    ...task.links.slice(0, 4), { experiment: { path: 'tasks/TASK-1/todo/test', label: 'GH-1' } },
    { document: { path: 'tasks/TASK-7' } }, { document: { path: 'tasks/TASK-7/plan.md', label: 'plan.md' } },
  ] });
  assert.equal(readFileSync(store.taskPlanPath('TASK-7'), 'utf8'), plan);
  const child = store.requireActiveTask('TASK-1');
  assert.deepEqual([child.id, child.parentTaskId, child.title], ['TASK-1', 'TASK-7', 'GH-1']);
  const worker = store.readWorkerMeta('wrk_a')!;
  assert.deepEqual([worker.taskId, worker.title, worker.latestActivity], ['TASK-7', 'todo GH-1', issue(7).url]);
  assert.deepEqual(store.listQuestionSets(), [{ ...question, taskId: 'TASK-7' }]);
  assert.deepEqual(store.listAttentionItems(), [{ ...attention, taskId: 'TASK-1', target: 'tasks/TASK-7/plan.md' }]);
  assert.deepEqual(store.listThreadPosts(1), [{ ...post, attachments: ['tasks/TASK-1/plan.md', issue(7).url] }]);
  assert.deepEqual(store.readHandoff('todo'), { ...handoff, taskId: 'TASK-1' });
  assert.deepEqual(JSON.parse(readFileSync(store.statePath, 'utf8')), { ...state, taskId: 'TASK-7' });
});

it('migrates GH and custom IDs with their records and references in one pass', async t => {
  const { store } = await fixture(t);
  const issue = (number: number) => ({ owner: 'org', repo: 'r', number, url: `https://github.com/org/r/issues/${number}` });
  store.createTask({ id: 'GH-1', title: 'Parent', importedIssue: issue(1) });
  store.createTask({ id: 'GH-old_repo-r-2', title: 'Child', importedIssue: issue(2), parentTaskId: 'GH-1' });
  store.createTask({ id: 'id', title: 'Leaf', importedIssue: issue(3), parentTaskId: 'GH-old_repo-r-2' });
  const post = store.postThreadUpdate({ text: 'GH-1\nGH-old_repo-r-2 id GH-10 GH-1-notes pre-GH-1' });
  const plans = ['GH-1', 'GH-old_repo-r-2', 'id'].map(id => readFileSync(store.taskPlanPath(id), 'utf8'));
  assert.equal(adoptIssueIds(store), 3);
  assert.deepEqual(readdirSync(store.tasksDir).sort(), ['TASK-1', 'TASK-2', 'TASK-3']);
  for (const number of [1, 2, 3]) {
    const id = `TASK-${number}`;
    const task = store.requireActiveTask(id);
    assert.equal(task.id, id);
    assert.equal(task.parentTaskId, number === 1 ? null : `TASK-${number - 1}`);
    assert.ok(task.links.some(link => 'document' in link && link.document.path === `tasks/${id}/plan.md`));
    assert.equal(readFileSync(store.taskPlanPath(id), 'utf8'), plans[number - 1]);
  }
  assert.equal(store.listThreadPosts(1)[0].text, post.text);
  assert.equal(adoptIssueIds(store), 0);
});

it('moves older local numbers and their structured references without rewriting prose', async t => {
  const { board, sync, store } = await fixture(t);
  board.nodes = [item('A', 'T', 'org/r', 2), item('B', 'T', 'org/r', 9)];
  // As an earlier version left it: TASK-1 is Issue 2, and TASK-2 is Issue 9.
  const issue = (number: number, projectItemId: string) => ({ owner: 'org', repo: 'r', number, projectItemId, url: `https://github.com/org/r/issues/${number}` });
  store.createTask({ id: 'TASK-1', title: 'Title', importedIssue: issue(2, 'A') });
  store.createTask({ id: 'TASK-2', title: 'Title', importedIssue: issue(9, 'B'), parentTaskId: 'TASK-1' });
  const post = store.postThreadUpdate({ text: 'See `TASK-1` and `TASK-2`, not TASK-1-notes.' });
  const plan = readFileSync(store.taskPlanPath('TASK-2'), 'utf8');
  const meta = { workerId: 'wrk_a', taskId: 'TASK-1', taskSource: 'github_project', title: 'Review TASK-1', status: 'running' } as WorkerRunMeta;
  store.saveWorkerMeta(meta);

  await sync.syncAllTasks();
  assert.ok(store.readTask('TASK-1'), 'Nothing moves while a worker runs');
  store.saveWorkerMeta({ ...meta, status: 'completed' });
  await sync.syncAllTasks();
  assert.deepEqual(store.listTasks().tasks.map(task => [task.id, task.githubIssue?.number, task.parentTaskId]).sort(),
    [['TASK-2', 2, null], ['TASK-9', 9, 'TASK-2']]);
  assert.equal(readFileSync(store.taskPlanPath('TASK-9'), 'utf8'), plan);
  assert.ok(store.readTask('TASK-2')!.links.some(link => 'document' in link && link.document.path === 'tasks/TASK-2/plan.md'));
  const [worker] = store.listAllWorkers();
  assert.deepEqual([worker.taskId, worker.title], ['TASK-2', meta.title]);
  const [thread] = store.listThreadPosts(1);
  assert.equal(thread.text, post.text);
  assert.deepEqual(thread.taskIds, ['TASK-2', 'TASK-9']);
  const [backup] = readdirSync(join(store.workstreamDir, 'renumbered'));
  assert.ok(readFileSync(join(store.workstreamDir, 'renumbered', backup, 'tasks/TASK-1/task.json'), 'utf8').includes('"TASK-1"'));
  await sync.syncAllTasks();
  assert.equal(readdirSync(join(store.workstreamDir, 'renumbered')).length, 1, 'Once is enough');
});

it('calls a task on the board by its Issue, and finds it by that name', async t => {
  const { board, sync, store } = await fixture(t);
  board.nodes = [item('A', 'T', 'org/r', 188), item('B', 'T', 'org/other', 188)];
  await sync.syncAllTasks();
  assert.deepEqual(store.listTasks().tasks.map(task => store.taskLabel(task.id)).sort(), ['TASK-188', 'org/other#188']);
  for (const ref of ['TASK-188', '#188', 'org/r#188', 'Org/R#188']) assert.equal(store.resolveTaskId(ref), 'TASK-188', ref);
  assert.equal(store.resolveTaskId('org/other#188'), 'GH-org-other-188');
  assert.throws(() => store.resolveTaskId('#7'), /No task for Issue #7/);

  const draft = store.createTask({ title: 'Not on GitHub yet' });
  assert.deepEqual([draft.id, store.taskLabel(draft.id)], ['DRAFT-1', 'DRAFT-1']);
  assert.equal((await sync.syncTask(draft)).id, 'TASK-8');
  assert.equal(store.resolveTaskId('DRAFT-1'), 'TASK-8', 'The conversation may still use the draft ID');
  assert.equal(store.createTask({ title: 'Next' }).id, 'DRAFT-2');
  assert.equal(TaskRefSchema.safeParse('188#').success, false);
  assert.equal(TaskRefSchema.safeParse('../x').success, false);
});

it('labels the Issue of a research task, and opens it even if that fails', async t => {
  const { store, sync, calls } = await fixture(t);
  const pushed = await sync.syncTask(store.createTask({ title: 'Which library?', fields: { research: true } }));
  assert.equal(pushed.id, 'TASK-8');
  assert.deepEqual(calls.filter(c => c.includes('调研')).map(c => c.slice(0, 2).join(' ')), ['label create', 'issue edit']);
});

it('leaves other Issues without the label', async t => {
  const { store, sync, calls } = await fixture(t);
  await sync.syncTask(store.createTask({ title: 'Build it' }));
  assert.equal(calls.some(c => c.includes('调研')), false);
});
