import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, isDisallowedWorkspaceRoot } from '../data-dir.js';
import { inferStateTaskSource } from '../storage.js';
import { taskLabel } from '../task-label.js';
import type {
  AttentionItem, HandoffRecord, LedgerRecord, TaskRecord, TaskSource, ThreadPost, WorkerRunMeta, WorkstreamState,
} from '../types.js';

export const SEARCH_KINDS = ['task', 'plan', 'artifact', 'handoff', 'ledger'] as const;
export type SearchKind = typeof SEARCH_KINDS[number];

export interface SearchDocument {
  kind: SearchKind;
  taskSource: TaskSource | 'shared';
  taskId?: string;
  workerId?: string;
  artifactPath?: string;
  updatedAt: string;
  text: string;
}

// Inspect each component. In particular, never walk a linked tasks/, shared/ or cache/.
export function directory(dir: string) {
  return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

function children(dir: string) {
  return directory(dir) ? fs.readdirSync(dir).sort() : [];
}

function record<T>(file: string): T | undefined {
  if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function project(workspaceRoot: string) {
  if (isDisallowedWorkspaceRoot(workspaceRoot)) throw new Error('不可检索此工作目录。');
  const root = path.join(fs.realpathSync.native(workspaceRoot), DATA_DIR);
  const state = directory(root) && record<WorkstreamState>(path.join(root, 'state.json'));
  if (!state || typeof state !== 'object' || state.initialized === false) return;
  const source = inferStateTaskSource(state);
  if (state.taskSource !== undefined && state.taskSource !== source) return;
  return { root, source, state };
}

const TEXT_BYTES = 64 * 1024;

function excerpt(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(Math.min(stat.size, TEXT_BYTES));
    const bytes = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, bytes);
    if (text && !text.includes('\0')) return { text, updatedAt: stat.mtime.toISOString() };
  } finally {
    fs.closeSync(fd);
  }
}

type Project = NonNullable<ReturnType<typeof project>>;

