import { type Readable, Writable } from 'node:stream';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { jsonBytes, jsonResult, KiB, TOOL_FRAME_BYTES } from './mcp-result.js';
import { hasWorkerResult } from './types.js';
import { isTerminalStatus, type StatusColumn } from './task-status.js';
import { eventWindow } from './workers/event-window.js';
import type {
  AttentionItem, HandoffRecord, LedgerRecord, PendingQuestionSet, TaskBrief, TaskRecord, TranscriptSegment,
  WorkerRunMeta, WorkerTranscript, WorkstreamBrief, WorkstreamSnapshot, WorkstreamState,
} from './types.js';

export { jsonBytes, KiB } from './mcp-result.js';

/** Budget the escaped string, including control characters. Never split a surrogate pair. */
export function preview(value: string, budget: number, tail = false): string {
  if (!value || jsonBytes(value) <= budget) return value;
  const slice = (n: number) => {
    const start = tail ? value.length - n : n;
    const split = /[\uDC00-\uDFFF]/.test(value.charAt(start));
    return tail ? '…' + value.slice(start + Number(split)) : value.slice(0, start - Number(split)) + '…';
  };
  let lo = 0;
  let hi = Math.min(value.length, budget);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (jsonBytes(slice(mid)) <= budget) lo = mid;
    else hi = mid - 1;
  }
  return slice(lo);
}

export function boundedList<T>(items: T[], budget: number, limit = Infinity, tail = false): T[] {
  let count = 0;
  let size = 2;
  while (count < items.length && count < limit) {
    size += jsonBytes(items[tail ? items.length - 1 - count : count]) + 1;
    if (size > budget) break;
    count++;
  }
  return tail ? items.slice(items.length - count) : items.slice(0, count);
}

// 为 JSON-RPC 信封、请求编号和换行预留空间。
export const BRIEF_BYTES = 8 * KiB - 192;

export function briefState(state: WorkstreamState, initialized: boolean, syncing: boolean): WorkstreamBrief['state'] {
  const { active, title, workspaceRoot, taskSource, orchestratorHost, orchestratorConversationId } = state;
  const { enabled, owner, repo, projectNumber, projectTitle } = state.githubProject;
  return {
    active, initialized, title: preview(title, 256), workspaceRoot, taskSource,
    orchestratorHost: orchestratorHost ?? null, orchestratorConversationId: orchestratorConversationId ?? null,
    githubProject: { enabled, owner, repo, projectNumber, projectTitle: projectTitle && preview(projectTitle, 160), syncing },
  };
}

export function briefLedger(ledger: LedgerRecord, limit: number): LedgerRecord {
  return {
    progressEstimate: ledger.progressEstimate, updatedAt: ledger.updatedAt, current: preview(ledger.current, 384),
    history: ledger.history.slice(-limit).map(({ ts, text }) => ({ ts, text: preview(text, 192) })),
  };
}

export function taskBrief(task: TaskRecord, label: (id: string) => string): TaskBrief {
  return {
    id: label(task.id), title: preview(task.title, 160), status: task.status, priority: task.priority ?? 'Medium',
    parentTaskId: task.parentTaskId ? label(task.parentTaskId) : null, stage: task.stage ?? null, updatedAt: task.updatedAt,
  };
}

// 简报与列表共用同一份预算。完整计数已经包含状态键，列说明不能挤掉当前页的首条任务。
export function fitTaskPage<T extends TaskBrief>(columns: StatusColumn[], rows: T[], budget: number) {
  const columnBytes = jsonBytes(columns);
  if (columnBytes + jsonBytes(rows) <= budget) return { columns, tasks: rows };
  const columnBudget = Math.min(KiB, budget - jsonBytes(rows.slice(0, 1)));
  if (columnBytes <= columnBudget) return { columns, tasks: fitTaskRows(rows, budget - columnBytes) };

  const keys = new Set(rows.map(row => row.status));
  const compact = columns.map(({ key, label, writable, unset }) =>
    ({ key, label: preview(label, 64), writable, unset }))
    .sort((a, b) => Number(keys.has(b.key)) - Number(keys.has(a.key)));
  const visible = boundedList(compact, columnBudget);
  return { columns: visible, columnsTruncated: true, tasks: fitTaskRows(rows, budget - jsonBytes(visible)) };
}

