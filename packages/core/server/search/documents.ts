import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, isDisallowedWorkspaceRoot } from '../data-dir.js';
import { inferStateTaskSource } from '../storage.js';
import { resolveStreamStatePath } from '../workstreams.js';
import { TaskReferences } from './references.js';
import { taskLabel } from '../task-label.js';
import type {
  AttentionItem, HandoffRecord, LedgerRecord, PendingQuestionSet, TaskRecord, TaskSource, ThreadPost, WorkerRunMeta,
  WorkstreamState,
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
  const resolvedRoot = fs.realpathSync.native(workspaceRoot);
  const dataRoot = path.join(resolvedRoot, DATA_DIR);
  let stateFile: string;
  try {
    stateFile = resolveStreamStatePath(resolvedRoot);
  } catch {
    return;
  }
  const root = path.dirname(stateFile);
  const state = directory(root) && record<WorkstreamState>(stateFile);
  if (!state || typeof state !== 'object' || state.initialized === false) return;
  const source = inferStateTaskSource(state);
  if (state.taskSource !== undefined && state.taskSource !== source) return;
  return { root, dataRoot, source, state };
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
export function documents({ root, dataRoot, source, state }: Project) {
  const result: SearchDocument[] = [];
  const tasks = new Map<string, string>();
  const workers = new Map<string, string>();
  const references = new TaskReferences(state.githubProject);
  const shared = path.join(root, 'shared');
  const owners = new Map<string, Set<string>>();

  function localPath(target: string) {
    const relative = path.normalize(target.replace(/^(?:document|file):\/\//, '').split('#')[0]);
    if (relative.startsWith(DATA_DIR + '/')) return path.resolve(path.dirname(dataRoot), relative);
    return path.resolve(/^(shared|tasks)\//.test(relative) ? root : shared, relative);
  }

  function associate(target: string, id: string) {
    const file = localPath(target);
    const set = owners.get(file) ?? new Set<string>();
    set.add(id);
    owners.set(file, set);
  }

  const tasksDir = path.join(root, 'tasks');
  for (const id of children(tasksDir)) {
    const dir = path.join(tasksDir, id);
    if (!directory(dir)) continue;
    const task = record<TaskRecord>(path.join(dir, 'task.json'));
    if (!task || task.id !== id) continue;
    references.register(task);
    // Keep hidden links as exclusions even though their contents must never reach the index.
    for (const link of task.links ?? []) {
      if ('document' in link) associate(link.document.path, id);
      if ('experiment' in link) associate(link.experiment.path, id);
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

  function scope(ids: Iterable<string | null>) {
    let taskId: string | undefined;
    let workerId: string | undefined;
    for (const id of ids) {
      if (!id) return;
      const task = workers.get(id) ?? id;
      if (!tasks.has(task)) return;
      if (workers.has(id)) workerId = id;
      taskId ??= tasks.get(task);
    }
    return taskId ? { taskSource: source, taskId, workerId } : { taskSource: 'shared' as const };
  }

  function progress(text: string, updatedAt: string) {
    const ref = scope(references.inText(text));
    if (text && ref) result.push({ ...ref, kind: 'ledger', artifactPath: 'ledger/progress.json', updatedAt, text });
  }
  const ledgerDir = path.join(root, 'ledger');
  const ledger = directory(ledgerDir) && record<LedgerRecord>(path.join(ledgerDir, 'progress.json'));
  if (ledger) {
    progress(ledger.current, ledger.updatedAt);
    for (const item of ledger.history) progress(item.text, item.ts);
  }

  // Resolve ownership before emitting either a post or an artifact. Connected
  // discussions inherit the same restrictions regardless of JSONL order.
  type Group = {
    ids: Set<string | null>;
    docs: Omit<SearchDocument, 'taskSource'>[];
    neighbors: Set<Group>;
  };
  const groups = new Map<string, Group>();
  function group(key: string): Group {
    const existing = groups.get(key);
    if (existing) return existing;
    const value: Group = { ids: new Set(), docs: [], neighbors: new Set() };
    groups.set(key, value);
    return value;
  }
  function scan(node: Group, text: string) {
    for (const id of references.inText(text)) node.ids.add(id);
  }
  function link(a: Group, b: Group) {
    a.neighbors.add(b);
    b.neighbors.add(a);
  }

  // Inbox links still establish ownership after dismissal or resolution.
  // Only attach IDs, never notes, questions or answers.
  const thread = (id: string) => group('thread:' + id);
  type ThreadLink = Pick<PendingQuestionSet, 'taskId' | 'threadId'>;
  function linkThread({ threadId, taskId }: ThreadLink) {
    if (threadId && taskId) thread(threadId).ids.add(taskId);
  }
  for (const name of ['attention-requests.json', 'attention.json']) {
    for (const item of record<AttentionItem[]>(path.join(root, name)) ?? []) {
      if (!item.taskId) continue;
      linkThread(item);
      if (item.target) associate(item.target, item.taskId);
      if (item.resolvedPath) associate(item.resolvedPath, item.taskId);
    }
  }
  for (const item of record<ThreadLink[]>(path.join(root, 'pending-questions.json')) ?? []) {
    linkThread(item);
  }

  function artifact(file: string) {
    const node = group(file);
    scan(node, path.relative(root, file));
    for (let dir = file; dir.startsWith(shared + path.sep); dir = path.dirname(dir)) {
      for (const id of owners.get(dir) ?? []) node.ids.add(id);
    }
    return node;
  }

  function attach(discussion: Group, target: string) {
    if (/^https?:\/\//i.test(target) || /^(?:[\w.-]+\/[\w.-]+)?#\d+$/.test(target)) {
      scan(discussion, target);
      return;
    }
    const file = localPath(target);
    const relative = path.relative(root, file);
    if (relative.startsWith('tasks/')) {
      // Paths use internal directory IDs, even when the public label is ambiguous.
      const [, id, ...rest] = relative.split('/');
      discussion.ids.add(id);
      scan(discussion, rest.join('/'));
      return;
    }
    scan(discussion, target);
    if (relative.startsWith('shared/')) link(discussion, artifact(file));
  }

  const threads = path.join(root, 'threads.jsonl');
  if (fs.lstatSync(threads, { throwIfNoEntry: false })?.isFile()) {
    for (const line of fs.readFileSync(threads, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let post: ThreadPost;
      try {
        post = JSON.parse(line);
      } catch {
        continue; // A concurrent append may leave an incomplete final line.
      }
      const discussion = thread(post.threadId || post.id);
      for (const id of post.taskIds ?? []) discussion.ids.add(id);
      scan(discussion, post.text);
      for (const target of post.attachments ?? []) attach(discussion, target);
      discussion.docs.push({
        kind: 'ledger', artifactPath: 'threads.jsonl#' + post.id,
        updatedAt: post.createdAt, text: post.text,
      });
    }
  }

  function walk(dir: string, attachedDir?: Group) {
    for (const name of children(dir)) {
      const file = path.join(dir, name);
      if (directory(file)) {
        const folder = groups.get(file);
        if (folder && attachedDir) link(folder, attachedDir);
        walk(file, folder ?? attachedDir);
      } else if (/\.(?:md|markdown|txt|log)$/i.test(name)) {
        const node = artifact(file);
        if (attachedDir) link(node, attachedDir);
        if (!scope(node.ids)) continue;
        const data = excerpt(file);
        if (!data) continue;
        scan(node, data.text);
        node.docs.push({ kind: 'artifact', artifactPath: path.relative(root, file), ...data });
      }
    }
  }
  walk(shared);

  const seen = new Set<Group>();
  for (const node of groups.values()) {
    if (seen.has(node)) continue;
    const component = new Set([node]);
    for (const member of component) {
      seen.add(member);
      for (const neighbor of member.neighbors) component.add(neighbor);
    }
    const ref = scope(Array.from(component).flatMap(member => [...member.ids]));
    if (!ref) continue;
    for (const member of component) {
      for (const doc of member.docs) result.push({ ...ref, ...doc });
    }
  }
  return result;
}
