import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  migrateMilestonesToLocal,
  planMilestoneMigration,
} from '../../core/server/milestone-migration.js';
import { tokenReplacer } from '../../core/server/migration.js';
import { WorkstreamStore } from '../../core/server/storage.js';

const STORAGE_MODULE_URL = new URL('../../core/server/storage.ts', import.meta.url).href;
const MIGRATION_MODULE_URL = new URL('../../core/server/milestone-migration.ts', import.meta.url).href;

function makeDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function readJson<T = Record<string, any>>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

function spawnModuleScript(script: string) {
  const child = spawn(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', script],
    {
      cwd: path.resolve(import.meta.dirname, '..'),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.on('data', (chunk: string) => { stderr += chunk; });
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done };
}

async function waitForFile(file: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${path.basename(file)}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function waitForDone<T>(done: Promise<T>, timeoutMs = 10000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      done,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timed out waiting for child process')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function writeTask(
  streamDir: string,
  id: string,
  overrides: Record<string, unknown> = {},
  planTitle = id
): void {
  const dir = path.join(streamDir, 'tasks', id);
  const base = {
    id,
    taskSource: 'native',
    title: `Task ${id}`,
    notes: '',
    status: 'todo',
    stage: null,
    fields: {},
    links: [{ document: { path: `tasks/${id}/plan.md`, label: 'plan.md' } }],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
  writeJson(path.join(dir, 'task.json'), base);
  fs.writeFileSync(
    path.join(dir, 'plan.md'),
    `# ${planTitle}: Task ${id}\n\nPlan body mentions TASK-1 history.\n`,
    'utf8'
  );
}

function fixture(prefix = 'rail-mile-mig-') {
  const base = makeDir(prefix);
  const root = path.join(base, 'workspace');
  const dataDir = path.join(root, '.workstream');
  const streamDir = path.join(dataDir, 'streams', 'ws_default');
  fs.mkdirSync(streamDir, { recursive: true });
  writeJson(path.join(dataDir, 'workstreams.json'), {
    schemaVersion: 2,
    name: 'Migration test',
    repos: [],
    activeWorkstreamId: 'ws_default',
    streams: [{
      id: 'ws_default',
      name: 'Default',
      createdAt: '2024-01-01T00:00:00.000Z',
      updatedAt: '2024-01-01T00:00:00.000Z',
    }],
  });
  writeJson(path.join(streamDir, 'state.json'), {
    active: true,
    initialized: true,
    title: 'Migration test',
    workspaceRoot: root,
    workstreamDir: streamDir,
    taskSource: 'native',
    githubProject: { enabled: false, autoSyncOnTaskUpdate: true },
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });

  writeTask(streamDir, 'TASK-1', {
    title: 'Parent one',
    createdAt: '2024-01-01T00:00:00.000Z',
    links: [
      { document: { path: 'tasks/TASK-1/plan.md', label: 'plan.md' } },
      {
        document: {
          path: path.join(streamDir, 'tasks', 'TASK-1', 'plan.md'),
          label: 'absolute plan',
        },
      },
    ],
  });
  writeTask(streamDir, 'TASK-2', {
    title: 'Child of one',
    parentTaskId: 'TASK-1',
    createdAt: '2024-01-02T00:00:00.000Z',
  });
  writeTask(streamDir, 'TASK-3', {
    title: 'Second child',
    parentTaskId: 'TASK-1',
    createdAt: '2024-01-02T01:00:00.000Z',
  });
  writeTask(streamDir, 'TASK-4', { title: 'Standalone', createdAt: '2024-01-02T02:00:00.000Z' });
  writeTask(streamDir, 'TASK-5', {
    title: 'Explicit milestone',
    fields: { milestone: true, targetDate: '2026-05-01' },
    createdAt: '2024-01-03T00:00:00.000Z',
  });
  writeTask(streamDir, 'TASK-6', {
    title: 'Nested legacy parent',
    parentTaskId: 'TASK-5',
    createdAt: '2024-01-04T00:00:00.000Z',
  });
  writeTask(streamDir, 'TASK-7', {
    title: 'Nested child',
    parentTaskId: 'TASK-6',
    createdAt: '2024-01-05T00:00:00.000Z',
  });
  writeTask(streamDir, 'MILE-3', {
    title: 'Existing milestone',
    fields: { milestone: true },
    createdAt: '2024-02-01T00:00:00.000Z',
  });
  // Orphan plan-only directory and historical dangling reference must survive untouched.
  fs.mkdirSync(path.join(streamDir, 'tasks', 'TASK-77'), { recursive: true });
  fs.writeFileSync(
    path.join(streamDir, 'tasks', 'TASK-77', 'plan.md'),
    '# TASK-77: Orphan\n',
    'utf8'
  );

  writeJson(path.join(streamDir, 'runs', 'wrk_p', 'meta.json'), {
    workerId: 'wrk_p',
    taskId: 'TASK-1',
    title: 'Work TASK-1',
    latestActivity: 'Working TASK-1 and TASK-99',
    status: 'completed',
    handoffPath: path.join(streamDir, 'handoffs', 'wrk_p.json'),
    createdAt: '2024-01-06T00:00:00.000Z',
    updatedAt: '2024-01-06T00:00:00.000Z',
  });
  writeJson(path.join(streamDir, 'runs', 'wrk_c', 'meta.json'), {
    workerId: 'wrk_c',
    taskId: 'TASK-2',
    title: 'Child work',
    latestActivity: 'Working TASK-2',
    status: 'completed',
    createdAt: '2024-01-06T00:00:00.000Z',
    updatedAt: '2024-01-06T00:00:00.000Z',
  });
  writeJson(path.join(streamDir, 'handoffs', 'wrk_p.json'), {
    workerId: 'wrk_p',
    taskId: 'TASK-1',
    timestamp: '2024-01-06T00:00:00.000Z',
    successState: 'success',
    returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Finished TASK-1 and TASK-2 for TASK-99.',
      whatWasLeftUndone: '',
      verification: {
        commandsRun: [{
          command: 'rg TASK-1 shared/TASK-1/report.md',
          exitCode: 0,
          observation: 'example/TASK-1 and https://github.com/example/TASK-1/pull/1',
        }],
      },
      discoveredIssues: [],
      salientSummary: 'Completed TASK-1',
    },
  });
  writeJson(path.join(streamDir, 'handoffs', 'wrk_dangling.json'), {
    workerId: 'wrk_dangling',
    taskId: 'TASK-112',
    timestamp: '2024-01-06T00:00:00.000Z',
    successState: 'success',
    returnToOrchestrator: true,
    handoff: {
      whatWasImplemented: 'Historical dangling reference TASK-112 stays untouched.',
      whatWasLeftUndone: '',
      verification: { commandsRun: [] },
      discoveredIssues: [],
      salientSummary: 'Dangling TASK-112',
    },
  });
  writeJson(path.join(streamDir, 'pending-questions.json'), [{
    id: 'q1',
    owner: 'wrk_p',
    taskId: 'TASK-5',
    prUrls: ['https://github.com/example/TASK-1/pull/1'],
    status: 'pending',
    questions: [{
      header: 'Review TASK-5',
      question: 'Ship TASK-5 from example/TASK-1 after shared/TASK-5/report.md?',
      context: 'Context TASK-5 at https://github.com/example/TASK-1/pull/1',
      options: ['Yes', 'No'],
      mergeAction: { optionIndex: 0, repo: 'example/TASK-1', prNumbers: [1] },
    }],
    createdAt: '2024-01-06T00:00:00.000Z',
  }]);
  writeJson(path.join(streamDir, 'attention-requests.json'), [{
    id: 'att1',
    note: 'Review TASK-1 plan',
    target: 'document://tasks/TASK-1/plan.md',
    resolvedPath: path.join(streamDir, 'tasks', 'TASK-1', 'plan.md'),
    taskId: 'TASK-1',
    dismissed: false,
    createdAt: '2024-01-06T00:00:00.000Z',
  }]);
  fs.writeFileSync(path.join(streamDir, 'threads.jsonl'), JSON.stringify({
    id: 'p1',
    threadId: 't1',
    author: 'orchestrator',
    text: 'TASK-5 is blocked on TASK-1 and TASK-99',
    taskIds: ['TASK-1', 'TASK-5', 'TASK-99'],
    attachments: [
      'tasks/TASK-5/plan.md',
      path.join(streamDir, 'tasks', 'TASK-5', 'plan.md'),
    ],
    createdAt: '2024-01-06T00:00:00.000Z',
  }) + '\n');
  writeJson(path.join(streamDir, 'ledger', 'progress.json'), {
    progressEstimate: 50,
    current: 'TASK-1 done; waiting for TASK-5',
    history: [
      { ts: '2024-01-06T00:00:00.000Z', text: 'Started TASK-1 and TASK-2' },
      { ts: '2024-01-06T00:01:00.000Z', text: 'Legacy TASK-112 remains' },
    ],
    updatedAt: '2024-01-06T00:00:00.000Z',
  });
  return { base, root, dataDir, streamDir };
}

const EXPECTED_MAPPING = [
  { from: 'TASK-1', to: 'MILE-4' },
  { from: 'TASK-5', to: 'MILE-5' },
];

function addSiblingStream(root: string, dataDir: string, streamId = 'ws_other'): string {
  const manifestFile = path.join(dataDir, 'workstreams.json');
  const manifest = readJson<Record<string, any>>(manifestFile);
  manifest.streams.push({
    id: streamId,
    name: 'Sibling',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  writeJson(manifestFile, manifest);
  const dir = path.join(dataDir, 'streams', streamId);
  writeJson(path.join(dir, 'state.json'), {
    active: true,
    initialized: true,
    title: 'Sibling',
    workspaceRoot: root,
    workstreamDir: dir,
    taskSource: 'native',
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  writeJson(path.join(dir, 'tasks', 'TASK-90', 'task.json'), {
    id: 'TASK-90',
    taskSource: 'native',
    title: 'Sibling task',
    notes: '',
    status: 'todo',
    stage: null,
    fields: {},
    links: [],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
  });
  fs.writeFileSync(path.join(dir, 'sibling-marker.txt'), 'sibling-original', 'utf8');
  return dir;
}

describe('milestone migration', () => {
  it('plans only non-nested parent or explicit TASK-N tasks in createdAt order and dry-runs without writes', (t) => {
    const { base, root, dataDir, streamDir } = fixture('rail-mile-dry-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const plan = planMilestoneMigration(streamDir);
    assert.deepEqual(plan.taskMapping, EXPECTED_MAPPING);
    assert.match(plan.warnings.join('\n'), /TASK-6/);

    const before = fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'task.json'), 'utf8');
    const result = migrateMilestonesToLocal(root, { dryRun: true });
    assert.equal(result.success, true);
    assert.equal(result.alreadyMigrated, false);
    assert.equal(result.dryRun, true);
    assert.equal(result.backupDir, null);
    assert.equal(result.renumberBackupDir, null);
    assert.deepEqual(result.taskMapping, EXPECTED_MAPPING);
    assert.equal(result.migratedCount, 2);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'renumbered')), false);
    assert.equal(fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'task.json'), 'utf8'), before);

    const cli = spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('tsx'),
        path.resolve(import.meta.dirname, '../../core/server/migrate-milestones.ts'),
        '--dry-run',
        root,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(cli.status, 0, cli.stderr);
    assert.match(cli.stdout, /TASK-1/);
    assert.match(cli.stdout, /MILE-4/);
    assert.match(cli.stdout, /Dry run only/);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
  });

  it('refuses when the target stream or legacy flat runs contain running or pending workers', (t) => {
    const { base, root, dataDir, streamDir } = fixture('rail-mile-busy-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const siblingDir = addSiblingStream(root, dataDir);
    const taskFile = path.join(streamDir, 'tasks', 'TASK-5', 'task.json');
    const before = fs.readFileSync(taskFile, 'utf8');
    for (const status of ['running', 'pending'] as const) {
      const meta = path.join(streamDir, 'runs', 'wrk_busy', 'meta.json');
      writeJson(meta, { workerId: 'wrk_busy', taskId: 'TASK-5', status });
      assert.throws(() => migrateMilestonesToLocal(root), /running or pending/i);
      assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
      assert.equal(fs.existsSync(path.join(streamDir, 'renumbered')), false);
      assert.equal(fs.existsSync(path.join(streamDir, 'locks')), false);
      assert.equal(fs.readFileSync(taskFile, 'utf8'), before);
      assert.equal(fs.existsSync(path.join(siblingDir, 'tasks', 'TASK-90', 'task.json')), true);
      assert.equal(fs.readFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'utf8'), 'sibling-original');
      fs.rmSync(path.dirname(meta), { recursive: true, force: true });
    }
    // Legacy flat runs/ must also be checked for compatibility.
    const flatMeta = path.join(dataDir, 'runs', 'wrk_flat', 'meta.json');
    writeJson(flatMeta, { workerId: 'wrk_flat', taskId: 'TASK-1', status: 'pending' });
    assert.throws(() => migrateMilestonesToLocal(root), /running or pending/i);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'renumbered')), false);
    assert.equal(fs.readFileSync(taskFile, 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'utf8'), 'sibling-original');
  });

  it('rejects a worker that appears during backup without rolling back sibling stream data', (t) => {
    const { base, root, dataDir, streamDir } = fixture('rail-mile-busy-race-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const siblingDir = addSiblingStream(root, dataDir);
    const taskFile = path.join(streamDir, 'tasks', 'TASK-1', 'task.json');
    const before = fs.readFileSync(taskFile, 'utf8');
    const originalCpSync = fs.cpSync;
    let injected = false;
    fs.cpSync = ((src: fs.PathLike, dest: fs.PathLike, options?: fs.CopySyncOptions) => {
      originalCpSync(src as string, dest as string, options);
      const resolved = path.resolve(String(src));
      if (
        !injected &&
        (resolved === path.resolve(streamDir) || resolved === path.resolve(dataDir, 'streams'))
      ) {
        injected = true;
        writeJson(path.join(streamDir, 'runs', 'wrk_late', 'meta.json'), {
          workerId: 'wrk_late',
          taskId: 'TASK-5',
          status: 'running',
        });
        fs.writeFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'changed during backup', 'utf8');
      }
    }) as typeof fs.cpSync;
    try {
      assert.throws(() => migrateMilestonesToLocal(root), /running or pending/i);
    } finally {
      fs.cpSync = originalCpSync;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(taskFile, 'utf8'), before);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'MILE-4')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'renumbered')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'locks')), false);
    // The worker that started during backup and the sibling write must both survive.
    assert.equal(readJson(path.join(streamDir, 'runs', 'wrk_late', 'meta.json')).status, 'running');
    assert.equal(readJson(path.join(siblingDir, 'tasks', 'TASK-90', 'task.json')).id, 'TASK-90');
    assert.equal(fs.readFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'utf8'), 'changed during backup');
    const backupDir = fs.readdirSync(path.join(dataDir, 'backups'))
      .find((entry) => entry.startsWith('pre-milestone-migration-'));
    assert.ok(backupDir);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups', backupDir, 'streams', 'ws_default')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups', backupDir, 'streams', 'ws_other')), false);
  });

  it('migrates every structured and prose reference, keeps backups and leaves orphan/dangling history intact', (t) => {
    const { base, root, dataDir, streamDir } = fixture('rail-mile-run-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));
    const result = migrateMilestonesToLocal(root);
    assert.equal(result.success, true);
    assert.equal(result.alreadyMigrated, false);
    assert.equal(result.dryRun, false);
    assert.ok(result.backupDir);
    assert.match(path.basename(result.backupDir), /^pre-milestone-migration-\d{8}-\d{6}/);
    assert.deepEqual(result.taskMapping, EXPECTED_MAPPING);
    assert.equal(result.migratedCount, 2);
    assert.ok(result.renumberBackupDir);
    assert.equal(fs.existsSync(path.join(result.renumberBackupDir, 'ids.json')), true);
    assert.deepEqual(readJson(path.join(result.renumberBackupDir, 'ids.json')), {
      'TASK-1': 'MILE-4',
      'TASK-5': 'MILE-5',
    });
    assert.equal(fs.existsSync(path.join(result.renumberBackupDir, 'milestone-migration.json')), true);

    // Target-stream read-only backup has original pre-migration records.
    const backupTask = readJson(path.join(result.backupDir, 'streams', 'ws_default', 'tasks', 'TASK-1', 'task.json'));
    assert.deepEqual(backupTask.fields, {});
    assert.equal(
      fs.statSync(path.join(result.backupDir, 'streams', 'ws_default', 'tasks', 'TASK-1', 'task.json')).mode & 0o222,
      0
    );

    const tasksDir = path.join(streamDir, 'tasks');
    assert.equal(fs.existsSync(path.join(tasksDir, 'TASK-1')), false);
    assert.equal(fs.existsSync(path.join(tasksDir, 'TASK-5')), false);
    assert.equal(fs.existsSync(path.join(tasksDir, 'MILE-4', 'task.json')), true);
    assert.equal(fs.existsSync(path.join(tasksDir, 'MILE-5', 'task.json')), true);

    const milestone = readJson(path.join(tasksDir, 'MILE-4', 'task.json'));
    assert.equal(milestone.id, 'MILE-4');
    assert.equal(milestone.fields.milestone, true);
    assert.deepEqual(milestone.links, [
      { document: { path: 'tasks/MILE-4/plan.md', label: 'plan.md' } },
      {
        document: {
          path: path.join(streamDir, 'tasks', 'MILE-4', 'plan.md'),
          label: 'absolute plan',
        },
      },
    ]);
    assert.match(fs.readFileSync(path.join(tasksDir, 'MILE-4', 'plan.md'), 'utf8'), /^# MILE-4: Task TASK-1/);
    // Plan body prose is preserved, only the heading changes.
    assert.match(fs.readFileSync(path.join(tasksDir, 'MILE-4', 'plan.md'), 'utf8'), /TASK-1 history/);

    const explicit = readJson(path.join(tasksDir, 'MILE-5', 'task.json'));
    assert.equal(explicit.id, 'MILE-5');
    assert.equal(explicit.fields.milestone, true);
    assert.equal(explicit.fields.targetDate, '2026-05-01');

    const child = readJson(path.join(tasksDir, 'TASK-2', 'task.json'));
    assert.equal(child.id, 'TASK-2');
    assert.equal(child.parentTaskId, 'MILE-4');
    const child3 = readJson(path.join(tasksDir, 'TASK-3', 'task.json'));
    assert.equal(child3.parentTaskId, 'MILE-4');
    const nestedParent = readJson(path.join(tasksDir, 'TASK-6', 'task.json'));
    assert.equal(nestedParent.id, 'TASK-6');
    assert.equal(nestedParent.parentTaskId, 'MILE-5');
    assert.notEqual(nestedParent.fields.milestone, true);
    const nestedChild = readJson(path.join(tasksDir, 'TASK-7', 'task.json'));
    assert.equal(nestedChild.parentTaskId, 'TASK-6');
    const standalone = readJson(path.join(tasksDir, 'TASK-4', 'task.json'));
    assert.equal(standalone.id, 'TASK-4');
    const existing = readJson(path.join(tasksDir, 'MILE-3', 'task.json'));
    assert.equal(existing.id, 'MILE-3');

    // Orphan directory untouched.
    assert.equal(fs.readFileSync(path.join(tasksDir, 'TASK-77', 'plan.md'), 'utf8'), '# TASK-77: Orphan\n');

    const run = readJson(path.join(streamDir, 'runs', 'wrk_p', 'meta.json'));
    assert.equal(run.taskId, 'MILE-4');
    assert.equal(run.title, 'Work TASK-1');
    assert.equal(run.latestActivity, 'Working TASK-1 and TASK-99');
    assert.equal(run.taskSource, undefined);
    const childRun = readJson(path.join(streamDir, 'runs', 'wrk_c', 'meta.json'));
    assert.equal(childRun.taskId, 'TASK-2');
    assert.equal(childRun.latestActivity, 'Working TASK-2');

    const handoff = readJson(path.join(streamDir, 'handoffs', 'wrk_p.json'));
    assert.equal(handoff.taskId, 'MILE-4');
    assert.equal(handoff.handoff.whatWasImplemented, 'Finished TASK-1 and TASK-2 for TASK-99.');
    assert.equal(handoff.handoff.salientSummary, 'Completed TASK-1');
    assert.deepEqual(handoff.handoff.verification.commandsRun, [{
      command: 'rg TASK-1 shared/TASK-1/report.md',
      exitCode: 0,
      observation: 'example/TASK-1 and https://github.com/example/TASK-1/pull/1',
    }]);
    const dangling = readJson(path.join(streamDir, 'handoffs', 'wrk_dangling.json'));
    assert.equal(dangling.taskId, 'TASK-112');
    assert.match(dangling.handoff.whatWasImplemented, /TASK-112/);

    const questions = readJson(path.join(streamDir, 'pending-questions.json'));
    assert.equal(questions[0].taskId, 'MILE-5');
    assert.deepEqual(questions[0].prUrls, ['https://github.com/example/TASK-1/pull/1']);
    assert.equal(questions[0].questions[0].header, 'Review MILE-5');
    assert.equal(
      questions[0].questions[0].question,
      'Ship MILE-5 from example/TASK-1 after shared/TASK-5/report.md?'
    );
    assert.equal(
      questions[0].questions[0].context,
      'Context MILE-5 at https://github.com/example/TASK-1/pull/1'
    );
    assert.deepEqual(questions[0].questions[0].mergeAction, {
      optionIndex: 0,
      repo: 'example/TASK-1',
      prNumbers: [1],
    });

    const attention = readJson(path.join(streamDir, 'attention-requests.json'));
    assert.equal(attention[0].taskId, 'MILE-4');
    assert.equal(attention[0].note, 'Review MILE-4 plan');
    assert.equal(attention[0].target, 'document://tasks/MILE-4/plan.md');
    assert.equal(attention[0].resolvedPath, path.join(streamDir, 'tasks', 'MILE-4', 'plan.md'));

    const thread = JSON.parse(fs.readFileSync(path.join(streamDir, 'threads.jsonl'), 'utf8').trim());
    assert.equal(thread.text, 'MILE-5 is blocked on MILE-4 and TASK-99');
    assert.deepEqual(thread.taskIds, ['MILE-4', 'MILE-5', 'TASK-99']);
    assert.deepEqual(thread.attachments, [
      'tasks/MILE-5/plan.md',
      path.join(streamDir, 'tasks', 'MILE-5', 'plan.md'),
    ]);

    const ledger = readJson(path.join(streamDir, 'ledger', 'progress.json'));
    assert.equal(ledger.current, 'MILE-4 done; waiting for MILE-5');
    assert.equal(ledger.history[0].text, 'Started MILE-4 and TASK-2');
    assert.equal(ledger.history[1].text, 'Legacy TASK-112 remains');

    // Store can still load the migrated stream and resolve MILE-N ids.
    const store = new WorkstreamStore({
      workspaceRoot: root,
      pluginDataDir: path.join(base, 'plugin-data'),
    });
    assert.equal(store.resolveTaskId('MILE-4'), 'MILE-4');
    const listed = store.listTasks().tasks;
    assert.ok(listed.some((item) => item.id === 'MILE-4' && item.fields.milestone === true));
    assert.ok(listed.some((item) => item.id === 'MILE-3'));
    assert.equal(store.nextMilestoneId(), 'MILE-6');

    // Idempotent: a second run does not create backups or renumber snapshots.
    const backupsBefore = fs.readdirSync(path.join(dataDir, 'backups')).sort();
    const renumberedBefore = fs.readdirSync(path.join(streamDir, 'renumbered')).sort();
    const again = migrateMilestonesToLocal(root);
    assert.equal(again.success, true);
    assert.equal(again.alreadyMigrated, true);
    assert.equal(again.backupDir, null);
    assert.deepEqual(again.taskMapping, []);
    assert.equal(again.migratedCount, 0);
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'backups')).sort(), backupsBefore);
    assert.deepEqual(fs.readdirSync(path.join(streamDir, 'renumbered')).sort(), renumberedBefore);
  });

  it('migrates mixed-case legacy parent references across structured records and prose', (t) => {
    const { base, root, streamDir } = fixture('rail-mile-mixed-case-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const childFile = path.join(streamDir, 'tasks', 'TASK-2', 'task.json');
    const child = readJson(childFile);
    child.parentTaskId = 'task-1';
    child.links.push(
      { document: { path: 'tasks/task-1/plan.md', label: 'relative lower' } },
      {
        document: {
          path: path.join(streamDir, 'tasks', 'task-1', 'plan.md'),
          label: 'absolute lower',
        },
      }
    );
    writeJson(childFile, child);
    const thirdChildFile = path.join(streamDir, 'tasks', 'TASK-3', 'task.json');
    const thirdChild = readJson(thirdChildFile);
    thirdChild.parentTaskId = 'TaSk-1';
    writeJson(thirdChildFile, thirdChild);
    fs.writeFileSync(
      path.join(streamDir, 'tasks', 'TASK-1', 'plan.md'),
      '# task-1: Task TASK-1\n\nPlan body.\n',
      'utf8'
    );

    const runFile = path.join(streamDir, 'runs', 'wrk_p', 'meta.json');
    const run = readJson(runFile);
    run.taskId = 'task-1';
    run.title = 'Work task-1';
    run.latestActivity = 'Working task-1';
    writeJson(runFile, run);

    const handoffFile = path.join(streamDir, 'handoffs', 'wrk_p.json');
    const handoff = readJson(handoffFile);
    handoff.taskId = 'task-1';
    handoff.handoff.whatWasImplemented = 'Finished task-1.';
    handoff.handoff.salientSummary = 'Completed task-1';
    writeJson(handoffFile, handoff);

    const questionsFile = path.join(streamDir, 'pending-questions.json');
    const questions = readJson<Array<Record<string, any>>>(questionsFile);
    questions[0].taskId = 'task-5';
    questions[0].questions[0].question = 'Ship task-5?';
    questions[0].questions[0].context = 'Context task-5';
    writeJson(questionsFile, questions);

    const attentionFile = path.join(streamDir, 'attention-requests.json');
    const attention = readJson<Array<Record<string, any>>>(attentionFile);
    attention[0].taskId = 'task-1';
    attention[0].note = 'Review task-1 plan';
    attention[0].target = 'document://tasks/task-1/plan.md';
    attention[0].resolvedPath = path.join(streamDir, 'tasks', 'task-1', 'plan.md');
    writeJson(attentionFile, attention);

    fs.writeFileSync(path.join(streamDir, 'threads.jsonl'), JSON.stringify({
      id: 'p1',
      threadId: 't1',
      author: 'orchestrator',
      text: 'task-5 is blocked on task-1',
      taskIds: ['task-1', 'task-5'],
      attachments: [
        'tasks/task-5/plan.md',
        path.join(streamDir, 'tasks', 'task-5', 'plan.md'),
      ],
      createdAt: '2024-01-06T00:00:00.000Z',
    }) + '\n');

    const ledgerFile = path.join(streamDir, 'ledger', 'progress.json');
    const ledger = readJson(ledgerFile);
    ledger.current = 'task-1 done; waiting for task-5';
    ledger.history[0].text = 'Started task-1';
    writeJson(ledgerFile, ledger);

    const result = migrateMilestonesToLocal(root);
    assert.equal(result.success, true);
    assert.deepEqual(result.taskMapping, EXPECTED_MAPPING);

    const tasksDir = path.join(streamDir, 'tasks');
    assert.equal(readJson(path.join(tasksDir, 'MILE-4', 'task.json')).id, 'MILE-4');
    assert.equal(readJson(path.join(tasksDir, 'MILE-5', 'task.json')).id, 'MILE-5');
    assert.match(fs.readFileSync(path.join(tasksDir, 'MILE-4', 'plan.md'), 'utf8'), /^# MILE-4:/);

    const migratedChild = readJson(path.join(tasksDir, 'TASK-2', 'task.json'));
    assert.equal(migratedChild.parentTaskId, 'MILE-4');
    assert.deepEqual(migratedChild.links.slice(-2), [
      { document: { path: 'tasks/MILE-4/plan.md', label: 'relative lower' } },
      {
        document: {
          path: path.join(streamDir, 'tasks', 'MILE-4', 'plan.md'),
          label: 'absolute lower',
        },
      },
    ]);
    assert.equal(readJson(path.join(tasksDir, 'TASK-3', 'task.json')).parentTaskId, 'MILE-4');

    const migratedRun = readJson(path.join(streamDir, 'runs', 'wrk_p', 'meta.json'));
    assert.equal(migratedRun.taskId, 'MILE-4');
    assert.equal(migratedRun.title, 'Work task-1');
    assert.equal(migratedRun.latestActivity, 'Working task-1');

    const migratedHandoff = readJson(path.join(streamDir, 'handoffs', 'wrk_p.json'));
    assert.equal(migratedHandoff.taskId, 'MILE-4');
    assert.equal(migratedHandoff.handoff.whatWasImplemented, 'Finished task-1.');
    assert.equal(migratedHandoff.handoff.salientSummary, 'Completed task-1');

    const migratedQuestions = readJson<Array<Record<string, any>>>(questionsFile);
    assert.equal(migratedQuestions[0].taskId, 'MILE-5');
    assert.equal(migratedQuestions[0].questions[0].header, 'Review MILE-5');
    assert.equal(migratedQuestions[0].questions[0].question, 'Ship MILE-5?');
    assert.equal(migratedQuestions[0].questions[0].context, 'Context MILE-5');

    const migratedAttention = readJson<Array<Record<string, any>>>(attentionFile);
    assert.equal(migratedAttention[0].taskId, 'MILE-4');
    assert.equal(migratedAttention[0].note, 'Review MILE-4 plan');
    assert.equal(migratedAttention[0].target, 'document://tasks/MILE-4/plan.md');
    assert.equal(
      migratedAttention[0].resolvedPath,
      path.join(streamDir, 'tasks', 'MILE-4', 'plan.md')
    );

    const migratedThread = JSON.parse(
      fs.readFileSync(path.join(streamDir, 'threads.jsonl'), 'utf8').trim()
    );
    assert.equal(migratedThread.text, 'MILE-5 is blocked on MILE-4');
    assert.deepEqual(migratedThread.taskIds, ['MILE-4', 'MILE-5']);
    assert.deepEqual(migratedThread.attachments, [
      'tasks/MILE-5/plan.md',
      path.join(streamDir, 'tasks', 'MILE-5', 'plan.md'),
    ]);

    const migratedLedger = readJson(ledgerFile);
    assert.equal(migratedLedger.current, 'MILE-4 done; waiting for MILE-5');
    assert.equal(migratedLedger.history[0].text, 'Started MILE-4');
  });

  it('preserves repositories, URLs, paths and historical commands in structured files', (t) => {
    const { base, root, streamDir } = fixture('rail-mile-fidelity-');
    t.after(() => fs.rmSync(base, { recursive: true, force: true }));

    const replace = tokenReplacer([{ from: 'TASK-1', to: 'MILE-4' }], { caseInsensitive: true });
    assert.equal(
      replace('TASK-1 example/TASK-1 shared/TASK-1/report.md https://github.com/example/TASK-1/pull/1 owner/task-1'),
      'MILE-4 example/TASK-1 shared/TASK-1/report.md https://github.com/example/TASK-1/pull/1 owner/task-1'
    );

    const questionsFile = path.join(streamDir, 'pending-questions.json');
    const questions = readJson<Array<Record<string, any>>>(questionsFile);
    questions.push({
      id: 'q_answered',
      owner: 'wrk_p',
      taskId: 'TASK-1',
      status: 'answered',
      questions: [{
        header: 'Ship TASK-1',
        question: 'Ship TASK-1 from example/TASK-1 after shared/TASK-1/report.md?',
        context: 'See https://github.com/example/TASK-1/pull/1 and TASK-1',
        options: ['TASK-1', 'https://github.com/example/TASK-1/pull/1'],
        mergeAction: { optionIndex: 0, repo: 'example/TASK-1', prNumbers: [1] },
      }],
      answers: [{
        header: 'Ship TASK-1',
        question: 'Ship TASK-1 from example/TASK-1 after shared/TASK-1/report.md?',
        answer: 'Keep example/TASK-1 and https://github.com/example/TASK-1/pull/1; ship TASK-1',
      }],
      createdAt: '2024-01-06T00:00:00.000Z',
    });
    writeJson(questionsFile, questions);

    const snapshotHandoff = readJson(path.join(streamDir, 'handoffs', 'wrk_p.json'));
    const snapshotQuestions = readJson(questionsFile);
    const result = migrateMilestonesToLocal(root);
    assert.equal(result.success, true);

    const migratedQuestions = readJson<Array<Record<string, any>>>(questionsFile);
    assert.deepEqual(migratedQuestions[0].prUrls, snapshotQuestions[0].prUrls);
    assert.deepEqual(migratedQuestions[0].questions[0].mergeAction, {
      optionIndex: 0,
      repo: 'example/TASK-1',
      prNumbers: [1],
    });
    assert.equal(
      migratedQuestions[0].questions[0].question,
      'Ship MILE-5 from example/TASK-1 after shared/TASK-5/report.md?'
    );
    assert.equal(migratedQuestions[1].taskId, 'MILE-4');
    assert.equal(migratedQuestions[1].questions[0].header, 'Ship MILE-4');
    assert.equal(
      migratedQuestions[1].questions[0].question,
      'Ship MILE-4 from example/TASK-1 after shared/TASK-1/report.md?'
    );
    assert.equal(
      migratedQuestions[1].questions[0].context,
      'See https://github.com/example/TASK-1/pull/1 and MILE-4'
    );
    assert.deepEqual(migratedQuestions[1].questions[0].options, [
      'MILE-4',
      'https://github.com/example/TASK-1/pull/1',
    ]);
    assert.deepEqual(migratedQuestions[1].questions[0].mergeAction, {
      optionIndex: 0,
      repo: 'example/TASK-1',
      prNumbers: [1],
    });
    assert.deepEqual(migratedQuestions[1].answers, [{
      header: 'Ship MILE-4',
      question: 'Ship MILE-4 from example/TASK-1 after shared/TASK-1/report.md?',
      answer: 'Keep example/TASK-1 and https://github.com/example/TASK-1/pull/1; ship MILE-4',
    }]);

    const migratedHandoff = readJson(path.join(streamDir, 'handoffs', 'wrk_p.json'));
    assert.equal(migratedHandoff.taskId, 'MILE-4');
    assert.deepEqual(migratedHandoff.handoff, snapshotHandoff.handoff);
    assert.equal(
      migratedHandoff.handoff.verification.commandsRun[0].command,
      'rg TASK-1 shared/TASK-1/report.md'
    );
    assert.equal(
      migratedHandoff.handoff.verification.commandsRun[0].observation,
      'example/TASK-1 and https://github.com/example/TASK-1/pull/1'
    );

    const migratedRun = readJson(path.join(streamDir, 'runs', 'wrk_p', 'meta.json'));
    assert.equal(migratedRun.taskId, 'MILE-4');
    assert.equal(migratedRun.title, 'Work TASK-1');
    assert.equal(migratedRun.latestActivity, 'Working TASK-1 and TASK-99');
  });

  it('serializes concurrent stream create, update, delete and worker registration with migration in another process', async (t) => {
    const { base, root, streamDir } = fixture('rail-mile-lock-');
    const pluginDir = path.join(base, 'plugin-data');
    const ready = path.join(base, 'migration-ready');
    const release = path.join(base, 'migration-release');
    fs.mkdirSync(path.join(streamDir, 'runs', 'wrk_concurrent'), { recursive: true });
    const childProcesses: ReturnType<typeof spawn>[] = [];
    t.after(() => {
      for (const child of childProcesses) {
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      fs.rmSync(base, { recursive: true, force: true });
    });

    const migrationScript = `
      import fs from 'node:fs';
      import path from 'node:path';
      import { migrateMilestonesToLocal } from ${JSON.stringify(MIGRATION_MODULE_URL)};
      const streamDir = ${JSON.stringify(streamDir)};
      const ready = ${JSON.stringify(ready)};
      const release = ${JSON.stringify(release)};
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      const originalCpSync = fs.cpSync;
      let paused = false;
      fs.cpSync = ((src, dest, options) => {
        const result = originalCpSync(src, dest, options);
        if (!paused && path.resolve(String(src)) === path.resolve(streamDir)) {
          paused = true;
          fs.writeFileSync(ready, 'ready');
          while (!fs.existsSync(release)) {
            Atomics.wait(sleeper, 0, 0, 10);
          }
        }
        return result;
      });
      const result = migrateMilestonesToLocal(${JSON.stringify(root)});
      console.log(JSON.stringify(result));
    `;
    const migration = spawnModuleScript(migrationScript);
    childProcesses.push(migration.child);
    await waitForFile(ready);

    const createStarted = path.join(base, 'create-started');
    const create = spawnModuleScript(`
      import fs from 'node:fs';
      import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
      const store = new WorkstreamStore({
        workspaceRoot: ${JSON.stringify(root)},
        pluginDataDir: ${JSON.stringify(pluginDir)},
      });
      fs.writeFileSync(${JSON.stringify(createStarted)}, 'started');
      const created = store.createTask({ id: 'TASK-90', title: 'Concurrent create' });
      console.log(JSON.stringify({ id: created.id }));
    `);
    childProcesses.push(create.child);

    const updateStarted = path.join(base, 'update-started');
    const update = spawnModuleScript(`
      import fs from 'node:fs';
      import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
      const store = new WorkstreamStore({
        workspaceRoot: ${JSON.stringify(root)},
        pluginDataDir: ${JSON.stringify(pluginDir)},
      });
      fs.writeFileSync(${JSON.stringify(updateStarted)}, 'started');
      const updated = store.updateTask('TASK-4', { title: 'Concurrent update' });
      console.log(JSON.stringify({ title: updated.title }));
    `);
    childProcesses.push(update.child);

    const deleteStarted = path.join(base, 'delete-started');
    const remove = spawnModuleScript(`
      import fs from 'node:fs';
      import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
      const store = new WorkstreamStore({
        workspaceRoot: ${JSON.stringify(root)},
        pluginDataDir: ${JSON.stringify(pluginDir)},
      });
      fs.writeFileSync(${JSON.stringify(deleteStarted)}, 'started');
      const deleted = store.deleteTask('TASK-7');
      console.log(JSON.stringify({ deleted: deleted.deleted }));
    `);
    childProcesses.push(remove.child);

    const workerStarted = path.join(base, 'worker-started');
    const worker = spawnModuleScript(`
      import fs from 'node:fs';
      import { WorkstreamStore } from ${JSON.stringify(STORAGE_MODULE_URL)};
      const store = new WorkstreamStore({
        workspaceRoot: ${JSON.stringify(root)},
        pluginDataDir: ${JSON.stringify(pluginDir)},
      });
      fs.writeFileSync(${JSON.stringify(workerStarted)}, 'started');
      store.saveWorkerMeta({
        workerId: 'wrk_concurrent',
        taskId: 'TASK-4',
        title: 'Concurrent worker',
        status: 'running',
        taskSource: 'native',
        role: 'implementation',
        provider: 'codex',
        model: 'test',
        reasoningEffort: 'low',
        branchName: 'ws/wrk_concurrent',
        orchestratorNotified: false,
        createdAt: '2024-01-06T00:00:00.000Z',
        updatedAt: '2024-01-06T00:00:00.000Z',
      });
      console.log(JSON.stringify({ ok: true }));
    `);
    childProcesses.push(worker.child);

    await Promise.all([
      waitForFile(createStarted),
      waitForFile(updateStarted),
      waitForFile(deleteStarted),
      waitForFile(workerStarted),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-90')), false);
    assert.equal(readJson(path.join(streamDir, 'tasks', 'TASK-4', 'task.json')).title, 'Standalone');
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-7')), true);
    assert.equal(fs.existsSync(path.join(streamDir, 'runs', 'wrk_concurrent', 'meta.json')), false);

    fs.writeFileSync(release, 'release');
    const [migrationDone, createDone, updateDone, deleteDone, workerDone] = await Promise.all([
      waitForDone(migration.done),
      waitForDone(create.done),
      waitForDone(update.done),
      waitForDone(remove.done),
      waitForDone(worker.done),
    ]);
    for (const result of [migrationDone, createDone, updateDone, deleteDone, workerDone]) {
      assert.equal(result.code, 0, result.stderr);
    }
    const migrationResult = JSON.parse(migrationDone.stdout.trim().split('\n').pop() ?? '{}');
    assert.equal(migrationResult.success, true);
    assert.deepEqual(migrationResult.taskMapping, EXPECTED_MAPPING);
    assert.equal(readJson(path.join(streamDir, 'tasks', 'TASK-90', 'task.json')).id, 'TASK-90');
    assert.equal(readJson(path.join(streamDir, 'tasks', 'TASK-4', 'task.json')).title, 'Concurrent update');
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-7')), false);
    const workerMeta = readJson(path.join(streamDir, 'runs', 'wrk_concurrent', 'meta.json'));
    assert.equal(workerMeta.status, 'running');
    assert.equal(workerMeta.taskId, 'TASK-4');
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'MILE-4')), true);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'MILE-5')), true);
  });

  it('restores only the target stream when a mid-migration write fails', (t) => {
    const { base, root, dataDir, streamDir } = fixture('rail-mile-rollback-');
    t.after(() => {
      try {
        fs.chmodSync(path.join(streamDir, 'tasks', 'TASK-5'), 0o755);
      } catch {
        // The backup restore may already have made it writable.
      }
      fs.rmSync(base, { recursive: true, force: true });
    });
    const siblingDir = addSiblingStream(root, dataDir);
    const taskOne = path.join(streamDir, 'tasks', 'TASK-1', 'task.json');
    const taskFive = path.join(streamDir, 'tasks', 'TASK-5', 'task.json');
    const beforeOne = fs.readFileSync(taskOne, 'utf8');
    const beforeFive = fs.readFileSync(taskFive, 'utf8');
    const beforePlan = fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'plan.md'), 'utf8');
    // TASK-1 is processed first, then TASK-5 fails because its directory cannot receive a temp file.
    fs.chmodSync(path.join(streamDir, 'tasks', 'TASK-5'), 0o555);

    const originalCpSync = fs.cpSync;
    let injected = false;
    fs.cpSync = ((src: fs.PathLike, dest: fs.PathLike, options?: fs.CopySyncOptions) => {
      originalCpSync(src as string, dest as string, options);
      const resolved = path.resolve(String(src));
      if (
        !injected &&
        (resolved === path.resolve(streamDir) || resolved === path.resolve(dataDir, 'streams'))
      ) {
        injected = true;
        fs.writeFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'concurrent sibling write', 'utf8');
        fs.writeFileSync(path.join(siblingDir, 'concurrent-new.txt'), 'new sibling data', 'utf8');
      }
    }) as typeof fs.cpSync;
    try {
      assert.throws(() => migrateMilestonesToLocal(root));
    } finally {
      fs.cpSync = originalCpSync;
    }
    assert.equal(injected, true);
    assert.equal(fs.readFileSync(taskOne, 'utf8'), beforeOne);
    assert.equal(fs.readFileSync(taskFive, 'utf8'), beforeFive);
    assert.equal(fs.readFileSync(path.join(streamDir, 'tasks', 'TASK-1', 'plan.md'), 'utf8'), beforePlan);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'MILE-4')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'MILE-5')), false);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-1')), true);
    assert.equal(fs.existsSync(path.join(streamDir, 'tasks', 'TASK-5')), true);
    assert.equal(fs.existsSync(path.join(streamDir, 'renumbered')), false);
    // Rollback must never wipe concurrent data in another workstream.
    assert.equal(fs.readFileSync(path.join(siblingDir, 'sibling-marker.txt'), 'utf8'), 'concurrent sibling write');
    assert.equal(fs.readFileSync(path.join(siblingDir, 'concurrent-new.txt'), 'utf8'), 'new sibling data');
    assert.equal(fs.existsSync(path.join(siblingDir, 'tasks', 'TASK-90', 'task.json')), true);
    const backupName = fs.readdirSync(path.join(dataDir, 'backups'))
      .find((entry) => entry.startsWith('pre-milestone-migration-'));
    assert.ok(backupName);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups', backupName, 'streams', 'ws_default')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'backups', backupName, 'streams', 'ws_other')), false);
  });
});
