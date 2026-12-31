/**
 * Pure view logic for the agent conversation, shared between the Vite UI bundle
 * and the node --test suite.
 */
import type {
  HandoffRecord,
  TranscriptActionKind,
  TranscriptRound,
  TranscriptSegment,
  TranscriptWorkStep,
  WorkerRunMeta,
} from '../types';
import { stripRawHandoffJson } from './handoff-display';

export type ReplyState = 'running' | 'completed' | 'failed' | 'interrupted';

export function replyState(
  round: TranscriptRound,
  isLast: boolean,
  workerStatus: WorkerRunMeta['status']
): ReplyState {
  if (!isLast) return round.status ?? 'completed';
  if (workerStatus === 'completed' || workerStatus === 'failed' || workerStatus === 'interrupted') {
    return workerStatus;
  }
  return 'running';
}

/** Keep every sender on the same local 24-hour clock, including in 12-hour locales. */
export function messageTime(ts?: string): string {
  if (!ts) return '';
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '';
  return [date.getHours(), date.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
}

export function replyTime(round: TranscriptRound, state: ReplyState): string {
  // A live round's endedAt advances with every event, even before completion.
  if (state === 'running') return '';
  const end = messageTime(round.endedAt);
  if (end) return end;

  for (let i = round.segments.length - 1; i >= 0; i--) {
    const segment = round.segments[i];
    if (segment.kind === 'activity') {
      // The group timestamp belongs to its first step.
      for (let j = segment.steps.length - 1; j >= 0; j--) {
        const step = segment.steps[j];
        const time = messageTime(step.ts) || (step.kind === 'action' && messageTime(step.action.ts));
        if (time) return time;
      }
    }
    const time = messageTime(segment.ts);
    if (time) return time;
  }
  return '';
}

/** Split a reply into the foldable process and the conclusion shown below it. */
export function splitReply(
  segments: TranscriptSegment[],
  state: ReplyState
): { process: TranscriptSegment[]; conclusion: string } {
  let conclusionAt = -1;
  if (state !== 'running') {
    conclusionAt = segments.map((s) => s.kind).lastIndexOf('conclusion');
    // Some CLIs never mark their answer; the closing text of a finished turn is it.
    // A later error event (e.g. a follow-up that could not start) does not unmake it.
    const closing = segments.map((s) => s.kind !== 'error').lastIndexOf(true);
    if (conclusionAt < 0 && state === 'completed' && segments[closing]?.kind === 'commentary') {
      conclusionAt = closing;
    }
  }

  const process: TranscriptSegment[] = [];
  let conclusion = '';
  segments.forEach((segment, i) => {
    if (segment.kind === 'activity' || segment.kind === 'error') {
      process.push(segment);
      return;
    }
    const text = stripRawHandoffJson(segment.text);
    if (i === conclusionAt) conclusion = text;
    else if (text) process.push({ kind: 'commentary', text, ts: segment.ts });
  });
  return { process, conclusion };
}

export function countOperations(segments: TranscriptSegment[]): number {
  return segments.reduce(
    (sum, s) => sum + (s.kind === 'activity' ? s.steps.filter((step) => step.kind === 'action').length : 0),
    0
  );
}

const KIND_ORDER: TranscriptActionKind[] = ['read', 'search', 'command', 'edit', 'create', 'other'];

export function summarizeSteps(steps: TranscriptWorkStep[]): {
  thinking: boolean;
  counts: Array<{ kind: TranscriptActionKind; count: number }>;
} {
  const byKind = new Map<TranscriptActionKind, number>();
  let thinking = false;
  for (const step of steps) {
    if (step.kind === 'thinking') thinking = true;
    else byKind.set(step.action.kind, (byKind.get(step.action.kind) ?? 0) + 1);
  }
  return {
    thinking,
    counts: KIND_ORDER.filter((k) => byKind.has(k)).map((kind) => ({ kind, count: byKind.get(kind)! })),
  };
}

/** Position of the round that produced the Handoff: the last one started before it was written. */
export function handoffRoundAt(rounds: TranscriptRound[], handoff: HandoffRecord | null): number {
  if (!handoff) return -1;
  const written = Date.parse(handoff.timestamp);
  for (let i = rounds.length - 1; i >= 0; i--) {
    const started = Date.parse(rounds[i].prompt.ts ?? '');
    if (Number.isNaN(written) || Number.isNaN(started) || started <= written) return i;
  }
  return rounds.length - 1;
}

/** Steering opens a history round without starting a new stretch of processing. */
export function processingStartedAt(rounds: readonly TranscriptRound[], createdAt: string): string {
  for (let i = rounds.length - 1; i >= 0; i--) {
    const { isSteer, ts } = rounds[i].prompt;
    if (isSteer === true) continue;
    return ts && Number.isFinite(Date.parse(ts)) ? ts : createdAt;
  }
  return createdAt;
}

export function roundDurationMs(
  round: TranscriptRound,
  state: ReplyState,
  isLast: boolean,
  worker: Pick<WorkerRunMeta, 'createdAt' | 'finishedAt'>,
  now: number
): number | null {
  if (state !== 'running' && round.durationMs != null) return round.durationMs;
  if (state !== 'running' && !(isLast && worker.finishedAt)) return null;
  const start = Date.parse(round.prompt.ts ?? worker.createdAt);
  const end = state === 'running' ? now : Date.parse(worker.finishedAt!);
  const delta = end - start;
  return Number.isFinite(delta) && delta >= 0 ? delta : null;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${total % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
