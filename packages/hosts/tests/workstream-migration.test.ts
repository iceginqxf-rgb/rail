import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { migrateWorkspaceToMultiStream } from '../../core/server/migration.js';
import { WorkstreamStore } from '../../core/server/storage.js';
import {
  DEFAULT_STREAM_ID,
  readWorkspaceManifest,
} from '../../core/server/workstreams.js';

function makeDir(prefix: string): string {
  const base = path.resolve(import.meta.dirname, '.tmp');
  fs.mkdirSync(base, { recursive: true });
  return fs.realpathSync(fs.mkdtempSync(path.join(base, prefix)));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

function initRepo(dir: string, remote?: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  if (remote) git(dir, 'remote', 'add', 'origin', remote);
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

function writeLegacyTask(root: string, id: string, task: Record<string, unknown>, planTitle = id): void {
  const dir = path.join(root, '.workstream', 'tasks', id);
  writeJson(path.join(dir, 'task.json'), {
    id,
    taskSource: 'github_project',
    title: `Task ${id}`,
    notes: '',
    status: 'todo',
    stage: null,
    fields: {},
    links: [{ document: { path: `tasks/${id}/plan.md`, label: 'plan.md' } }],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...task,
  });
  fs.writeFileSync(path.join(dir, 'plan.md'), `# ${planTitle}: ${String(task.title ?? id)}\n\nPlan body.\n`);
}

function legacyFixture(prefix: string) {
  const base = makeDir(prefix);
  const root = path.join(base, 'workspace');
  fs.mkdirSync(root);
  initRepo(root, 'git@github.com:acme/legacy.git');
  const dataDir = path.join(root, '.workstream');
  writeJson(path.join(dataDir, 'state.json'), {
    active: true,
    initialized: true,
    title: 'Legacy Project',
    workspaceRoot: root,
    workstreamDir: dataDir,
    taskSource: 'github_project',
    githubProject: { enabled: true, owner: 'acme', repo: 'legacy', projectId: 'PVT_1', projectNumber: 1 },
    rail: { enabled: true, projectId: 'PVT_OLD' },
    orchestratorHost: 'antigravity',
    createdAt: '2023-12-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  return { base, root, dataDir };
}

describe('multi-stream migration', () => {
  it('backs up, cleans Projects v2 fields, renumbers tasks and updates every reference', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    writeLegacyTask(root, 'TASK-1', {
      title: 'Morning', status: 'done', createdAt: '2024-01-02T00:00:00.000Z', parentTaskId: 'TASK-2',
      projectItemId: 'PVTI_1', githubStatusOptionId: 'OPT_1', githubStatusPending: true,
      githubIssue: {
        owner: 'acme', repo: 'legacy', number: 42, url: 'https://github.com/acme/legacy/issues/42',
        nodeId: 'I_node', projectItemId: 'PVTI_1', lastSyncedAt: '2024-01-01T00:00:00.000Z',
      },
      links: [
        { pr_url: 'https://github.com/other/repo/pull/9', repo: 'other/repo' },
        { document: { path: 'tasks/TASK-1/plan.md', label: 'plan.md' } },
        { document: { path: path.join(dataDir, 'tasks', 'TASK-1', 'plan.md'), label: 'absolute plan' } },
        { experiment: { path: path.join(dataDir, 'tasks', 'TASK-1', 'notes.txt'), label: 'notes' } },
        { issue: { owner: 'other', repo: 'repo', number: 3, url: 'https://github.com/other/repo/issues/3' } },
      ],
    });
    writeLegacyTask(root, 'TASK-5', {
      title: 'Evening', status: 'in_progress', stage: 'gh:PVT_1:OPT_X',
      createdAt: '2024-01-01T00:00:00.000Z', projectItemId: 'PVTI_5', githubStatusOptionId: 'OPT_5',
    });
    writeLegacyTask(root, 'TASK-2', {
      title: 'Middle', status: 'in_progress', stage: 'gh:PVT_1:OPT_Y',
      createdAt: '2024-01-01T00:00:00.000Z', projectItemId: 'PVTI_2', githubStatusOptionId: 'OPT_2',
    });

    writeJson(path.join(dataDir, 'runs', 'wrk_1', 'meta.json'), {
      workerId: 'wrk_1', taskId: 'TASK-5', taskSource: 'github_project', latestActivity: 'Working TASK-5',
      handoffPath: path.join(dataDir, 'handoffs', 'wrk_1.json'),
      worktreePath: path.join(dataDir, 'worktrees', 'wrk_1'),
      createdAt: '2024-01-03T00:00:00.000Z', updatedAt: '2024-01-03T00:00:00.000Z',
    });
    writeJson(path.join(dataDir, 'handoffs', 'wrk_1.json'), {
      workerId: 'wrk_1', taskId: 'TASK-1', timestamp: '2024-01-03T00:00:00.000Z',
      successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'Finished the requested work for TASK-1 with verified tests and docs.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [],
        salientSummary: 'Completed TASK-1',
      },
    });
    writeJson(path.join(dataDir, 'pending-questions.json'), [{
      id: 'q1', owner: 'wrk_1', taskId: 'TASK-2', status: 'pending',
      questions: [{ header: 'Review', question: 'Ship TASK-2?', context: 'Context for TASK-2', options: ['Yes', 'No'] }],
      createdAt: '2024-01-03T00:00:00.000Z',
    }]);
    writeJson(path.join(dataDir, 'attention-requests.json'), [{
      id: 'att1', note: 'Review TASK-5 plan', target: 'document://tasks/TASK-5/plan.md',
      resolvedPath: path.join(dataDir, 'tasks', 'TASK-5', 'plan.md'),
      taskId: 'TASK-5', dismissed: false, createdAt: '2024-01-03T00:00:00.000Z',
    }]);
    fs.writeFileSync(path.join(dataDir, 'threads.jsonl'), JSON.stringify({
      id: 'p1', threadId: 't1', author: 'orchestrator', text: 'TASK-5 is blocked on TASK-1',
      taskIds: ['TASK-1', 'TASK-5'],
      attachments: ['tasks/TASK-5/plan.md', path.join(dataDir, 'tasks', 'TASK-5', 'plan.md')],
      createdAt: '2024-01-03T00:00:00.000Z',
    }) + '\n');
    writeJson(path.join(dataDir, 'ledger', 'progress.json'), {
      progressEstimate: 50, current: 'TASK-1 done; waiting for TASK-2',
      history: [{ ts: '2024-01-03T00:00:00.000Z', text: 'Started TASK-5' }],
      updatedAt: '2024-01-03T00:00:00.000Z',
    });
    writeJson(path.join(dataDir, 'ledger.json'), {
      progressEstimate: 40, current: 'Legacy ledger TASK-1',
      history: [{ ts: '2024-01-02T00:00:00.000Z', text: 'Legacy TASK-2' }],
      updatedAt: '2024-01-02T00:00:00.000Z',
    });
    fs.mkdirSync(path.join(dataDir, 'worktrees', 'keep'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'worktrees', 'keep', 'marker'), 'worktree');
    fs.mkdirSync(path.join(dataDir, 'backups', 'old-backup'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'backups', 'old-backup', 'marker'), 'old');

    const result = migrateWorkspaceToMultiStream(root, { streamName: 'Legacy Stream' });
    assert.equal(result.success, true);
    assert.equal(result.alreadyMigrated, false);
    assert.equal(result.dryRun, false);
    assert.equal(result.streamId, DEFAULT_STREAM_ID);
    assert.ok(result.backupDir);
    assert.match(path.basename(result.backupDir), /^pre-v2-single-mode-\d{8}-\d{6}/);
    assert.equal(fs.existsSync(path.join(result.backupDir, 'state.json')), true);
    assert.equal(fs.existsSync(path.join(result.backupDir, 'tasks', 'TASK-1', 'task.json')), true);
    assert.equal(fs.existsSync(path.join(result.backupDir, 'worktrees')), false);
    assert.equal(fs.existsSync(path.join(result.backupDir, 'backups')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'worktrees', 'keep', 'marker')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups', 'old-backup', 'marker')), true);

    assert.deepEqual(result.taskMapping, [
      { from: 'TASK-2', to: 'TASK-1' },
      { from: 'TASK-5', to: 'TASK-2' },
      { from: 'TASK-1', to: 'TASK-3' },
    ]);
    const manifest = readWorkspaceManifest(root);
    assert.ok(manifest);
    assert.equal(manifest.schemaVersion, 2);
    assert.equal(manifest.activeWorkstreamId, DEFAULT_STREAM_ID);
    assert.equal(manifest.streams.length, 1);
    assert.equal(manifest.streams[0].name, 'Legacy Stream');
    assert.deepEqual(manifest.repos.map(repo => repo.id), ['legacy']);
    assert.equal(manifest.repos[0].github?.owner, 'acme');
    assert.equal(manifest.repos[0].github?.repo, 'legacy');
    assert.equal(fs.existsSync(path.join(dataDir, 'state.json')), false);
    assert.equal(fs.statSync(path.join(result.backupDir, 'state.json')).mode & 0o222, 0);
    assert.equal(fs.statSync(path.join(result.backupDir, 'tasks', 'TASK-1', 'task.json')).mode & 0o222, 0);
    assert.equal(git(root, 'rev-parse', '--git-path', 'info/exclude').includes('exclude'), true);
    assert.match(fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf8'), /^\.workstream\/$/m);

    const streamDir = result.streamDir;
    assert.equal(streamDir, path.join(dataDir, 'streams', DEFAULT_STREAM_ID));
    const state = JSON.parse(fs.readFileSync(path.join(streamDir, 'state.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(state.taskSource, 'native');
    assert.equal(state.githubProject, undefined);
    assert.equal(state.rail, undefined);
    assert.equal(state.workstreamDir, streamDir);

    const tasksDir = path.join(streamDir, 'tasks');
    assert.deepEqual(fs.readdirSync(tasksDir).sort(), ['TASK-1', 'TASK-2', 'TASK-3']);
    const readTask = (id: string) => JSON.parse(fs.readFileSync(path.join(tasksDir, id, 'task.json'), 'utf8')) as Record<string, any>;
    const first = readTask('TASK-1');
    assert.equal(first.title, 'Middle');
    assert.equal(first.id, 'TASK-1');
    assert.equal(first.taskSource, 'native');
    assert.equal(first.stage, 'in_progress');
    assert.equal(first.projectItemId, undefined);
    assert.equal(first.githubStatusOptionId, undefined);
    assert.equal(first.githubStatusPending, undefined);
    assert.match(fs.readFileSync(path.join(tasksDir, 'TASK-1', 'plan.md'), 'utf8'), /^# TASK-1: Middle/);

    const second = readTask('TASK-2');
    assert.equal(second.title, 'Evening');
    assert.equal(second.stage, 'in_progress');
    assert.deepEqual(second.links, [{ document: { path: 'tasks/TASK-2/plan.md', label: 'plan.md' } }]);
    assert.match(fs.readFileSync(path.join(tasksDir, 'TASK-2', 'plan.md'), 'utf8'), /^# TASK-2: Evening/);

    const third = readTask('TASK-3');
    assert.equal(third.title, 'Morning');
    assert.equal(third.parentTaskId, 'TASK-1');
    assert.deepEqual(third.githubIssue, {
      owner: 'acme', repo: 'legacy', number: 42, url: 'https://github.com/acme/legacy/issues/42',
    });
    assert.deepEqual(third.links, [
      { pr_url: 'https://github.com/other/repo/pull/9', repo: 'other/repo' },
      { document: { path: 'tasks/TASK-3/plan.md', label: 'plan.md' } },
      { document: { path: path.join(streamDir, 'tasks', 'TASK-3', 'plan.md'), label: 'absolute plan' } },
      { experiment: { path: path.join(streamDir, 'tasks', 'TASK-3', 'notes.txt'), label: 'notes' } },
      { issue: { owner: 'other', repo: 'repo', number: 3, url: 'https://github.com/other/repo/issues/3' } },
    ]);
    assert.match(fs.readFileSync(path.join(tasksDir, 'TASK-3', 'plan.md'), 'utf8'), /^# TASK-3: Morning/);

    const run = JSON.parse(fs.readFileSync(path.join(streamDir, 'runs', 'wrk_1', 'meta.json'), 'utf8')) as Record<string, any>;
    assert.equal(run.taskId, 'TASK-2');
    assert.equal(run.taskSource, 'native');
    assert.equal(run.latestActivity, 'Working TASK-5');
    assert.equal(run.handoffPath, path.join(streamDir, 'handoffs', 'wrk_1.json'));
    assert.equal(run.worktreePath, path.join(dataDir, 'worktrees', 'wrk_1'));

    const handoff = JSON.parse(fs.readFileSync(path.join(streamDir, 'handoffs', 'wrk_1.json'), 'utf8')) as Record<string, any>;
    assert.equal(handoff.taskId, 'TASK-3');
    assert.equal(handoff.handoff.salientSummary, 'Completed TASK-1');

    const questions = JSON.parse(fs.readFileSync(path.join(streamDir, 'pending-questions.json'), 'utf8')) as Array<Record<string, any>>;
    assert.equal(questions[0].taskId, 'TASK-1');
    assert.equal(questions[0].questions[0].question, 'Ship TASK-1?');
    assert.equal(questions[0].questions[0].context, 'Context for TASK-1');

    const attention = JSON.parse(fs.readFileSync(path.join(streamDir, 'attention-requests.json'), 'utf8')) as Array<Record<string, any>>;
    assert.equal(attention[0].taskId, 'TASK-2');
    assert.equal(attention[0].note, 'Review TASK-2 plan');
    assert.equal(attention[0].target, 'document://tasks/TASK-2/plan.md');
    assert.equal(attention[0].resolvedPath, path.join(streamDir, 'tasks', 'TASK-2', 'plan.md'));

    const thread = JSON.parse(fs.readFileSync(path.join(streamDir, 'threads.jsonl'), 'utf8').trim()) as Record<string, any>;
    assert.deepEqual(thread.taskIds, ['TASK-3', 'TASK-2']);
    assert.deepEqual(thread.attachments, [
      'tasks/TASK-2/plan.md',
      path.join(streamDir, 'tasks', 'TASK-2', 'plan.md'),
    ]);
    assert.equal(thread.text, 'TASK-2 is blocked on TASK-3');

    const ledger = JSON.parse(fs.readFileSync(path.join(streamDir, 'ledger', 'progress.json'), 'utf8')) as Record<string, any>;
    assert.equal(ledger.current, 'TASK-3 done; waiting for TASK-1');
    assert.equal(ledger.history[0].text, 'Started TASK-2');
    const legacyLedger = JSON.parse(fs.readFileSync(path.join(streamDir, 'ledger.json'), 'utf8')) as Record<string, any>;
    assert.equal(legacyLedger.current, 'Legacy ledger TASK-3');
    assert.equal(legacyLedger.history[0].text, 'Legacy TASK-1');

    const migratedStore = new WorkstreamStore({
      workspaceRoot: root,
      pluginDataDir: path.join(base, 'plugin-data'),
      workstreamId: DEFAULT_STREAM_ID,
    });
    const view = migratedStore.readActiveSourceView();
    assert.deepEqual(view.tasks.map((task) => task.id).sort(), ['TASK-1', 'TASK-2', 'TASK-3']);
    assert.deepEqual(view.workers.map((worker) => worker.workerId), ['wrk_1']);
    assert.equal(view.workers[0].taskSource, 'native');
    assert.equal(view.handoffs.wrk_1?.taskId, 'TASK-3');
    assert.deepEqual(view.pendingQuestions.map((question) => question.id), ['q1']);
    assert.equal(migratedStore.requireActiveWorker('wrk_1').taskSource, 'native');

    const backupsBefore = fs.readdirSync(path.join(dataDir, 'backups')).length;
    const again = migrateWorkspaceToMultiStream(root);
    assert.equal(again.alreadyMigrated, true);
    assert.equal(again.backupDir, null);
    assert.equal(fs.readdirSync(path.join(dataDir, 'backups')).length, backupsBefore);
  });

  it('supports dry runs without touching files and exposes a CLI', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-dry-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    writeLegacyTask(root, 'TASK-9', { title: 'Only', status: 'todo' });
    const before = fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-9', 'task.json'), 'utf8');
    const result = migrateWorkspaceToMultiStream(root, { dryRun: true, streamName: 'Preview' });
    assert.equal(result.dryRun, true);
    assert.equal(result.success, true);
    assert.equal(result.manifest?.streams[0].name, 'Preview');
    assert.deepEqual(result.taskMapping, [{ from: 'TASK-9', to: 'TASK-1' }]);
    assert.equal(fs.existsSync(path.join(dataDir, 'workstreams.json')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
    assert.equal(fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-9', 'task.json'), 'utf8'), before);

    const output = execFileSync(process.execPath, [
      '--import', import.meta.resolve('tsx'), path.resolve(import.meta.dirname, '../../core/server/migrate.ts'),
      '--dry-run', root,
    ], { encoding: 'utf8' });
    assert.match(output, /Dry run only/);
    assert.equal(fs.existsSync(path.join(dataDir, 'workstreams.json')), false);
  });

  it('restores the original flat data and removes new layout state after failure', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-rollback-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    writeLegacyTask(root, 'TASK-2', { title: 'Broken' });
    fs.writeFileSync(path.join(dataDir, 'tasks', 'TASK-2', 'task.json'), '{ malformed');
    const before = fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8');
    assert.throws(() => migrateWorkspaceToMultiStream(root), /unreadable task/i);
    assert.equal(fs.existsSync(path.join(dataDir, 'workstreams.json')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'streams')), false);
    assert.equal(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-2', 'task.json'), 'utf8'), '{ malformed');
    fs.accessSync(path.join(dataDir, 'state.json'), fs.constants.W_OK);
    const backupName = fs.readdirSync(path.join(dataDir, 'backups')).find(entry => entry.startsWith('pre-v2-single-mode-'));
    assert.ok(backupName);
    assert.equal(fs.statSync(path.join(dataDir, 'backups', backupName, 'state.json')).mode & 0o222, 0);
  });

  it('rolls back and restores writable flat data when a critical worker meta write fails', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-readonly-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    writeLegacyTask(root, 'TASK-1', { title: 'Readonly worker' });
    const metaFile = path.join(dataDir, 'runs', 'wrk_ro', 'meta.json');
    writeJson(metaFile, {
      workerId: 'wrk_ro', taskId: 'TASK-1', taskSource: 'github_project', status: 'completed',
      handoffPath: path.join(dataDir, 'handoffs', 'wrk_ro.json'),
      createdAt: '2024-01-03T00:00:00.000Z', updatedAt: '2024-01-03T00:00:00.000Z',
    });
    writeJson(path.join(dataDir, 'handoffs', 'wrk_ro.json'), {
      workerId: 'wrk_ro', taskId: 'TASK-1', timestamp: '2024-01-03T00:00:00.000Z',
      successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'Finished the requested work for TASK-1 with verified tests and docs.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [],
        salientSummary: 'Completed TASK-1',
      },
    });
    fs.chmodSync(metaFile, 0o444);
    const stateBefore = fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8');
    const taskBefore = fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-1', 'task.json'), 'utf8');
    const metaBefore = fs.readFileSync(metaFile, 'utf8');

    assert.throws(() => migrateWorkspaceToMultiStream(root));
    assert.equal(fs.existsSync(path.join(dataDir, 'workstreams.json')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'streams')), false);
    assert.equal(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'), stateBefore);
    assert.equal(fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-1', 'task.json'), 'utf8'), taskBefore);
    assert.equal(fs.readFileSync(metaFile, 'utf8'), metaBefore);
    fs.accessSync(metaFile, fs.constants.W_OK);
    const backupName = fs.readdirSync(path.join(dataDir, 'backups'))
      .find(entry => entry.startsWith('pre-v2-single-mode-'));
    assert.ok(backupName);
    assert.equal(fs.statSync(path.join(dataDir, 'backups', backupName, 'runs', 'wrk_ro', 'meta.json')).mode & 0o222, 0);
  });

  it('auto upgrade rewrites moved paths and watch-worker resolves the handoff', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-upgrade-paths-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const oldPlan = path.join(dataDir, 'tasks', 'TASK-1', 'plan.md');
    writeLegacyTask(root, 'TASK-1', {
      title: 'Auto worker',
      links: [
        { document: { path: oldPlan, label: 'plan.md' } },
        { experiment: { path: path.join(dataDir, 'tasks', 'TASK-1', 'notes.txt'), label: 'notes' } },
      ],
    });
    writeJson(path.join(dataDir, 'runs', 'wrk_auto', 'meta.json'), {
      workerId: 'wrk_auto', taskId: 'TASK-1', taskSource: 'github_project', status: 'completed',
      provider: 'codex', model: 'm', branchName: 'ws/wrk_auto', latestActivity: 'Done',
      handoffPath: path.join(dataDir, 'handoffs', 'wrk_auto.json'),
      createdAt: '2024-01-03T00:00:00.000Z', updatedAt: '2024-01-03T00:00:01.000Z',
      orchestratorNotified: false,
    });
    writeJson(path.join(dataDir, 'handoffs', 'wrk_auto.json'), {
      workerId: 'wrk_auto', taskId: 'TASK-1', timestamp: '2024-01-03T00:00:01.000Z',
      successState: 'success', returnToOrchestrator: true,
      handoff: {
        whatWasImplemented: 'Finished the requested work for TASK-1 with verified tests and docs.',
        whatWasLeftUndone: '', verification: { commandsRun: [] }, discoveredIssues: [],
        salientSummary: 'Auto upgrade done.',
      },
    });
    writeJson(path.join(dataDir, 'attention-requests.json'), [{
      id: 'att_auto', note: 'Review plan', target: oldPlan, resolvedPath: oldPlan,
      taskId: 'TASK-1', dismissed: false, createdAt: '2024-01-03T00:00:00.000Z',
    }]);
    fs.writeFileSync(path.join(dataDir, 'threads.jsonl'), JSON.stringify({
      id: 'p_auto', threadId: 't_auto', author: 'orchestrator', text: 'Plan ready',
      taskIds: ['TASK-1'], attachments: [oldPlan], createdAt: '2024-01-03T00:00:00.000Z',
    }) + '\n');

    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: path.join(base, 'plugin-data') });
    const created = store.createWorkstream({ name: 'Second' });
    assert.equal(created.created, true);
    const streamDir = path.join(dataDir, 'streams', DEFAULT_STREAM_ID);
    const movedPlan = path.join(streamDir, 'tasks', 'TASK-1', 'plan.md');
    const movedNotes = path.join(streamDir, 'tasks', 'TASK-1', 'notes.txt');
    const movedHandoff = path.join(streamDir, 'handoffs', 'wrk_auto.json');

    const task = JSON.parse(fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'task.json'), 'utf8')) as Record<string, any>;
    assert.deepEqual(task.links, [
      { document: { path: movedPlan, label: 'plan.md' } },
      { experiment: { path: movedNotes, label: 'notes' } },
    ]);
    const run = JSON.parse(fs.readFileSync(path.join(streamDir, 'runs', 'wrk_auto', 'meta.json'), 'utf8')) as Record<string, any>;
    assert.equal(run.handoffPath, movedHandoff);
    const attention = JSON.parse(fs.readFileSync(path.join(streamDir, 'attention-requests.json'), 'utf8')) as Array<Record<string, any>>;
    assert.equal(attention[0].resolvedPath, movedPlan);
    assert.equal(attention[0].target, movedPlan);
    const thread = JSON.parse(fs.readFileSync(path.join(streamDir, 'threads.jsonl'), 'utf8').trim()) as Record<string, any>;
    assert.deepEqual(thread.attachments, [movedPlan]);

    const script = path.resolve(import.meta.dirname, '../../core/scripts/watch-worker.mjs');
    const watched = spawnSync(process.execPath, [
      script, 'wrk_auto', '--workspace', root, '--interval-ms', '50', '--timeout-sec', '5',
    ], { encoding: 'utf8', timeout: 10000 });
    assert.equal(watched.status, 0, watched.stderr);
    assert.match(watched.stdout, new RegExp(`^HANDOFF_PATH=${movedHandoff.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  });

  it('refuses migration before any move or backup when a worker is running or pending', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-busy-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    writeLegacyTask(root, 'TASK-1', { title: 'Busy task' });
    const stateBefore = fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8');
    const taskBefore = fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-1', 'task.json'), 'utf8');
    const metaFile = path.join(dataDir, 'runs', 'wrk_busy', 'meta.json');
    for (const status of ['running', 'pending']) {
      writeJson(metaFile, {
        workerId: 'wrk_busy', taskId: 'TASK-1', taskSource: 'github_project', status,
      });
      assert.throws(() => migrateWorkspaceToMultiStream(root), /running or pending/i);
      assert.equal(fs.existsSync(path.join(dataDir, 'workstreams.json')), false);
      assert.equal(fs.existsSync(path.join(dataDir, 'streams')), false);
      assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
      assert.equal(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'), stateBefore);
      assert.equal(fs.readFileSync(path.join(dataDir, 'tasks', 'TASK-1', 'task.json'), 'utf8'), taskBefore);
    }
  });

  it('preserves existing MILE-N ids during layout upgrade and remains idempotent afterwards', (t) => {
    const { base, root, dataDir } = legacyFixture('ws-migrate-mile-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    writeLegacyTask(root, 'MILE-5', {
      title: 'Existing milestone',
      fields: { milestone: true, targetDate: '2026-09-01' },
      createdAt: '2024-01-01T00:00:00.000Z',
    });
    writeLegacyTask(root, 'TASK-7', {
      title: 'Existing child',
      parentTaskId: 'MILE-5',
      createdAt: '2024-01-02T00:00:00.000Z',
    });
    writeLegacyTask(root, 'TASK-9', {
      title: 'Standalone',
      createdAt: '2024-01-03T00:00:00.000Z',
    });
    writeJson(path.join(dataDir, 'runs', 'wrk_mile', 'meta.json'), {
      workerId: 'wrk_mile',
      taskId: 'MILE-5',
      taskSource: 'native',
      latestActivity: 'Working MILE-5',
      createdAt: '2024-01-03T00:00:00.000Z',
      updatedAt: '2024-01-03T00:00:01.000Z',
    });

    const result = migrateWorkspaceToMultiStream(root);
    assert.equal(result.success, true);
    assert.equal(result.alreadyMigrated, false);
    assert.deepEqual(result.taskMapping, [
      { from: 'TASK-7', to: 'TASK-1' },
      { from: 'TASK-9', to: 'TASK-2' },
    ]);
    const streamDir = path.join(dataDir, 'streams', DEFAULT_STREAM_ID);
    const milestone = JSON.parse(
      fs.readFileSync(path.join(streamDir, 'tasks', 'MILE-5', 'task.json'), 'utf8')
    ) as Record<string, any>;
    assert.equal(milestone.id, 'MILE-5');
    assert.equal(milestone.fields.milestone, true);
    assert.equal(milestone.fields.targetDate, '2026-09-01');
    assert.match(
      fs.readFileSync(path.join(streamDir, 'tasks', 'MILE-5', 'plan.md'), 'utf8'),
      /^# MILE-5:/
    );
    const child = JSON.parse(
      fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'task.json'), 'utf8')
    ) as Record<string, any>;
    assert.equal(child.parentTaskId, 'MILE-5');
    const standalone = JSON.parse(
      fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-2', 'task.json'), 'utf8')
    ) as Record<string, any>;
    assert.equal(standalone.id, 'TASK-2');
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-3')), false);
    const run = JSON.parse(
      fs.readFileSync(path.join(streamDir, 'runs', 'wrk_mile', 'meta.json'), 'utf8')
    ) as Record<string, any>;
    assert.equal(run.taskId, 'MILE-5');
    assert.equal(run.latestActivity, 'Working MILE-5');

    const backupsAfterFirst = fs.readdirSync(path.join(dataDir, 'backups')).sort();
    const again = migrateWorkspaceToMultiStream(root);
    assert.equal(again.success, true);
    assert.equal(again.alreadyMigrated, true);
    assert.deepEqual(again.taskMapping, []);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'backups')).sort(), backupsAfterFirst);
    const dryRunAgain = migrateWorkspaceToMultiStream(root, { dryRun: true });
    assert.equal(dryRunAgain.alreadyMigrated, true);
    assert.deepEqual(dryRunAgain.taskMapping, []);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(streamDir, 'tasks', 'MILE-5', 'task.json'), 'utf8')).id,
      'MILE-5'
    );
  });

  it('does not touch child repositories when the workspace parent is not a Git repository', (t) => {
    const base = makeDir('ws-migrate-multi-');
    const root = path.join(base, 'workspace');
    fs.mkdirSync(root);
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    initRepo(path.join(root, 'web'), 'git@github.com:acme/web.git');
    initRepo(path.join(root, 'api'), 'git@github.com:acme/api.git');
    const dataDir = path.join(root, '.workstream');
    writeJson(path.join(dataDir, 'state.json'), {
      active: true, initialized: true, title: 'Multi', workspaceRoot: root, workstreamDir: dataDir,
      taskSource: 'native', githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
      createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z',
    });
    const excludes = [path.join(root, 'web', '.git', 'info', 'exclude'), path.join(root, 'api', '.git', 'info', 'exclude')];
    const before = excludes.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const result = migrateWorkspaceToMultiStream(root);
    assert.equal(result.success, true);
    assert.equal(fs.existsSync(path.join(root, '.git')), false);
    assert.deepEqual(result.manifest?.repos.map(repo => repo.id), ['api', 'web']);
    excludes.forEach((file, index) => {
      const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
      assert.equal(after, before[index]);
      assert.doesNotMatch(after ?? '', /\.workstream/);
    });
  });
});
