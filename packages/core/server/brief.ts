import { HOST, isPluginCacheDir, pluginDataDir } from './data-dir.js';
import { getHostDescriptor } from './host-types.js';
import { otherOrchestrator } from './orchestrator.js';
import { BRIEF_BYTES, briefLedger, briefState, fitTaskPage, taskBrief, workerBrief, boundedList, jsonBytes, KiB, preview } from './mcp-frame.js';
import { jsonResult } from './mcp-result.js';
import { SELECT_PROJECT_HINT, type ProjectPicker } from './picker.js';
import { compareTasks, defaultGitHubProjectConfig, defaultLedger, listKnownProjects, type WorkstreamStore } from './storage.js';
import { taskLabels } from './task-label.js';
import { isTerminalStatus, statusColumns } from './task-status.js';
import { readWorkspaceManifest } from './workstreams.js';
import type { TaskRecord, WorkstreamSnapshot, WorkstreamBrief } from './types.js';

export type { TaskBrief, WorkstreamBrief } from './types.js';
export { BRIEF_BYTES, briefLedger, briefState, fitTaskPage, taskBrief, workerBrief } from './mcp-frame.js';

export function nonProjectMessage(dir: string): string {
  if (isPluginCacheDir(dir)) return `“${dir}”是插件缓存目录，请将真实仓库路径作为 workspaceRoot 传入。`;
  return `"${dir}" is a home, root, temp or system directory, not a project folder. Nothing was created. Pass the workspaceRoot of a specific project folder.`;
}

export function unboundState(): WorkstreamSnapshot['state'] {
  const now = new Date().toISOString();
  return {
    active: false, initialized: false, title: 'Workstream', workspaceRoot: '', workstreamDir: '',
    taskSource: 'native', githubProject: defaultGitHubProjectConfig(), createdAt: now, updatedAt: now,
  };
}

function elsewhereNote(store: WorkstreamStore): string {
  const other = otherOrchestrator(store);
  return other ? ` ${getHostDescriptor(other).displayName} orchestrates it now. To continue here, ask the user, then call take_over_workstream.` : '';
}

export function taskBoard(store: WorkstreamStore | undefined, tasks: TaskRecord[]) {
  const columns = store?.getStatusColumns(tasks) ?? statusColumns(null, []);
  const countsByStatus: Record<string, number> = Object.fromEntries(columns.map(c => [c.key, 0]));
  for (const { status } of tasks) countsByStatus[status] = (countsByStatus[status] ?? 0) + 1;
  const doneTasksTotal = countsByStatus.done ?? 0;
  const activeTasksTotal = tasks.length - doneTasksTotal - (countsByStatus.canceled ?? 0);
  return { columns, countsByStatus, totalTasks: tasks.length, activeTasksTotal, doneTasksTotal };
}

