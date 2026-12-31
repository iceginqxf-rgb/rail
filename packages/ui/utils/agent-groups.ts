import { hasWorkerResult, unexpectedInterruption } from '../../core/server/types';
/** Pure Agent grouping, shared by both sidebars and the node --test suite. */
import { isTerminalStatus } from '../../core/server/task-status';
import type { MessageKey, Translate } from '../i18n/translate';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';

export type TimeWindow = 'all' | '1h' | '4h' | '8h' | '1d' | '2d' | '7d';

const HOUR_MS = 3_600_000;

const TIME_WINDOW_CUTOFFS: Record<Exclude<TimeWindow, 'all'>, number> = {
  '1h': HOUR_MS,
  '4h': 4 * HOUR_MS,
  '8h': 8 * HOUR_MS,
  '1d': 24 * HOUR_MS,
  '2d': 48 * HOUR_MS,
  '7d': 7 * 24 * HOUR_MS,
};

export const TIME_WINDOW_LABEL_KEYS: Record<TimeWindow, MessageKey> = {
  all: 'agents.window.all',
  '1h': 'agents.window.1h',
  '4h': 'agents.window.4h',
  '8h': 'agents.window.8h',
  '1d': 'agents.window.1d',
  '2d': 'agents.window.2d',
  '7d': 'agents.window.7d',
};

export const TIME_WINDOW_OPTIONS: TimeWindow[] = [
  'all',
  '1h',
  '4h',
  '8h',
  '1d',
  '2d',
  '7d',
];

// Shared cutoff check for idle/archived time-window filters: a worker matches
// when its last activity (updatedAt, falling back to createdAt) is within the
// window. Unparseable timestamps never match a bounded window.
export function matchesTimeWindow(w: WorkerRunMeta, window: TimeWindow): boolean {
  if (window === 'all') return true;
  const ts = new Date(w.updatedAt || w.createdAt).getTime();
  return Number.isFinite(ts) && Date.now() - ts <= TIME_WINDOW_CUTOFFS[window];
}

export function agentGroupingContext({ tasks, pendingQuestions }: WorkstreamSnapshot) {
  const taskStatusMap = new Map(tasks.map((task) => [task.id, task.status]));
  const waitingTaskSet = new Set<string>();
  for (const question of pendingQuestions) {
    if (question.status === 'pending' && question.taskId) waitingTaskSet.add(question.taskId);
  }
  return { taskStatusMap, waitingTaskSet };
}

function bucketAgents(workers: WorkerRunMeta[], taskStatusMap: Map<string, string>, waitingTaskSet: Set<string>) {
  const buckets: Record<'waiting' | 'running' | 'idle' | 'archived', WorkerRunMeta[]> = {
    waiting: [], running: [], idle: [], archived: [],
  };
  for (const w of workers) {
    if (w.archived) {
      buckets.archived.push(w);
    } else if (
      w.status === 'waiting' ||
      waitingTaskSet.has(w.taskId) ||
      (hasWorkerResult(w) && !w.orchestratorNotified)
    ) {
      buckets.waiting.push(w);
    } else if (w.status === 'running' || w.status === 'pending') {
      buckets.running.push(w);
    } else if (w.archived !== false && isTerminalStatus(taskStatusMap.get(w.taskId))) {
      buckets.archived.push(w);
    } else {
      buckets.idle.push(w);
    }
  }
  return buckets;
}

export function countActiveAgents(snapshot: WorkstreamSnapshot) {
  const { taskStatusMap, waitingTaskSet } = agentGroupingContext(snapshot);
  const { waiting, running } = bucketAgents(snapshot.workers, taskStatusMap, waitingTaskSet);
  return { waitingCount: waiting.length, runningCount: running.length };
}

