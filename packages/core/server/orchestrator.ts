import { HOST, type OrchestratorHost } from './data-dir.js';
import { getHostDescriptor } from './host-types.js';
import { boundedList, preview, workerBrief } from './mcp-frame.js';
import { taskLabels } from './task-label.js';
import type { WorkstreamStore } from './storage.js';
import { hasWorkerResult, isNativeWorker, type WorkerRunMeta, type WorkstreamState } from './types.js';

/** The other host, while it orchestrates this project. A project nobody claimed yet is free. */
export function otherOrchestrator(store: WorkstreamStore): OrchestratorHost | null {
  return otherHost(store.getState());
}

function otherHost({ orchestratorHost }: WorkstreamState): OrchestratorHost | null {
  return orchestratorHost && orchestratorHost !== HOST ? orchestratorHost : null;
}

/**
 * One host at a time plans and delegates, or both would dispatch the same task. The first to do so
 * holds the project until the other one takes over. Looking, and the sidebar, are free to both.
 */
export function requireOrchestrator(store: WorkstreamStore): void {
  store.updateState((current) => {
    const other = otherHost(current);
    if (other) {
      throw new Error(`${getHostDescriptor(other).displayName} orchestrates this project now. Nothing was changed. Ask the user whether to continue here, and call take_over_workstream only after they agree.`);
    }
    return current.orchestratorHost ? null : { orchestratorHost: HOST };
  });
}

/** Opening can bind a conversation only when the other host does not own this project. */
export function claimOnOpen(store: WorkstreamStore, conversationId?: string, title?: string): WorkstreamState {
  return store.updateState((current) => ({
    active: true,
    ...(title && { title }),
    ...(conversationId && !otherHost(current) && {
      orchestratorHost: HOST, orchestratorConversationId: conversationId,
    }),
  }));
}

function classifyWorkers(workers: WorkerRunMeta[]) {
  const busy = workers.filter(w => w.status === 'running' || w.status === 'pending');
  const unreviewed = workers.filter(w => hasWorkerResult(w) && !w.orchestratorNotified);
  return { busy, unreviewed };
}

/** 传入整个项目的记录，不能用当前任务源的列表或截断快照判断。 */
export function evaluatePickerLock(
  currentHost: OrchestratorHost, selectedDirValid: boolean, state: WorkstreamState | undefined, workers: WorkerRunMeta[]
) {
  const { busy, unreviewed: results } = classifyWorkers(workers);
  // 已归档但尚未复核的结果仍需交接，但不阻止选仓。
  const unreviewed = results.filter(w => !w.archived);
  const locked = getHostDescriptor(currentHost).workspaceMode === 'picker' && selectedDirValid &&
    state?.orchestratorHost === currentHost && (busy.length > 0 || unreviewed.length > 0);
  const blockingSources = locked ? [...new Set([...busy, ...unreviewed].map(w => w.taskSource))] : [];
  const hidden = blockingSources.find(source => source !== state?.taskSource);
  const reason = locked
    ? `暂不能切换或断开项目。运行或排队中 ${busy.length} 个，待复核 ${unreviewed.length} 个。` +
      (hidden ? `请在「设置 → 任务源」切回 ${hidden}，用 list_workers 复核。` : '')
    : null;
  return { locked, reason, busyCount: busy.length, unreviewedCount: unreviewed.length, blockingSources };
}

// 各章节独立限额，整行保留 Worker 标识，省略明细时提示如何继续查询。
function section(title: string, lines: string[], budget: number, tool: string) {
  if (!lines.length) return '';
  const shown = boundedList(lines, budget);
  const omitted = lines.length - shown.length;
  if (omitted) shown.push(`…省略 ${omitted} 条，详见 ${tool}。`);
  return [title, ...shown].join('\n');
}

/** Moves the project to this host, and says what the new Orchestrator has to know. */
export function takeOver(store: WorkstreamStore, conversationId?: string) {
  let from: OrchestratorHost | null = null;
  const state = store.updateState((current) => {
    from = otherHost(current);
    // The hooks follow the conversation. Without an ID the former one must still stop being it.
    return {
      active: true, orchestratorHost: HOST,
      ...((from || conversationId) && { orchestratorConversationId: conversationId ?? null }),
    };
  });
  const { tasks, workers, pendingQuestions } = store.readActiveSourceView(undefined, { brief: true });
  const label = taskLabels(tasks, state.githubProject);
  const line = (w: WorkerRunMeta) => `- ${w.workerId} [${w.status}] ${preview(label(w.taskId), 96)} ${w.role}, ${w.provider}`;
  const { busy, unreviewed } = classifyWorkers(workers);
  const external = busy.filter(w => !isNativeWorker(w));
  const native = busy.filter(isNativeWorker);
  const open = tasks.filter(t => ['in_progress', 'in_review', 'staging'].includes(t.status));
  const questions = pendingQuestions.filter(q => q.status === 'pending');
  const summary = [
    from ? `Took over from ${getHostDescriptor(from).displayName}.` : `${getHostDescriptor(HOST).displayName} orchestrates this project.`,
    `运行或排队 ${busy.length} 个，待复核 ${unreviewed.length} 个，待答问题 ${questions.length} 组。`,
    section('Running CLI workers (attach a watcher to each)', external.map(line), 1280, 'list_workers'),
    section(`Native subagents of ${from ? getHostDescriptor(from).displayName : 'an earlier session'} (they cannot be continued here: wait for their handoff, or interrupt and dispatch again)`,
      native.map(line), 512, 'list_workers'),
    section('Results to review', unreviewed.map(line), 640, 'list_workers'),
    `Now: ${preview(store.getLedger().current, 256)}`,
    section('Tasks under way (read each plan.md before you continue)',
      open.map(t => `- ${label(t.id)} [${t.status}] ${preview(t.title, 96)}`), 1152, 'list_tasks'),
    section('Unanswered questions in the Inbox',
      questions.map(q => `- ${q.taskId ? `${label(q.taskId)} ` : ''}${preview(q.questions[0]?.question ?? q.id, 160)}`), 512, 'Inbox'),
    'What was only said in the other conversation is not recorded. Ask the user where the plans leave something open.',
  ].filter(Boolean).join('\n\n');
  return { summary, workers: workerBrief(workers, label) };
}