// 优先保留整页和可回查的标识符。只有缩短标题仍超出预算时才减少行数。
function fitTaskRows<T extends TaskBrief>(rows: T[], budget: number): T[] {
  const excess = jsonBytes(rows) - budget;
  if (!rows.length || excess <= 0) return rows;
  const titleBytes = rows.reduce((sum, t) => sum + jsonBytes(t.title), 0);
  const perTitle = Math.max(32, Math.floor((titleBytes - excess) / rows.length));
  const shortened = rows.map(t => ({ ...t, title: preview(t.title, perTitle) }));
  const visible = boundedList(shortened, budget);
  // 即使单条不可裁剪的标识符超过预算，也必须让调用方能推进 offset。
  return visible.length ? visible : shortened.slice(0, 1);
}

export function workerBrief(workers: WorkerRunMeta[], label: (id: string) => string): WorkstreamBrief['workers'] {
  const active = workers.filter(w => workerPriority(w) <= 1).sort((a, b) => workerPriority(a) - workerPriority(b));
  return {
    total: workers.length,
    running: active.filter(w => w.status === 'running').length,
    pending: active.filter(w => w.status === 'pending').length,
    waiting: active.filter(w => w.status === 'waiting').length,
    unreviewed: active.filter(hasWorkerResult).length,
    active: active.map(({ workerId, taskId, status, role, provider }) =>
      ({ workerId, taskId: label(taskId), status, role, provider })),
  };
}

function summaryLinks(links: TaskRecord['links']) {
  const budget = 512;
  if (jsonBytes(links) <= budget) return links;
  // Preserve whole URLs. Skip an oversized entry so it cannot hide later PRs.
  const selected: TaskRecord['links'] = [];
  let size = 2;
  for (const pr of [true, false]) {
    for (const link of links) {
      if (('pr_url' in link) !== pr) continue;
      const bytes = jsonBytes(link) + (selected.length ? 1 : 0);
      if (size + bytes > budget) continue;
      selected.push(link);
      size += bytes;
    }
  }
  return selected;
}

function milestoneOnlyFields(fields: TaskRecord['fields'] | undefined): TaskRecord['fields'] | undefined {
  const milestone = fields?.milestone;
  return typeof milestone === 'boolean' ? { milestone } : undefined;
}

export function taskSummary(task: TaskRecord) {
  const links = summaryLinks(task.links ?? []);
  const { fields: originalFields, ...rest } = task;
  const fields = originalFields === undefined
    ? undefined
    : jsonBytes(originalFields) <= 256 ? originalFields : milestoneOnlyFields(originalFields);
  return {
    ...rest, title: preview(task.title, 256), notes: preview(task.notes, 200),
    ...(fields === undefined ? {} : { fields }),
    links, ...(links.length < task.links?.length && { linksCompacted: true }),
  };
}

export function workerSummary(worker: WorkerRunMeta) {
  return {
    ...worker, title: preview(worker.title, 256), nativeSubagentBrief: null,
    latestActivity: worker.latestActivity && preview(worker.latestActivity, 256, true),
  };
}

export function handoffSummary(record: HandoffRecord): HandoffRecord {
  const h = record.handoff;
  if (!h) return record;
  return {
    ...record,
    handoff: {
      salientSummary: preview(h.salientSummary, 384),
      whatWasImplemented: preview(h.whatWasImplemented, 192),
      whatWasLeftUndone: preview(h.whatWasLeftUndone, 128),
      verification: { commandsRun: [] },
      discoveredIssues: (h.discoveredIssues ?? []).slice(0, 3).map(issue => ({
        severity: issue.severity, description: preview(issue.description, 128),
      })),
    },
  };
}

function compactInbox(pending: PendingQuestionSet[]) {
  const budget = 96 * KiB;
  if (jsonBytes(pending) <= budget) return pending;

  // Both sidebars flush buffered replies when the last visible decision is
  // answered. Leave room for at least two cards if there are more to answer.
  const perCard = Math.min(budget / 3, Math.max(2 * KiB, budget / pending.length - 1));
  const cards = pending.map(set => {
    if (jsonBytes(set) <= perCard) return set;
    const card = {
      ...set, truncated: true,
      questions: set.questions.map(q => {
        const context = preview(q.context, 1024);
        return context === q.context && q.detailedContext === undefined
          ? q : { ...q, context, detailedContext: undefined, compacted: true };
      }),
    };
    // Preserve the exact question, choices and merge metadata for answer validation.
    if (jsonBytes(card) <= budget / 3) return card;
    // Never offer a partial choice or approval. A preview cannot match the stored question.
    return {
      id: set.id, status: set.status, createdAt: set.createdAt, owner: preview(set.owner, 128),
      taskId: set.taskId, truncated: true,
      questions: [{
        header: set.questions[0].header, question: '… ' + preview(set.questions[0].question, 512),
        context: 'Question too large. Ask the orchestrator to shorten it.', options: [], compacted: true,
      }],
    };
  });
  return boundedList(cards, budget, Infinity, true);
}

