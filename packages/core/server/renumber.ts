import fs from 'node:fs';
import path from 'node:path';
import { withInboxLock, type WorkstreamStore } from './storage.js';
import { withStateLock } from './state-lock.js';
import { issueTaskId } from './task-label.js';
import type { TaskRecord } from './types.js';
import { lockWorktree } from './workers/worktree-release.js';

/** Only stored references move. An ID may also be a status, repository name or ordinary word. */
function replaceRecordIds(
  file: string,
  text: string,
  ids: ReadonlyMap<string, string>,
  dir: string,
  absoluteTaskPaths = false
): string {
  const tasksRoot = path.join(dir, 'tasks') + path.sep;
  const foldedIds = new Map([...ids].map(([from, to]) => [from.toLowerCase(), to]));
  const json = (record: string, indent?: number) => {
    if (!record.trim()) return record;
    let changed = false;
    const taskId = (value: string) => {
      const next = ids.get(value) ?? foldedIds.get(value.toLowerCase()) ?? value;
      if (next !== value) changed = true;
      return next;
    };
    const taskPath = (value: string) => {
      let rest: string;
      let format: 'relative' | 'document' | 'absolute';
      if (value.startsWith('tasks/')) {
        format = 'relative';
        rest = value.slice('tasks/'.length);
      } else if (value.startsWith('document://tasks/')) {
        format = 'document';
        rest = value.slice('document://tasks/'.length);
      } else if (absoluteTaskPaths && path.isAbsolute(value) && value.startsWith(tasksRoot)) {
        format = 'absolute';
        rest = value.slice(tasksRoot.length);
      } else {
        return value;
      }
      const slash = rest.indexOf('/');
      const current = slash < 0 ? rest : rest.slice(0, slash);
      const next = taskId(current);
      if (next === current) return value;
      if (format === 'relative') return `tasks/${next}${slash < 0 ? '' : rest.slice(slash)}`;
      if (format === 'document') return `document://tasks/${next}${slash < 0 ? '' : rest.slice(slash)}`;
      return path.join(dir, 'tasks', next + (slash < 0 ? '' : `${path.sep}${rest.slice(slash + 1)}`));
    };

    const data = JSON.parse(record);
    if (file.startsWith(`tasks${path.sep}`)) {
      const task = data as TaskRecord;
      task.id = taskId(task.id);
      if (task.parentTaskId) task.parentTaskId = taskId(task.parentTaskId);
      for (const link of task.links ?? []) {
        if ('document' in link) link.document.path = taskPath(link.document.path);
        if ('experiment' in link) link.experiment.path = taskPath(link.experiment.path);
      }
    } else {
      // Inbox and attention files contain arrays. Each thread is a separate JSON line.
      for (const item of Array.isArray(data) ? data : [data]) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.taskId === 'string') item.taskId = taskId(item.taskId);
        for (const key of ['path', 'target', 'resolvedPath', 'handoffPath', 'worktreePath', 'repoPath']) {
          if (typeof item[key] === 'string') item[key] = taskPath(item[key]);
        }
        if (file === 'threads.jsonl') {
          if (Array.isArray(item.taskIds)) item.taskIds = item.taskIds.map(taskId);
          if (Array.isArray(item.attachments)) item.attachments = item.attachments.map(taskPath);
        }
      }
    }
    return changed ? JSON.stringify(data, null, indent) + (record.endsWith('\n') ? '\n' : '') : record;
  };
  if (file.endsWith('.jsonl')) return text.split('\n').map(line => json(line)).join('\n');
  return json(text, 2);
}

function recordFiles(dir: string): string[] {
  const list = (name: string) => {
    try {
      return fs.readdirSync(path.join(dir, name)).map((entry) => path.join(name, entry));
    } catch {
      return [];
    }
  };
  // Plans move with their directories. Leave their contents, transcripts and shared documents intact.
  return [
    'pending-questions.json', 'attention-requests.json', 'attention.json', 'threads.jsonl', 'state.json',
    ...list('ledger').filter((file) => /\.jsonl?$/.test(file)),
    ...list('tasks').map((task) => path.join(task, 'task.json')),
    ...list('runs').map((run) => path.join(run, 'meta.json')),
    ...list('handoffs').filter((file) => file.endsWith('.json')),
  ].filter((file) => fs.statSync(path.join(dir, file), { throwIfNoEntry: false })?.isFile());
}

/**
 * Gives tasks other IDs: their folders, and every record that names them. All at once, because the
 * new ID of one task may be the old one of another.
 *
 * Every file that changes is first copied to `renumbered/<time>`, with the map in `ids.json`. The
 * folders move last and in two steps, so an interrupted run leaves the old state to restore.
 */
