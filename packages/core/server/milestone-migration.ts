import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-dir.js';
import { replaceTextReferences, updatePlanHeading, type TaskRename } from './migration.js';
import { renumberTasks } from './renumber.js';
import { withInboxLock } from './storage.js';
import type { TaskRecord } from './types.js';
import { lockWorktree } from './workers/worktree-release.js';
import {
  DEFAULT_STREAM_ID,
  copyStreamDataForBackup,
  createBackupDir,
  listBusyWorkersInRunsDir,
  readWorkspaceManifest,
  requireStream,
  restoreStreamDataBackup,
  streamDirFor,
  workspaceDataDir,
} from './workstreams.js';

export interface MilestoneMigrationOptions {
  streamId?: string;
  dryRun?: boolean;
}

export interface MilestoneMigrationPlan {
  taskMapping: TaskRename[];
  warnings: string[];
}

export interface MilestoneMigrationResult {
  success: boolean;
  alreadyMigrated: boolean;
  dryRun: boolean;
  backupDir: string | null;
  streamId: string;
  streamDir: string;
  taskMapping: TaskRename[];
  migratedCount: number;
  warnings: string[];
  renumberBackupDir: string | null;
}

function readStreamTasks(tasksDir: string): TaskRecord[] {
  if (!fs.existsSync(tasksDir)) return [];
  const tasks: TaskRecord[] = [];
  for (const entry of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(tasksDir, entry.name, 'task.json');
    // Orphan plan-only directories are historical leftovers and are left untouched.
    if (!fs.existsSync(file)) continue;
    let parsed: TaskRecord;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskRecord;
    } catch (error) {
      throw new Error(
        `Cannot migrate unreadable task ${entry.name}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Cannot migrate invalid task record ${entry.name}`);
    }
    if (typeof parsed.id !== 'string' || !parsed.id) parsed.id = entry.name;
    tasks.push(parsed);
  }
  return tasks;
}

function taskNumber(id: string): number | null {
  const match = /^TASK-(\d+)$/i.exec(id);
  return match ? Number(match[1]) : null;
}

function milestoneNumber(id: string): number {
  const match = /^MILE-(\d+)$/i.exec(id);
  return match ? Number(match[1]) : 0;
}

function maxExistingMilestone(streamDir: string, tasks: ReadonlyArray<TaskRecord>): number {
  let maxNum = 0;
  const scan = (id: string) => {
    const num = milestoneNumber(id);
    if (num > maxNum) maxNum = num;
  };
  for (const task of tasks) scan(task.id);
  const tasksDir = path.join(streamDir, 'tasks');
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir)) scan(entry);
  }
  const sequenceFile = path.join(streamDir, 'id-sequence.json');
  if (fs.existsSync(sequenceFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(sequenceFile, 'utf8')) as { milestone?: unknown };
      if (typeof parsed.milestone === 'number' && Number.isSafeInteger(parsed.milestone)) {
        maxNum = Math.max(maxNum, parsed.milestone);
      }
    } catch {
      // A malformed counter never hides existing MILE-N directories.
    }
  }
  const renumberedDir = path.join(streamDir, 'renumbered');
  if (fs.existsSync(renumberedDir)) {
    for (const entry of fs.readdirSync(renumberedDir)) {
      try {
        const ids = JSON.parse(
          fs.readFileSync(path.join(renumberedDir, entry, 'ids.json'), 'utf8')
        ) as Record<string, string>;
        for (const [from, to] of Object.entries(ids)) {
          scan(from);
          scan(to);
        }
      } catch {
        // Older or partial renumber snapshots do not block the scan.
      }
    }
  }
  return maxNum;
}

/**
 * Find legacy TASK-N parents (tasks with children or an explicit milestone flag)
 * and map them, oldest first, to the next unused MILE-N IDs.
 */
