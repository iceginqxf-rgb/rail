import { STANDARD_STATUSES } from '../../core/server/task-status';
import type { TaskRecord, TaskStatus, WorkerRunMeta } from '../types';

export const UNASSIGNED_AGENT_ID = '__unassigned__';

export type TaskSortField = 'updatedAt' | 'createdAt';
export type TaskSortDirection = 'desc' | 'asc';

export const STATUS_FILTER_ORDER = STANDARD_STATUSES;

export interface TaskFilterState {
  statuses: TaskStatus[];
  excludedStatuses?: TaskStatus[];
  agentIds: string[];
  sortField: TaskSortField;
  sortDirection: TaskSortDirection;
  query: string;
}

/**
 * Collect every agent identity linked to a task: worker run ids plus
 * session_ids from task.links, deduplicated. Returns
 * [UNASSIGNED_AGENT_ID] when nothing is linked.
 */
export function getTaskAgentIds(
  task: TaskRecord,
  workersByTask: Map<string, WorkerRunMeta[]>
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  for (const w of workersByTask.get(task.id) || []) push(w.workerId);
  for (const link of task.links) {
    if ('session_id' in link) push(link.session_id);
  }

  return ids.length > 0 ? ids : [UNASSIGNED_AGENT_ID];
}

function taskMatchesText(task: TaskRecord, query: string): boolean {
  if (!query) return true;
  return (
    task.id.toLowerCase().includes(query) ||
    (task.githubIssue ? `#${task.githubIssue.number}`.includes(query) : false) ||
    task.title.toLowerCase().includes(query) ||
    (task.notes || '').toLowerCase().includes(query)
  );
}

function taskMatchesAgents(
  agentIds: string[],
  task: TaskRecord,
  workersByTask: Map<string, WorkerRunMeta[]>
): boolean {
  if (agentIds.length === 0) return true;
  const own = getTaskAgentIds(task, workersByTask);
  return agentIds.some((id) => own.includes(id));
}

/**
 * Real-time per-status counts under the current query + agent selection.
 * The `statuses` selection itself is ignored so checkboxes can be toggled
 * without collapsing the menu to a single state.
 */
export function computeStatusCounts(
  tasks: TaskRecord[],
  workersByTask: Map<string, WorkerRunMeta[]>,
  opts: { agentIds: string[]; query: string; keys?: readonly TaskStatus[] }
): Record<TaskStatus, number> {
  const q = opts.query.trim().toLowerCase();
  const counts: Record<TaskStatus, number> = Object.create(null);
  for (const key of opts.keys ?? STANDARD_STATUSES) counts[key] = 0;
  for (const task of tasks) {
    if (!taskMatchesText(task, q) || !taskMatchesAgents(opts.agentIds, task, workersByTask)) continue;
    counts[task.status] = (counts[task.status] ?? 0) + 1;
  }
  return counts;
}

/**
 * Real-time per-agent counts under the current query + status selection.
 * `unassigned` counts tasks with no linked worker/session; `byWorkerId`
 * counts every workerId appearing in workersByTask plus session_id links.
 */
export function computeAgentCounts(
  tasks: TaskRecord[],
  workersByTask: Map<string, WorkerRunMeta[]>,
  opts: { statuses: TaskStatus[]; excludedStatuses?: TaskStatus[]; query: string }
): { unassigned: number; byWorkerId: Record<string, number> } {
  const q = opts.query.trim().toLowerCase();
  const statuses = opts.statuses;
  const excludedStatuses = opts.excludedStatuses ?? [];
  const workerTotals = new Map<string, number>();
  let unassigned = 0;

  for (const task of tasks) {
    if (statuses.length > 0 && !statuses.includes(task.status)) continue;
    if (excludedStatuses.includes(task.status)) continue;
    if (!taskMatchesText(task, q)) continue;

    const agentIds = getTaskAgentIds(task, workersByTask);
    if (agentIds.length === 1 && agentIds[0] === UNASSIGNED_AGENT_ID) {
      unassigned += 1;
      continue;
    }
    for (const id of agentIds) {
      if (id === UNASSIGNED_AGENT_ID) continue;
      workerTotals.set(id, (workerTotals.get(id) || 0) + 1);
    }
  }

  const byWorkerId: Record<string, number> = {};
  for (const [id, count] of workerTotals) byWorkerId[id] = count;
  return { unassigned, byWorkerId };
}