function compactAttention(items: AttentionItem[]) {
  // The store prepends new requests. Keep the newest document and its open
  // target intact even when its note alone exceeds the list budget.
  const budget = 8 * KiB;
  const result: AttentionItem[] = [];
  let remaining = budget - 2;
  for (const item of items) {
    let entry = item;
    if (jsonBytes(item) + 1 > remaining) {
      const summary = { ...item, note: preview(item.note, 1024), truncated: true };
      if (jsonBytes(summary) + 1 > remaining) {
        if (result.length) break;
        // Only pathological paths can exhaust the budget without the note.
        // Never turn a shortened path into a clickable file target.
        summary.target = preview(item.target, 512);
        if (jsonBytes(summary) + 1 > remaining) summary.resolvedPath = '';
      }
      entry = summary;
    }
    result.push(entry);
    remaining -= jsonBytes(entry) + 1;
  }
  return result;
}

export function workerPriority(w: WorkerRunMeta) {
  if (w.status === 'running' || w.status === 'waiting' || w.status === 'pending') return 0;
  if (hasWorkerResult(w) && !w.orchestratorNotified) return 1;
  return w.archived ? 3 : 2;
}

export function compactSnapshot(snap: WorkstreamSnapshot) {
  const { tasks, workers, handoffs, sharedFiles, threads, ledger } = snap;
  const files = boundedList(sharedFiles, 32 * KiB, 150);
  const pending = snap.pendingQuestions.filter(q => q.status === 'pending');
  const attention = snap.attentionItems.filter(item => !item.dismissed);
  const base = {
    ...snap, attentionItemsTotal: attention.length, pendingQuestionsTotal: pending.length,
    sharedFiles: files, sharedFilesTotal: sharedFiles.length,
  };
  if (jsonBytes(base) < 460 * KiB) {
    return files.length === sharedFiles.length ? base :
      { ...base, truncated: true, hint: 'Only the latest shared files are shown.' };
  }
  const pendingQuestions = compactInbox(pending);
  const prioritized = [...workers].sort((a, b) => workerPriority(a) - workerPriority(b));
  const important = prioritized.filter(w => workerPriority(w) <= 1);
  const related = new Set(important.map(w => w.taskId));
  for (const q of pending) if (q.taskId) related.add(q.taskId);
  type SnapshotTask = WorkstreamSnapshot['tasks'][number];
  const activeTasks = tasks.filter(t => related.has(t.id) || !isTerminalStatus(t.status));
  const history = tasks.filter(t => !related.has(t.id) && isTerminalStatus(t.status));
  const core = {
    ...base,
    state: { ...snap.state, title: preview(snap.state.title, 512) },
    tasks: [], tasksTotal: tasks.length,
    workers: [], workersTotal: workers.length,
    handoffs: {}, handoffsTotal: Object.keys(handoffs).length,
    pendingQuestions,
    knownProjects: boundedList(snap.knownProjects ?? [], 24 * KiB),
    attentionItems: compactAttention(attention),
    threads: boundedList(threads, 12 * KiB, 50, true),
    ledger: { ...ledger, current: preview(ledger.current, 2048), history: boundedList(ledger.history, 8 * KiB, 50, true) },
    truncated: true,
    hint: 'Snapshot summarized. Use read_task or list_workers with workerId for details.',
  };
  // Spend one shared budget on live work before admitting any history. Fixed
  // per-list quotas can evict a running worker even when the other list is empty.
  const available = 480 * KiB - jsonBytes(core);
  let live: WorkerRunMeta[] = important.map(workerSummary);
  let open = activeTasks.map(task => taskSummary(task) as SnapshotTask);
  if (jsonBytes(live) + jsonBytes(open) > available) {
    live = live.map(w => ({
      workerId: w.workerId, taskId: w.taskId, taskSource: w.taskSource, title: preview(w.title, 80),
      role: w.role, provider: w.provider, native: w.native, model: preview(w.model, 128),
      reasoningEffort: w.reasoningEffort, status: w.status, failureReason: w.failureReason,
      orchestratorNotified: w.orchestratorNotified, archived: w.archived, finishedAt: w.finishedAt,
      createdAt: w.createdAt, turnStartedAt: w.turnStartedAt, updatedAt: w.updatedAt,
    }));
    open = open.map((t): SnapshotTask => {
      const { fields: _fields, ...rest } = t;
      const fields = milestoneOnlyFields(t.fields);
      return {
        ...rest,
        title: preview(t.title, 80),
        notes: '',
        ...(fields === undefined ? {} : { fields }),
      } as SnapshotTask;
    });
  }
  // If even compact active records exceed a single frame, keep worker/task pairs together.
  const byTask = new Map(open.map(t => [t.id, t]));
  const selectedTasks = new Map<string, SnapshotTask>();
  const selectedWorkers: WorkerRunMeta[] = [];
  let remaining = available;
  function include(taskId: string, worker?: WorkerRunMeta) {
    const task = !selectedTasks.has(taskId) && byTask.get(taskId);
    const size = (task ? jsonBytes(task) + 1 : 0) + (worker ? jsonBytes(worker) + 1 : 0);
    if (size > remaining) return;
    remaining -= size;
    if (task) selectedTasks.set(taskId, task);
    if (worker) selectedWorkers.push(worker);
  }
  for (const worker of live) include(worker.taskId, worker);
  for (const id of related) include(id);
  for (const task of open) include(task.id);
  const complete = selectedTasks.size === open.length && selectedWorkers.length === live.length;
  const pastTasks = complete
    ? boundedList(history.map(task => taskSummary(task) as SnapshotTask), remaining * 0.42, Infinity, true)
    : [];
  remaining -= jsonBytes(pastTasks);
  const pastWorkers = complete ? boundedList(prioritized.slice(live.length).map(workerSummary), remaining * 0.62) : [];
  remaining -= jsonBytes(pastWorkers);
  for (const task of pastTasks) selectedTasks.set(task.id, task);
  selectedWorkers.push(...pastWorkers);
  const summaries = selectedWorkers.flatMap(w => {
    const record = handoffs[w.workerId];
    return record ? [[w.workerId, handoffSummary(record)] as const] : [];
  });
  return {
    ...core, tasks: tasks.flatMap(t => selectedTasks.get(t.id) ?? []), workers: selectedWorkers,
    handoffs: Object.fromEntries(boundedList(summaries, remaining)),
  };
}