export function planMilestoneMigration(streamDir: string): MilestoneMigrationPlan {
  const tasks = readStreamTasks(path.join(streamDir, 'tasks'));
  const parentIds = new Set<string>();
  for (const task of tasks) {
    if (task.parentTaskId) parentIds.add(task.parentTaskId.toLowerCase());
  }
  const warnings: string[] = [];
  const candidates = tasks.filter((task) => {
    if (taskNumber(task.id) === null) return false;
    const hasChildren = parentIds.has(task.id.toLowerCase());
    const explicit = task.fields?.milestone === true;
    if (!hasChildren && !explicit) return false;
    if (task.parentTaskId) {
      warnings.push(
        `Skipping nested parent task ${task.id}: it belongs to ${task.parentTaskId}.`
      );
      return false;
    }
    return true;
  });
  candidates.sort((a, b) => {
    const created = String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? ''));
    if (created !== 0) return created;
    const byNumber = (taskNumber(a.id) ?? Number.MAX_SAFE_INTEGER) -
      (taskNumber(b.id) ?? Number.MAX_SAFE_INTEGER);
    if (byNumber !== 0) return byNumber;
    return a.id.localeCompare(b.id);
  });
  const start = maxExistingMilestone(streamDir, tasks) + 1;
  const taskMapping = candidates.map((task, index) => ({
    from: task.id,
    to: `MILE-${start + index}`,
  }));
  return { taskMapping, warnings };
}

function resolveTarget(workspaceRoot: string, streamId?: string): {
  root: string;
  streamId: string;
  streamDir: string;
} {
  const root = path.resolve(workspaceRoot);
  const manifest = readWorkspaceManifest(root);
  if (!manifest) {
    if (streamId && streamId !== DEFAULT_STREAM_ID) {
      throw new Error(`Workstream "${streamId}" not found in ${root}.`);
    }
    return { root, streamId: DEFAULT_STREAM_ID, streamDir: workspaceDataDir(root) };
  }
  const id = streamId ?? manifest.activeWorkstreamId ?? DEFAULT_STREAM_ID;
  requireStream(manifest, id, root);
  return { root, streamId: id, streamDir: streamDirFor(root, id) };
}

/** Busy workers in the target stream runs/ plus the legacy flat runs/ directory. */
export function listBusyMilestoneWorkers(workspaceRoot: string, streamId?: string): string[] {
  const target = resolveTarget(workspaceRoot, streamId);
  const dirs = new Set([
    path.join(target.streamDir, 'runs'),
    path.join(workspaceDataDir(target.root), 'runs'),
  ]);
  const busy: string[] = [];
  for (const dir of dirs) {
    for (const entry of listBusyWorkersInRunsDir(dir)) {
      if (!busy.includes(entry)) busy.push(entry);
    }
  }
  return busy;
}