/**
 * Workers that should appear in the Agent drill-down: those with at least
 * one linked task, or currently selected, sorted by most recent activity
 * (updatedAt || createdAt) descending.
 */
export function listFilterableAgents(
  workers: WorkerRunMeta[],
  totalByWorkerId: Record<string, number>,
  selectedAgentIds: string[]
): WorkerRunMeta[] {
  const selected = new Set(selectedAgentIds);
  return workers
    .filter(
      (w) => (totalByWorkerId[w.workerId] || 0) > 0 || selected.has(w.workerId)
    )
    .slice()
    .sort((a, b) => {
      const at = a.updatedAt || a.createdAt || '';
      const bt = b.updatedAt || b.createdAt || '';
      if (at !== bt) return bt.localeCompare(at);
      return a.workerId.localeCompare(b.workerId);
    });
}

/** A milestone is explicit, a parent of subtasks, or a MILE-N ID whose fields were compacted away. */
export function isMilestoneTask(task: TaskRecord, hasChildren: boolean): boolean {
  if (task.fields?.milestone === true || hasChildren) return true;
  return task.fields == null && !task.parentTaskId && /^MILE-\d+$/i.test(task.id);
}

function taskNumericId(taskId: string): number {
  const m = /^(?:(?:TASK|MILE)-?)?(\d+)$/i.exec(taskId.trim());
  return m ? parseInt(m[1], 10) : Number.MAX_SAFE_INTEGER;
}

function compareTaskIds(a: string, b: string): number {
  const na = taskNumericId(a);
  const nb = taskNumericId(b);
  if (na !== nb) return na - nb;
  return a.localeCompare(b);
}

/**
 * Apply query + multi-select statuses + multi-select agents and sort.
 * Empty arrays mean "all". Ties on the timestamp field fall back to the
 * numeric TASK-N suffix for deterministic ordering.
 */
export function filterAndSortTasks(
  tasks: TaskRecord[],
  workersByTask: Map<string, WorkerRunMeta[]>,
  state: TaskFilterState
): TaskRecord[] {
  const q = state.query.trim().toLowerCase();
  const excludedStatuses = state.excludedStatuses ?? [];
  const filtered = tasks.filter((t) => {
    if (state.statuses.length > 0 && !state.statuses.includes(t.status)) {
      return false;
    }
    if (excludedStatuses.includes(t.status)) return false;
    if (!taskMatchesText(t, q)) return false;
    return taskMatchesAgents(state.agentIds, t, workersByTask);
  });

  const field = state.sortField === 'createdAt' ? 'createdAt' : 'updatedAt';
  const dir = state.sortDirection === 'asc' ? 1 : -1;
  return filtered.slice().sort((a, b) => {
    const av = a[field] || '';
    const bv = b[field] || '';
    if (av !== bv) return av < bv ? -dir : dir;
    return compareTaskIds(a.id, b.id);
  });
}

export function countActiveFilters(opts: {
  statuses: TaskStatus[];
  excludedStatuses?: TaskStatus[];
  agentIds: string[];
}): number {
  return opts.statuses.length + (opts.excludedStatuses?.length ?? 0) + opts.agentIds.length;
}

export interface TaskStatusSelection {
  key: TaskStatus;
  label: string;
  operator?: 'is' | 'is_not';
}

export function buildTaskStatusSelection(
  columns: readonly { key: TaskStatus; label: string }[],
  selected: readonly TaskStatus[],
  excluded: readonly TaskStatus[]
): TaskStatusSelection[] {
  const labelFor = (key: TaskStatus) => columns.find((col) => col.key === key)?.label ?? key;
  return [
    ...selected.map((key) => ({ key, label: labelFor(key) })),
    ...excluded.map((key) => ({ key, label: labelFor(key), operator: 'is_not' as const })),
  ];
}

export function toggleTaskStatusFilter(
  selected: readonly TaskStatus[],
  excluded: readonly TaskStatus[],
  status: TaskStatus
): { selected: TaskStatus[]; excluded: TaskStatus[] } {
  if (excluded.includes(status)) {
    return { selected: [...selected], excluded: excluded.filter((key) => key !== status) };
  }
  return {
    selected: selected.includes(status)
      ? selected.filter((key) => key !== status)
      : [...selected, status],
    excluded: [...excluded],
  };
}
