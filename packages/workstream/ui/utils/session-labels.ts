/** Wording for a Worker's steps and handoff, shared by both sidebars. */
import type { MessageKey, Translate } from '../i18n/translate';
import type { HandoffRecord, TranscriptAction, TranscriptActionKind, TranscriptWorkStep } from '../types';
import { summarizeSteps } from './session-view';

export function actionLine(a: TranscriptAction, t: Translate): string {
  const verb =
    a.kind === 'create'
      ? t('session.created')
      : a.kind === 'edit'
        ? t('session.edited')
        : a.kind === 'command'
          ? t('session.ran')
          : a.kind === 'read'
            ? t('session.read')
            : a.kind === 'search'
              ? t('session.searched')
              : a.label;
  return a.detail ? `${verb} ${a.detail}` : `${verb} ${a.label}`;
}

const GROUP_KEYS: Record<TranscriptActionKind, MessageKey> = {
  read: 'session.group.read',
  search: 'session.group.search',
  command: 'session.group.command',
  edit: 'session.group.edit',
  create: 'session.group.create',
  other: 'session.group.other',
};

/** One line for a run of steps, e.g. `Thinking · Read 3 files`. */
export function stepsSummary(steps: TranscriptWorkStep[], t: Translate): string {
  const { thinking, counts } = summarizeSteps(steps);
  return [
    ...(thinking ? [t('session.group.thinking')] : []),
    ...counts.map(({ kind, count }) =>
      t((count === 1 ? `${GROUP_KEYS[kind]}_one` : GROUP_KEYS[kind]) as MessageKey, { count })
    ),
  ].join(' · ');
}

export function receiptStatusPill(
  handoff: HandoffRecord,
  t: Translate
): { label: string; cls: 'ok' | 'warn' | 'danger' } {
  const checks = handoff.handoff.verification.commandsRun.length;
  const state = handoff.successState;
  const cls = state === 'success' ? 'ok' : state === 'partial' ? 'warn' : 'danger';
  const labelKey = state === 'success' ? 'session.receiptSuccess' : state === 'partial' ? 'session.receiptPartial' : 'session.receiptFailed';
  const label = t(labelKey);
  const checksKey = checks === 1 ? 'session.receiptChecks_one' : 'session.receiptChecks';
  return { label: t(checksKey, { label, count: checks }), cls };
}