// A local write can succeed while the GitHub update fails. Keep both outcomes
// even if the task notes or the GitHub diagnostic alone exceed the frame limit.
function truncatedResult(data: unknown, hint: string) {
  const source = data as { pickerState?: WorkstreamSnapshot['pickerState']; worker?: WorkerRunMeta; task?: TaskRecord; syncError?: string | null; planPath?: string } | undefined;
  const task = source?.task;
  const worker = source?.worker;
  const syncError = source?.syncError && preview(source.syncError, 2 * KiB);
  const text = [worker && `${worker.workerId} (${worker.status})`, task && `${task.id} (${task.status})`, syncError, hint].filter(Boolean).join('\n');
  const summary = task && taskSummary(task);
  return jsonResult(text, {
    truncated: true, hint, syncError,
    // 即使最终信封因超长请求 ID 等原因再次截断，仍保留项目锁。
    pickerState: source?.pickerState,
    worker: worker && {
      workerId: worker.workerId, taskId: worker.taskId, provider: worker.provider, status: worker.status,
    },
    task: summary && jsonBytes(summary) > 8 * KiB
      ? { id: summary.id, status: summary.status, title: summary.title, linksCompacted: true }
      : summary,
    planPath: source?.planPath,
  });
}

// Inspect the SDK's final envelope, including errors, id, JSON escaping and the newline.
// The indivisible HTML resource has its own limit. Never send a partial page.
export class FrameLimitedTransport extends StdioServerTransport {
  private readonly acknowledgements = new Map<string | number, () => void>();
  private readonly writes = new Set<(error: Error) => void>();
  private closed?: Error;

  constructor(input: Readable = process.stdin, output: Writable = process.stdout) {
    // The SDK resolves immediately when write() returns true, even if the write
    // later fails. Force it to wait for drain after the actual stdout callback.
    const sink = new Writable({
      highWaterMark: 1,
      write(chunk, _encoding, done) { output.write(chunk, done); },
    });
    super(input, sink);
    const disconnected = (error?: Error) => this.disconnect(error);
    sink.once('error', disconnected);
    output.once('error', disconnected);
    output.once('close', disconnected);
    input.once('error', disconnected);
    input.once('end', disconnected);
    input.once('close', disconnected);
  }

  private disconnect(error = new Error('MCP transport closed')) {
    this.closed ??= error;
    this.acknowledgements.clear();
    // A failed stream may never emit the drain that the SDK is waiting for.
    for (const reject of this.writes) reject(this.closed);
    this.writes.clear();
  }

  override close() {
    this.disconnect();
    return super.close();
  }