export function workstreamBriefResult(store?: WorkstreamStore, syncing = false, blockedDir?: string, picker?: ProjectPicker | null) {
  const source = store?.getState() ?? unboundState();
  const state = briefState(source, store?.isInitialized() ?? false, syncing);
  if (store && (picker || store.followProjectHost)) state.workspaceRoot = store.workspaceRoot;
  const allWorkers = store?.listAllWorkers() ?? [];
  const { tasks, workers, pendingQuestions, attentionItems } = store?.readActiveSourceView(allWorkers, { brief: true })
    ?? { tasks: [], workers: [], pendingQuestions: [], attentionItems: [] };
  const board = taskBoard(store, tasks);
  const label = taskLabels(tasks, source.githubProject);
  const activeTasks = tasks.filter(t => !isTerminalStatus(t.status)).sort(compareTasks).slice(0, 15).map(t => taskBrief(t, label));
  const { history, ...ledger } = briefLedger(store?.getLedger() ?? { ...defaultLedger(), current: '尚未绑定项目。' }, 3);
  let manifest = null;
  if (store) {
    try {
      manifest = readWorkspaceManifest(store.workspaceRoot);
    } catch {
      manifest = null;
    }
  }
  const currentStream = manifest
    ? manifest.streams.find((stream) => stream.id === (store?.workstreamId ?? manifest?.activeWorkstreamId)) ?? null
    : null;
  const otherStreams = manifest && manifest.streams.length > 1 && currentStream
    ? manifest.streams
        .filter((stream) => stream.id !== currentStream.id)
        .map((stream) => ({
          id: stream.id,
          name: stream.name,
          ...(stream.description && { description: stream.description }),
        }))
    : undefined;
  const brief: WorkstreamBrief = {
    state, host: store?.hostDescriptor.id ?? HOST, pickerState: picker?.snapshot(store, allWorkers),
    ...(blockedDir !== undefined && { workspaceBlockedReason: 'non_project_dir' }),
    ...(currentStream && manifest && {
      workstream: {
        id: currentStream.id,
        name: currentStream.name,
        ...(currentStream.description && { description: currentStream.description }),
        active: currentStream.id === manifest.activeWorkstreamId,
      },
      ...(otherStreams && { otherWorkstreams: otherStreams }),
    }),
    ledger: { ...ledger, recentHistory: history }, board,
    activeTasks, activeTasksTruncated: board.activeTasksTotal > activeTasks.length,
    workers: workerBrief(workers, label),
    pendingQuestionsTotal: pendingQuestions.filter(q => q.status === 'pending').length,
    attentionItemsTotal: attentionItems.filter(a => !a.dismissed).length,
  };
  if (!state.active) {
    brief.knownProjects = boundedList(listKnownProjects(pluginDataDir())
      .map(({ workspaceRoot, title }) => ({ workspaceRoot, title: preview(title, 128) })), 4 * KiB);
  }

  const result = (text: string) => ({ ...jsonResult(text, brief), structuredContent: { ...brief } });
  if (blockedDir !== undefined) return result(nonProjectMessage(blockedDir));
  if (!store) return result(picker ? SELECT_PROJECT_HINT : '尚未绑定项目，请选择或打开项目。');
  if (!state.initialized) return result(`项目「${state.title}」尚未初始化，请先初始化 Workstream。`);

  const counts = preview(board.columns.filter(c => board.countsByStatus[c.key])
    .map(c => `${c.label} ${board.countsByStatus[c.key]}`).join('，'), 320);
  const streamOverview = brief.workstream
    ? `工作流「${preview(brief.workstream.name, 64)}」${brief.workstream.active ? '' : '（非当前激活）'}` +
      (brief.otherWorkstreams?.length
        ? `；其他工作流：${brief.otherWorkstreams.slice(0, 8).map((stream) =>
            `${preview(stream.name, 48)} (${stream.id})`).join('、')}${brief.otherWorkstreams.length > 8 ? ' 等' : ''}`
        : '') + '\n'
    : '';
  const overview = `「${state.title}」${state.taskSource} · ${ledger.progressEstimate}% ${preview(ledger.current, 160)}\n` +
    streamOverview +
    `共 ${board.totalTasks} 项，未完成 ${board.activeTasksTotal} 项。${counts}\n` +
    `Worker 共 ${workers.length} 个，运行 ${brief.workers.running}，排队 ${brief.workers.pending}，等待 ${brief.workers.waiting}，待复核 ${brief.workers.unreviewed}。` +
    (elsewhereNote(store) || (state.orchestratorHost ? ' 当前宿主负责编排。' : ' 尚未指定编排宿主。'));
  const next = '请确认跟进未完成任务还是新建任务。用 list_tasks 分页，read_task 查看详情，list_workers 复核交付。';
  const render = (lines: string[]) => result([overview, ...lines, next].join('\n'));

  // 从完整响应扣除固定部分，保留所有计数，再为 Worker 和任务分配空间。
  const active = brief.workers.active;
  brief.workers.active = [];
  brief.activeTasks = [];
  brief.board = { ...board, columns: [] };
  const budget = BRIEF_BYTES - jsonBytes(render([])) - 64;
  const workerReserve = Math.min(jsonBytes(active), KiB);
  const taskBudget = budget - workerReserve - (activeTasks.length ? 384 : 0);
  const { tasks: visible, ...metadata } = fitTaskPage(board.columns, activeTasks, taskBudget);
  brief.board = { ...board, ...metadata };
  brief.activeTasks = visible;
  brief.activeTasksTruncated = board.activeTasksTotal > brief.activeTasks.length;
  const lines = brief.activeTasks.map(t => `${t.id} [${t.status}/${t.priority}] ${preview(t.title, 72)}`);
  const remaining = BRIEF_BYTES - jsonBytes(render([])) - 32;
  const shown = boundedList(lines, remaining - workerReserve);
  brief.workers.active = boundedList(active, remaining - jsonBytes(shown));
  if (brief.workers.active.length < active.length) brief.workers.truncated = true;
  return render(shown);
}

export function buildWorkstreamBrief(store?: WorkstreamStore, syncing = false, blockedDir?: string): WorkstreamBrief {
  return workstreamBriefResult(store, syncing, blockedDir).structuredContent;
}