// Pure bucketing shared by the component and tests: splits the filtered worker
// list into waiting/running/idle/archived groups, applying the per-group
// time-window cutoffs. Groups keep their slot whenever the pre-filter pool is
// non-empty so the header (and its filter) stays reachable when a window
// narrows items to zero.
export function computeAgentGroups(
  workers: WorkerRunMeta[],
  taskStatusMap: Map<string, string>,
  waitingTaskSet: Set<string>,
  idleWindow: TimeWindow,
  archivedWindow: TimeWindow,
  t?: (key: MessageKey) => string
) {
  const { waiting, running, idle: idleAll, archived: archivedAll } =
    bucketAgents(workers, taskStatusMap, waitingTaskSet);
  const idle = idleAll.filter((w) => matchesTimeWindow(w, idleWindow));
  const archived = archivedAll.filter((w) => matchesTimeWindow(w, archivedWindow));

  const groups = [
    { key: 'waiting', label: t ? t('agents.group.waiting') : 'Waiting on you', items: waiting, tone: 'active' as const },
    { key: 'running', label: t ? t('agents.group.running') : 'Running', items: running, tone: 'active' as const },
    { key: 'idle', label: t ? t('agents.group.idle') : 'Idle', items: idle, tone: 'quiet' as const },
    { key: 'archived', label: t ? t('agents.group.archived') : 'Archived', items: archived, tone: 'quiet' as const },
  ].filter(
    (g) =>
      g.items.length > 0 ||
      (g.key === 'idle' && idleAll.length > 0) ||
      (g.key === 'archived' && archivedAll.length > 0)
  );
  return { groups, idleAllCount: idleAll.length, archivedAllCount: archivedAll.length };
}

function isUnreviewedFailure(w: WorkerRunMeta) {
  return (w.status === 'failed' || unexpectedInterruption(w)) && !w.orchestratorNotified;
}

function isWaveAnchor(w: WorkerRunMeta) {
  return w.status === 'running' || isUnreviewedFailure(w);
}

function turnStart(w: WorkerRunMeta) {
  return w.turnStartedAt ?? w.createdAt;
}

function isLaterTurn(w: WorkerRunMeta, prev: WorkerRunMeta) {
  return turnStart(w) === turnStart(prev)
    ? (w.updatedAt ?? '') > (prev.updatedAt ?? '')
    : turnStart(w) > turnStart(prev);
}

export function getWaveState(snapshot: Pick<WorkstreamSnapshot, 'tasks' | 'workers'>) {
  const statuses = new Map(snapshot.tasks.map(t => [t.id, t.status]));
  const latest = new Map<string, WorkerRunMeta>();
  for (const w of snapshot.workers) {
    if (w.archived) continue;
    const anchor = isWaveAnchor(w);
    if (!anchor && (w.status !== 'completed' || isTerminalStatus(statuses.get(w.taskId)))) continue;
    // 同任务的已完成复核不能遮蔽运行或待复核失败，优先级相同时选最近一轮。
    const prev = latest.get(w.taskId);
    if (!prev || (anchor !== isWaveAnchor(prev) ? anchor : isLaterTurn(w, prev))) latest.set(w.taskId, w);
  }

  const activeWorkers: WorkerRunMeta[] = [];
  const intervals = [];
  for (const worker of latest.values()) {
    const start = Date.parse(turnStart(worker));
    const end = worker.status === 'running' ? Infinity : Date.parse(worker.finishedAt || turnStart(worker));
    if (!Number.isFinite(start) || !(end >= start)) {
      // 时间不明的锚点单独显示，不能借此连入历史记录。
      if (isWaveAnchor(worker)) activeWorkers.push(worker);
      continue;
    }
    intervals.push({ worker, start, end });
  }
  intervals.sort((a, b) => a.start - b.start);

  // 闭区间按起点扫描，整条重叠链中存在锚点才保留该组。
  let group: WorkerRunMeta[] = [];
  let end = -Infinity;
  const appendAnchored = () => {
    if (group.some(isWaveAnchor)) {
      for (const w of group) activeWorkers.push(w);
    }
  };
  for (const interval of intervals) {
    if (interval.start > end) {
      appendAnchored();
      group = [];
    }
    group.push(interval.worker);
    end = Math.max(end, interval.end);
  }
  appendAnchored();
  const done = activeWorkers.filter(w => w.status === 'completed').length;
  return { activeWorkers, done, hasFailed: activeWorkers.some(isUnreviewedFailure), visible: activeWorkers.length > 0 };
}

export function waveLabel(
  { activeWorkers, hasFailed, done }: ReturnType<typeof getWaveState>,
  t: Translate,
  taskLabel: (id: string) => string
) {
  const [only] = activeWorkers;
  return hasFailed && only && activeWorkers.length === 1
    ? t('wave.failedTask', { taskId: taskLabel(only.taskId) })
    : t('wave.waveProgress', { done, total: activeWorkers.length });
}

export function workerStatusLabelKey(status: WorkerRunMeta['status']): MessageKey {
  switch (status) {
    case 'running':
      return 'wave.running';
    case 'completed':
      return 'wave.done';
    case 'failed':
      return 'wave.failed';
    case 'interrupted':
      return 'session.status.interrupted';
    case 'waiting':
      return 'wave.waiting';
    default:
      return 'wave.pending';
  }
}