  afterSend(request: { requestId: string | number; signal: AbortSignal }, callback: () => void) {
    if (this.closed || request.signal.aborted) return;
    this.acknowledgements.set(request.requestId, () => {
      if (!request.signal.aborted) callback();
    });
    request.signal.addEventListener('abort', () => this.acknowledgements.delete(request.requestId), { once: true });
  }

  private writeFrame(message: JSONRPCMessage) {
    return new Promise<void>((resolve, reject) => {
      if (this.closed) return reject(this.closed);
      this.writes.add(reject);
      super.send(message).then(() => {
        this.writes.delete(reject);
        resolve();
      }, error => this.disconnect(error));
    });
  }

  override async send(message: JSONRPCMessage) {
    const result = 'result' in message ? message.result : undefined;
    const resource = result && 'contents' in result;
    const id = 'id' in message && !('method' in message) ? message.id : undefined;
    const acknowledge = id === undefined ? undefined : this.acknowledgements.get(id);
    if (id !== undefined) this.acknowledgements.delete(id);
    if (jsonBytes(message) + 1 < (resource ? 1024 * KiB : TOOL_FRAME_BYTES)) {
      await this.writeFrame(message);
      if (!this.closed && result && !result.isError) acknowledge?.();
      return;
    }

    const hint = 'Response truncated to protect the MCP connection. Request a smaller selection.';
    if (id !== undefined) {
      const fallback: JSONRPCMessage = result && 'content' in result
        ? { jsonrpc: '2.0', id, result: {
          ...truncatedResult(result.structuredContent, hint),
          isError: result.isError,
        } }
        : { jsonrpc: '2.0', id, error: { code: -32603, message: hint, data: { truncated: true } } };
      if (jsonBytes(fallback) + 1 < TOOL_FRAME_BYTES) return this.writeFrame(fallback);

      // A large request ID may leave room only for the mandatory error fields.
      for (const message of ['Truncated', '']) {
        const minimal: JSONRPCMessage = { jsonrpc: '2.0', id, error: { code: -32603, message } };
        if (jsonBytes(minimal) + 1 < TOOL_FRAME_BYTES) return this.writeFrame(minimal);
      }
    }
    return this.writeFrame({ jsonrpc: '2.0', error: { code: -32600, message: hint } });
  }
}

export function logTail(file: string, tail: number, maxBytes: number) {
  const window = eventWindow(file, 256 * KiB, true);
  const lines: string[] = [];
  let remaining = maxBytes;
  let truncated = window.truncated;
  for (let i = window.lines.length - 1; i >= 0; i--) {
    const line = window.lines[i];
    if (!line.trim()) continue;
    if (lines.length >= tail || remaining < 48) {
      truncated = true;
      break;
    }
    const limit = Math.min(remaining, 8 * KiB);
    const clipped = (i === 0 && window.partial) || Buffer.byteLength(line) > limit;
    const text = clipped ? JSON.stringify({ truncated: true, preview: preview(line, limit - 32, true) }) : line;
    truncated ||= clipped;
    lines.push(text);
    remaining -= Buffer.byteLength(text) + 1;
  }
  return { lines: lines.reverse(), truncated };
}

export function compactTranscript(input: WorkerTranscript & { truncated?: boolean }) {
  if (input.rounds.length <= 64 && input.entries.length <= 500 && jsonBytes(input) <= 320 * KiB) return input;
  const rounds = input.rounds.slice(-64);
  const last = rounds.at(-1);
  if (last && jsonBytes([last]) >= 240 * KiB) {
    const segments = last.segments.slice(-100).map((s): TranscriptSegment =>
      s.kind === 'activity' ? { ...s, steps: boundedList(s.steps, 24 * KiB, 50, true) }
        : { ...s, text: preview(s.text, 96 * KiB, true) });
    rounds[rounds.length - 1] = {
      ...last,
      prompt: { ...last.prompt, text: preview(last.prompt.text, 12 * KiB) },
      segments: boundedList(segments, 190 * KiB, 100, true),
      producedFiles: boundedList(last.producedFiles, 16 * KiB),
    };
  }
  const entries = input.entries.slice(-500);
  const final = entries.at(-1);
  if (final && 'text' in final) entries[entries.length - 1] = { ...final, text: preview(final.text, 48 * KiB, true) };
  return {
    ...input, truncated: true,
    rounds: boundedList(rounds, 240 * KiB, 64, true),
    entries: boundedList(entries, 64 * KiB, 500, true),
    producedFiles: boundedList(input.producedFiles, 16 * KiB),
  };
}