// Do not use listWorkers() or construct a runtime: those can reconcile workers or create directories.
export function documents({ root, source, state }: Project) {
  const result: SearchDocument[] = [];
  const tasks = new Map<string, string>();
  const workers = new Map<string, string>();
  const owners = new Map<string, Set<string>>();
  const excluded = new Set<string>();
  const shared = path.join(root, 'shared');
  function associate(target: string, ids: string[] | null) {
    const relative = target.replace(/^document:\/\//, '').split('#')[0];
    const file = path.resolve(shared, relative.replace(/^(?:\.workstream\/)?shared\//, ''));
    if (ids === null) {
      excluded.add(file);
      return;
    }
    const set = owners.get(file) ?? new Set<string>();
    for (const id of ids) set.add(id);
    owners.set(file, set);
  }

  const tasksDir = path.join(root, 'tasks');
  for (const id of children(tasksDir)) {
    const dir = path.join(tasksDir, id);
    if (!directory(dir)) continue;
    const task = record<TaskRecord>(path.join(dir, 'task.json'));
    if (!task || task.id !== id) continue;
    // Keep hidden links as exclusions even though their contents must never reach the index.
    for (const link of task.links ?? []) {
      if ('document' in link) associate(link.document.path, [id]);
      if ('experiment' in link) associate(link.experiment.path, [id]);
    }
    if (task.taskSource !== undefined && task.taskSource !== source) continue;
    const taskId = taskLabel(task, state.githubProject ?? {});
    tasks.set(id, taskId);
    const ref = { taskId, taskSource: source };
    result.push({ ...ref, kind: 'task', updatedAt: task.updatedAt, text: [task.title, task.notes].join('\n') });
    const plan = excerpt(path.join(dir, 'plan.md'));
    if (plan) result.push({ ...ref, kind: 'plan', ...plan });
  }

  const runs = path.join(root, 'runs');
  const runIds = new Set(children(runs));
  for (const workerId of runIds) {
    const dir = path.join(runs, workerId);
    if (!directory(dir)) continue;
    const meta = record<WorkerRunMeta>(path.join(dir, 'meta.json'));
    if (meta?.workerId === workerId && tasks.has(meta.taskId) &&
        (meta.taskSource === undefined || meta.taskSource === source)) {
      workers.set(workerId, meta.taskId);
    }
  }
  const handoffs = path.join(root, 'handoffs');
  for (const name of children(handoffs)) {
    if (!name.endsWith('.json')) continue;
    const entry = record<HandoffRecord>(path.join(handoffs, name));
    if (!entry || name !== entry.workerId + '.json' || !tasks.has(entry.taskId)) continue;
    const { workerId, taskId, timestamp, handoff } = entry;
    if (runIds.has(workerId) && workers.get(workerId) !== taskId) continue;
    workers.set(workerId, taskId);
    result.push({
      kind: 'handoff', taskSource: source, taskId: tasks.get(taskId), workerId, updatedAt: timestamp,
      text: [handoff.salientSummary, handoff.whatWasImplemented, handoff.whatWasLeftUndone].join('\n'),
    });
  }

  // A mixed-source or unresolved reference cannot be treated as public project progress.
  function scope(text: string, ids: string[]) {
    const refs = new Set(ids);
    let workerId: string | undefined;
    for (const [id] of text.matchAll(/(?<![a-zA-Z0-9])(?:TASK-\d+|DRAFT-\d+|GH-[\w-]+-\d+|wrk_\w+)(?![a-zA-Z0-9])/g)) {
      if (id.startsWith('wrk_')) {
        const task = workers.get(id);
        if (!task) return;
        refs.add(task);
        workerId = id;
      } else refs.add(id);
    }
    for (const id of refs) if (!tasks.has(id)) return;
    if (!refs.size) return { taskSource: 'shared' as const };
    return { taskSource: source, taskId: tasks.get([...refs][0]), ...(workerId && { workerId }) };
  }

  function progress(text: string, updatedAt: string, artifactPath: string, ids: string[] = []) {
    const ref = scope(text, ids);
    if (text && ref) result.push({ ...ref, kind: 'ledger', artifactPath, updatedAt, text });
  }
  const ledgerDir = path.join(root, 'ledger');
  const ledger = directory(ledgerDir) && record<LedgerRecord>(path.join(ledgerDir, 'progress.json'));
  if (ledger) {
    progress(ledger.current, ledger.updatedAt, 'ledger/progress.json');
    for (const item of ledger.history) progress(item.text, item.ts, 'ledger/progress.json');
  }
  const threads = path.join(root, 'threads.jsonl');
  if (fs.lstatSync(threads, { throwIfNoEntry: false })?.isFile()) {
    // Replies need not repeat a task ID. Apply the strictest scope to the whole discussion.
    const discussions = new Map<string, ThreadPost[]>();
    for (const line of fs.readFileSync(threads, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let post: ThreadPost;
      try {
        post = JSON.parse(line);
      } catch {
        continue; // A concurrent append may leave an incomplete final line.
      }
      const key = post.threadId || post.id;
      const posts = discussions.get(key) ?? [];
      posts.push(post);
      discussions.set(key, posts);
    }
    for (const posts of discussions.values()) {
      const ids = posts.flatMap(post => post.taskIds ?? []);
      const ref = scope(posts.map(post => post.text).join('\n'), ids);
      for (const post of posts) {
        if (ref) result.push({
          ...ref, kind: 'ledger', artifactPath: 'threads.jsonl#' + post.id,
          updatedAt: post.createdAt, text: post.text,
        });
        for (const target of post.attachments ?? []) associate(target, ref ? ids : null);
      }
    }
  }
  for (const name of ['attention-requests.json', 'attention.json']) {
    for (const item of record<AttentionItem[]>(path.join(root, name)) ?? []) {
      if (item.taskId) associate(item.resolvedPath || item.target, [item.taskId]);
    }
  }

  function walk(dir: string, inherited: string[] = []) {
    for (const name of children(dir)) {
      const file = path.join(dir, name);
      if (excluded.has(file)) continue;
      const ids = inherited.concat(Array.from(owners.get(file) ?? []));
      if (directory(file)) {
        walk(file, ids);
      } else if (/\.(?:md|markdown|txt|log)$/i.test(name)) {
        const artifactPath = path.relative(root, file);
        if (!scope(artifactPath, ids)) continue;
        const data = excerpt(file);
        if (!data) continue;
        const ref = scope(artifactPath + '\n' + data.text, ids);
        if (ref) result.push({ ...ref, kind: 'artifact', artifactPath, ...data });
      }
    }
  }
  walk(shared);
  return result;
}