export function assertNoBusyMilestoneWorkers(workspaceRoot: string, streamId?: string): void {
  const busy = listBusyMilestoneWorkers(workspaceRoot, streamId);
  if (busy.length === 0) return;
  throw new Error(
    `Cannot migrate milestones while workers are running or pending: ${busy.join(', ')}. ` +
      'Wait for them to finish or stop them with interrupt_worker, then retry.'
  );
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function markMilestone(taskFile: string): void {
  const task = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as TaskRecord;
  const fields = task.fields && typeof task.fields === 'object' && !Array.isArray(task.fields)
    ? { ...task.fields }
    : {};
  if (fields.milestone === true) return;
  fields.milestone = true;
  task.fields = fields;
  writeJsonAtomic(taskFile, task);
}

function validateMilestoneMigration(streamDir: string, mapping: ReadonlyArray<TaskRename>): void {
  const mapped = new Map(mapping.map((entry) => [entry.from.toLowerCase(), entry.to]));
  const tasksDir = path.join(streamDir, 'tasks');
  for (const entry of mapping) {
    const targetDir = path.join(tasksDir, entry.to);
    const file = path.join(targetDir, 'task.json');
    if (!fs.existsSync(file)) {
      throw new Error(`Milestone migration validation failed: missing ${entry.to}/task.json.`);
    }
    const task = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskRecord;
    if (task.id !== entry.to) {
      throw new Error(
        `Milestone migration validation failed: ${entry.to}/task.json contains id ${String(task.id)}.`
      );
    }
    if (task.fields?.milestone !== true) {
      throw new Error(
        `Milestone migration validation failed: ${entry.to}/task.json is not marked as a milestone.`
      );
    }
    if (fs.existsSync(path.join(tasksDir, entry.from))) {
      throw new Error(
        `Milestone migration validation failed: old directory tasks/${entry.from} still exists.`
      );
    }
  }
  if (fs.existsSync(tasksDir)) {
    for (const entry of fs.readdirSync(tasksDir)) {
      const file = path.join(tasksDir, entry, 'task.json');
      if (!fs.existsSync(file)) continue;
      const task = JSON.parse(fs.readFileSync(file, 'utf8')) as TaskRecord;
      if (task.id !== entry) {
        throw new Error(
          `Milestone migration validation failed: tasks/${entry} contains mismatched id ${String(task.id)}.`
        );
      }
      if (task.parentTaskId && mapped.has(task.parentTaskId.toLowerCase())) {
        throw new Error(
          `Milestone migration validation failed: ${entry} still references old parent ${task.parentTaskId}.`
        );
      }
    }
  }
  const assertMappedRefsGone = (file: string, readRefs: (data: unknown) => string[]) => {
    if (!fs.existsSync(file)) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    for (const id of readRefs(parsed)) {
      if (mapped.has(id.toLowerCase())) {
        throw new Error(
          `Milestone migration validation failed: ${path.relative(streamDir, file)} still references ${id}.`
        );
      }
    }
  };
  const runsDir = path.join(streamDir, 'runs');
  if (fs.existsSync(runsDir)) {
    for (const entry of fs.readdirSync(runsDir)) {
      assertMappedRefsGone(path.join(runsDir, entry, 'meta.json'), (data) => {
        const meta = data as Record<string, unknown> | null;
        return meta && typeof meta.taskId === 'string' ? [meta.taskId] : [];
      });
    }
  }
  const handoffsDir = path.join(streamDir, 'handoffs');
  if (fs.existsSync(handoffsDir)) {
    for (const entry of fs.readdirSync(handoffsDir)) {
      if (!entry.endsWith('.json')) continue;
      assertMappedRefsGone(path.join(handoffsDir, entry), (data) => {
        const record = data as Record<string, unknown> | null;
        return record && typeof record.taskId === 'string' ? [record.taskId] : [];
      });
    }
  }
  for (const name of ['pending-questions.json', 'attention-requests.json', 'attention.json']) {
    assertMappedRefsGone(path.join(streamDir, name), (data) => {
      if (!Array.isArray(data)) return [];
      const ids: string[] = [];
      for (const item of data) {
        if (item && typeof item === 'object' && typeof (item as { taskId?: unknown }).taskId === 'string') {
          ids.push((item as { taskId: string }).taskId);
        }
      }
      return ids;
    });
  }
  const threadsFile = path.join(streamDir, 'threads.jsonl');
  if (fs.existsSync(threadsFile)) {
    for (const line of fs.readFileSync(threadsFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const record = parsed as { taskIds?: unknown; attachments?: unknown };
      const ids = Array.isArray(record.taskIds)
        ? record.taskIds.filter((id): id is string => typeof id === 'string')
        : [];
      for (const id of ids) {
        if (mapped.has(id.toLowerCase())) {
          throw new Error(
            `Milestone migration validation failed: threads.jsonl still references ${id}.`
          );
        }
      }
      if (Array.isArray(record.attachments)) {
        for (const attachment of record.attachments) {
          if (typeof attachment !== 'string') continue;
          for (const entry of mapping) {
            if (attachment.toLowerCase().includes(`tasks/${entry.from.toLowerCase()}/`)) {
              throw new Error(
                `Milestone migration validation failed: threads.jsonl attachment still references ${entry.from}.`
              );
            }
          }
        }
      }
    }
  }
}

/**
 * Losslessly convert legacy TASK-N parent milestones to MILE-N IDs.
 * Acquires the target stream lock, refuses while any worker in that stream is
 * running or pending, snapshots only the target stream, and restores only that
 * stream if a write fails.
 */
export function migrateMilestonesToLocal(
  workspaceRoot: string,
  options: MilestoneMigrationOptions = {}
): MilestoneMigrationResult {
  const target = resolveTarget(workspaceRoot, options.streamId);
  const dryRun = options.dryRun === true;
  const makeResult = (
    plan: MilestoneMigrationPlan,
    extra: Partial<MilestoneMigrationResult> = {}
  ): MilestoneMigrationResult => ({
    success: true,
    alreadyMigrated: false,
    dryRun,
    backupDir: null,
    streamId: target.streamId,
    streamDir: target.streamDir,
    taskMapping: plan.taskMapping,
    migratedCount: plan.taskMapping.length,
    warnings: plan.warnings,
    renumberBackupDir: null,
    ...extra,
  });
  if (dryRun) {
    assertNoBusyMilestoneWorkers(target.root, target.streamId);
    const plan = planMilestoneMigration(target.streamDir);
    if (plan.taskMapping.length === 0) {
      return makeResult(plan, { alreadyMigrated: true, migratedCount: 0 });
    }
    return makeResult(plan);
  }

  const streamLocksDir = path.join(target.streamDir, 'locks');
  const hadStreamLocksDir = fs.existsSync(streamLocksDir);
  try {
    return withInboxLock(target.streamDir, () => {
      // Re-check busy workers only after holding the stream lock, before any backup or write.
      assertNoBusyMilestoneWorkers(target.root, target.streamId);
      const plan = planMilestoneMigration(target.streamDir);
      const baseResult = makeResult(plan);
      if (plan.taskMapping.length === 0) {
        return makeResult(plan, { alreadyMigrated: true, migratedCount: 0 });
      }
      let backupDir: string | null = null;
      let unlockRenumber: (() => void) | null = null;
      let mutationStarted = false;
      try {
        backupDir = createBackupDir(target.root, 'pre-milestone-migration');
        copyStreamDataForBackup(target.root, target.streamDir, backupDir);
        // A worker that appeared during the backup has not seen any changed task yet.
        assertNoBusyMilestoneWorkers(target.root, target.streamId);
        const renumberedDir = path.join(target.streamDir, 'renumbered');
        fs.mkdirSync(renumberedDir, { recursive: true });
        unlockRenumber = lockWorktree(renumberedDir);
        if (!unlockRenumber) {
          throw new Error('Another task renumbering is in progress. Wait for it to finish, then retry.');
        }
        const tasksDir = path.join(target.streamDir, 'tasks');
        mutationStarted = true;
        for (const entry of plan.taskMapping) {
          markMilestone(path.join(tasksDir, entry.from, 'task.json'));
          updatePlanHeading(path.join(tasksDir, entry.from, 'plan.md'), entry.from, entry.to, {
            caseInsensitive: true,
          });
        }
        replaceTextReferences(target.streamDir, plan.taskMapping, {
          preserveTaskSource: true,
          caseInsensitive: true,
        });
        const ids = new Map(plan.taskMapping.map((entry) => [entry.from, entry.to]));
        const backup = renumberTasks(target.streamDir, ids, {
          absoluteTaskPaths: true,
          locked: true,
        });
        writeJsonAtomic(path.join(backup, 'milestone-migration.json'), {
          streamId: target.streamId,
          streamDir: target.streamDir,
          taskMapping: plan.taskMapping,
          warnings: plan.warnings,
          migratedAt: new Date().toISOString(),
        });
        validateMilestoneMigration(target.streamDir, plan.taskMapping);
        return {
          ...baseResult,
          backupDir,
          renumberBackupDir: backup,
        };
      } catch (error) {
        if (mutationStarted && backupDir) {
          try {
            restoreStreamDataBackup(target.root, target.streamDir, backupDir);
          } catch {
            // Keep the original failure; the read-only backup remains for manual recovery.
          }
        }
        throw error;
      } finally {
        unlockRenumber?.();
      }
    });
  } finally {
    if (!hadStreamLocksDir) {
      try {
        fs.rmdirSync(streamLocksDir);
      } catch {
        // Another lock holder may have created a slot; only remove an empty first-use directory.
      }
    }
  }
}

export const milestoneMigrationCliUsage = [
  'Usage: migrate-milestones [--dry-run] [--stream <streamId>] <workspaceRoot>',
  '',
  `Renames legacy TASK-N parent tasks to MILE-N in ${DATA_DIR}/ (default: active stream).`,
  'Refuses while workers are running or pending; writes a read-only backup first.',
].join('\n');