export function renumberTasks(
  dir: string,
  ids: ReadonlyMap<string, string>,
  options?: { absoluteTaskPaths?: boolean; locked?: boolean }
): string {
  if (options?.locked) return renumberTasksLocked(dir, ids, options.absoluteTaskPaths === true);
  // The Inbox snapshot must stay current through both writeback and rollback.
  return withInboxLock(dir, () => renumberTasksLocked(dir, ids, options?.absoluteTaskPaths === true));
}

function renumberTasksLocked(dir: string, ids: ReadonlyMap<string, string>, absoluteTaskPaths: boolean): string {
  const tasks = path.join(dir, 'tasks');
  for (const [from, to] of ids) {
    if (!fs.existsSync(path.join(tasks, from))) throw new Error(`Task ${from} not found`);
    if (fs.existsSync(path.join(tasks, to)) && !ids.has(to)) throw new Error(`Task ${to} already exists`);
  }
  const changed = recordFiles(dir).flatMap((file) => {
    const before = fs.readFileSync(path.join(dir, file), 'utf8');
    const after = replaceRecordIds(file, before, ids, dir, absoluteTaskPaths);
    return after === before ? [] : [{ file, before, after }];
  });
  // Only publish a map for former drafts once every record was readable.
  const backup = path.join(dir, 'renumbered', new Date().toISOString().replace(/[:.]/g, '-'));
  fs.mkdirSync(backup, { recursive: true });
  fs.writeFileSync(path.join(backup, 'ids.json'), JSON.stringify(Object.fromEntries(ids), null, 2) + '\n');

  for (const { file, before } of changed) {
    fs.mkdirSync(path.dirname(path.join(backup, file)), { recursive: true });
    fs.writeFileSync(path.join(backup, file), before);
  }
  try {
    for (const { file, after } of changed) {
      const target = path.join(dir, file);
      fs.writeFileSync(`${target}.tmp`, after);
      fs.renameSync(`${target}.tmp`, target);
    }
  } catch (err) {
    for (const { file, before } of changed) fs.writeFileSync(path.join(dir, file), before);
    throw err;
  }
  for (const from of ids.keys()) fs.renameSync(path.join(tasks, from), path.join(tasks, `.moving-${from}`));
  for (const [from, to] of ids) fs.renameSync(path.join(tasks, `.moving-${from}`), path.join(tasks, to));
  return backup;
}

const isLegacyOrDraft = (id: string) => /^(?:TASK|DRAFT)-\d+$/.test(id);
const isLocalMilestone = (task: TaskRecord) =>
  /^MILE-\d+$/i.test(task.id) || task.fields?.milestone === true;

/**
 * Makes the local ID of every task on a GitHub board follow its Issue, and returns how many moved.
 * That covers a task that has just got its Issue, and boards from before the two were the same.
 *
 * It waits while a worker runs, because the worker's processes hold the ID of its task.
 */
export function adoptIssueIds(store: WorkstreamStore): number {
  const plan = () => {
    const project = store.getState().githubProject;
    const { tasks, unreadable } = store.listAllTasks();
    // A record that cannot be read may name any task.
    if (!project.enabled || unreadable.length > 0) return new Map<string, string>();
    const board = tasks.filter((task) => task.taskSource === 'github_project');
    const taken = new Set(tasks.filter((task) => task.taskSource !== 'github_project').map((task) => task.id));
    const ids = new Map<string, string>();
    const assign = (task: TaskRecord, wanted: string) => {
      taken.add(wanted);
      if (task.id !== wanted) ids.set(task.id, wanted);
    };
    for (const task of board.filter((t) => isLocalMilestone(t))) taken.add(task.id);
    for (const task of board.filter((t) => t.githubIssue && !isLocalMilestone(t))) {
      const wanted = issueTaskId(task.githubIssue!, project);
      // A native task of the same number keeps it. The label of this one is the same either way.
      const free = [wanted, `GH-${task.githubIssue!.number}`].find((id) => !taken.has(id));
      if (free) assign(task, free);
      else taken.add(task.id);
    }
    // A task still without an Issue must not hold the number of one.
    for (const task of board.filter((t) => !t.githubIssue)) {
      if (isLocalMilestone(task)) {
        taken.add(task.id);
        continue;
      }
      assign(task, task.id.startsWith('TASK-') && isLegacyOrDraft(task.id) ? store.nextDraftId(taken) : task.id);
    }
    return ids;
  };
  const isBusy = () => store.listAllWorkers().some((w) => w.status === 'running' || w.status === 'pending');
  if (plan().size === 0 || isBusy()) return 0;
  // The servers of all sessions and hosts work on this folder.
  const lockDir = path.join(store.workstreamDir, 'renumbered');
  fs.mkdirSync(lockDir, { recursive: true });
  const unlock = lockWorktree(lockDir);
  if (!unlock) return 0;
  try {
    const ids = plan();
    if (ids.size === 0 || isBusy()) return 0;
    withStateLock(store.statePath, () => renumberTasks(store.workstreamDir, ids));
    return ids.size;
  } finally {
    unlock();
  }
}
