/** Messages the sidebar sends to the Orchestrator. Both hosts must word them the same. */
import { getHostDescriptor } from '../../core/server/host-types';
import type { MergeAndVerifyResult, TaskRecord, WorkerRunMeta } from '../types';
import type { BackendAction } from './inbox-actions';

export type BufferedInboxAnswer = {
  setId: string;
  taskId?: string | null;
  /** Captured at submission, before a board sync can reassign the local ID. */
  taskLabel?: string;
  answers: Array<{ header: string; question: string; answer: string | string[] }>;
};

export function workerReportMessage(worker: WorkerRunMeta, taskLabel: (taskId: string) => string): string {
  return `[Workstream Worker ${worker.status}] \`${taskLabel(worker.taskId)}\` — ${worker.workerId} (${worker.provider}/${worker.model}): ${worker.latestActivity || worker.failureReason || 'Finished.'}. Review handoff via list_workers / get_worker_logs and update task status.`;
}

const answerLabel = (answer: string | string[]) => (Array.isArray(answer) ? answer.join(', ') : answer);

/** One message for every buffered answer, so the Orchestrator takes a single turn. */
export function answersMessage(items: BufferedInboxAnswer[], taskLabel: (taskId: string) => string = id => id): string {
  const label = (item: BufferedInboxAnswer) => item.taskLabel ?? (item.taskId && taskLabel(item.taskId));
  if (items.length === 1) {
    const [item] = items;
    const lines = item.answers.map((a) => `- ${a.header}: ${answerLabel(a.answer)}`);
    const name = label(item);
    const task = name ? ` for \`${name}\`` : '';
    return `[Answered AskUser ${item.setId}${task}]\n${lines.join('\n')}`;
  }
  const lines = items.map((item, idx) => {
    const name = label(item);
    const head = name ? `\`${name}\` · ` : '';
    return `${idx + 1}. ${head}${item.answers.map((a) => `${a.header}: ${answerLabel(a.answer)}`).join('; ')}`;
  });
  return `[Answered ${items.length} Inbox Decisions]\n${lines.join('\n')}`;
}

/** The part of an `app_merge_and_verify` call that names what to deliver. */
export function mergeAndVerifyTarget(action: BackendAction): Record<string, unknown> {
  if (action.kind === 'pr') return { prNumbers: action.prNumbers, expectedRepo: action.expectedRepo };
  const { kind, ...rest } = action;
  return { ...rest, action: kind };
}

export function mergeFailureSummary(res: MergeAndVerifyResult | undefined, fallback: string): string {
  const failed = res?.verifyResults?.find((v) => v.exitCode !== 0);
  const reason = (res?.error || (failed ? `${failed.command} exited ${failed.exitCode}` : fallback))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    .replace(/[.。]+$/, '');
  const merged = res?.mergedPrs?.map((n) => `#${n}`).join(', ');
  return merged ? `${reason} (already merged: ${merged})` : reason;
}

/** What "Continue here" says in the conversation. The call returns the state of the work. */
export const takeOverMessage = (workspaceRoot: string): string =>
  `[Workstream] Continue this project here. Call take_over_workstream with workspaceRoot "${workspaceRoot}" and this conversation's ID, then tell me what is under way.`;

/** Older prompts have no host and were sent by Antigravity. */
export function hostProvider(host?: string) {
  return getHostDescriptor(host).brand;
}

export function hostName(host?: string): string {
  return getHostDescriptor(host).displayName;
}

type HostSnapshot = { host?: string; state: { orchestratorHost?: string | null } };

export function otherHostDescriptor(snapshot: HostSnapshot) {
  const { host, state: { orchestratorHost: holder } } = snapshot;
  if (!holder || !host || holder === host) return null;
  return getHostDescriptor(holder);
}

export function otherHostInfo(snapshot: HostSnapshot) {
  const host = otherHostDescriptor(snapshot);
  return host && { name: host.displayName, provider: host.brand } as const;
}

/** Only snapshots predating planPath need the original layout. Documents can be unrelated. */
export function taskPlanPath(task: Pick<TaskRecord, 'id' | 'planPath'>, workstreamDir: string): string {
  return task.planPath ?? `${workstreamDir}/tasks/${task.id}/plan.md`;
}
