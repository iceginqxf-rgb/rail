import { useEffect, useMemo, useState } from 'react';
import { taskLabels } from '../../core/server/task-label';
import type { AttentionItem, PendingQuestionSet, WorkstreamSnapshot } from '../types';
import { useI18n } from '../i18n';
import { parseOption, resolveBackendAction } from '../utils/inbox-actions';
import { AgentBrandIcon } from './Icons';

interface InboxTabProps {
  snapshot: WorkstreamSnapshot;
  onAnswerQuestion: (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => void;
  onDismissAttention: (id: string) => void;
  onOpenFile: (absPath: string) => void;
  bufferedCount?: number;
  onFlushBuffered?: () => void;
  mergingSetId?: string | null;
}

type QueueItem =
  | { kind: 'decision'; id: string; set: PendingQuestionSet }
  | { kind: 'attention'; id: string; item: AttentionItem };

function OptionCheck({ selected }: { selected: boolean }) {
  if (!selected)
    return <span className="ws-decision-radio" aria-hidden="true" />;
  return (
    <span className="ws-decision-radio selected" aria-hidden="true">
      <svg width="9" height="9" viewBox="0 0 9 9" fill="none">
        <path
          d="M1.5 4.7L3.6 6.6L7.6 2.4"
          stroke="var(--bg-primary)"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  const tag = el?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable;
}

function queueLabel(item: QueueItem, t: (key: import('../i18n').MessageKey) => string): string {
  if (item.kind === 'attention') {
    return item.item.note || item.item.target || t('inbox.reviewRequested');
  }
  const primary = item.set.questions[0];
  return primary?.question || primary?.header || t('inbox.decisionNeeded');
}

function queueTaskId(item: QueueItem): string {
  if (item.kind === 'attention') return item.item.taskId ?? '';
  return item.set.taskId ?? '';
}

export function InboxTab({
  snapshot,
  onAnswerQuestion,
  onDismissAttention,
  onOpenFile,
  bufferedCount = 0,
  onFlushBuffered,
  mergingSetId = null,
}: InboxTabProps) {
  const { t } = useI18n();
  const taskLabel = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const pending = useMemo(
    () => snapshot.pendingQuestions.filter((q) => q.status === 'pending'),
    [snapshot.pendingQuestions]
  );
  const attention = useMemo(
    () => snapshot.attentionItems.filter((a) => !a.dismissed),
    [snapshot.attentionItems]
  );

  const queueItems = useMemo<QueueItem[]>(() => {
    const items: QueueItem[] = [];
    for (const set of pending) items.push({ kind: 'decision', id: set.id, set });
    for (const item of attention) items.push({ kind: 'attention', id: item.id, item });
    return items;
  }, [pending, attention]);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Record<string, Record<number, string[]>>>({});
  const [custom, setCustom] = useState<Record<string, Record<number, string>>>({});

  // Auto-advance: fall back to first item when active disappears.
  useEffect(() => {
    if (queueItems.length === 0) {
      if (activeId !== null) setActiveId(null);
      return;
    }
    const exists = queueItems.some((q) => q.id === activeId);
    if (!exists) setActiveId(queueItems[0].id);
  }, [queueItems, activeId]);

  const activeItem = useMemo<QueueItem | null>(() => {
    if (queueItems.length === 0) return null;
    return queueItems.find((q) => q.id === activeId) ?? queueItems[0];
  }, [queueItems, activeId]);

  const activeIndex = activeItem ? queueItems.findIndex((q) => q.id === activeItem.id) : -1;

  const setCustomText = (setId: string, qIdx: number, text: string) => {
    setCustom((prev) => ({ ...prev, [setId]: { ...(prev[setId] || {}), [qIdx]: text } }));
  };

  const pickOption = (set: PendingQuestionSet, qIdx: number, opt: string) => {
    const wasCustom = !!custom[set.id]?.[qIdx]?.trim();
    setCustomText(set.id, qIdx, '');
    setSelected((prev) => {
      const picks = wasCustom ? [] : prev[set.id]?.[qIdx] ?? [];
      const next = set.questions[qIdx].multiSelect === true
        ? (picks.includes(opt) ? picks.filter(p => p !== opt) : [...picks, opt])
        : [opt];
      return { ...prev, [set.id]: { ...prev[set.id], [qIdx]: next } };
    });
  };

  const selection = (set: PendingQuestionSet, idx: number) =>
    selected[set.id]?.[idx] ?? (set.questions[idx].multiSelect === true ? [] : set.questions[idx].options.slice(0, 1));

  const buildAnswers = (set: PendingQuestionSet) =>
    set.questions.map((q, idx) => {
      const raw = custom[set.id]?.[idx];
      // Even a typed option label is free text. A blank draft disables submission.
      if (q.mergeAction && raw) {
        return { header: q.header, question: q.question, answer: raw.trim(), custom: true };
      }
      const picks = selection(set, idx);
      return {
        header: q.header, question: q.question,
        answer: raw?.trim() || (q.multiSelect === true ? picks : picks[0] ?? ''),
      };
    });

  const mergeState = (set: PendingQuestionSet) => {
    const merging = mergingSetId === set.id;
    const answers = buildAnswers(set);
    const action = resolveBackendAction(set, answers, snapshot);
    // Only one merge pipeline may run at a time.
    const blocked = merging || (action !== null && mergingSetId !== null) || answers.some(a => !a.answer.length);
    // A running pipeline may already have changed the snapshot the action was derived from.
    const accept = action ? action.kind === 'accept' : snapshot.capabilities?.hasGitWorktree === false;
    return { merging, action, accept, blocked };
  };

  const submitSet = (set: PendingQuestionSet) => {
    if (mergeState(set).blocked) return;
    onAnswerQuestion(set, buildAnswers(set));
  };

  const moveActive = (delta: number) => {
    if (queueItems.length < 2) return;
    const next = (activeIndex + delta + queueItems.length) % queueItems.length;
    setActiveId(queueItems[next].id);
  };

  // Keyboard: 1-4 select option on active decision, Enter confirm,
  // ArrowUp/Down or [/ ] switch queue item.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;
      if (!activeItem) return;

      if (e.key === 'ArrowUp' || e.key === '[') {
        e.preventDefault();
        moveActive(-1);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === ']') {
        e.preventDefault();
        moveActive(1);
        return;
      }

      if (activeItem.kind !== 'decision') return;
      const set = activeItem.set;
      const q = set.questions[0];
      if (!q) return;

      if (e.key === 'Enter') {
        e.preventDefault();
        submitSet(set);
        return;
      }

      const digit = Number.parseInt(e.key, 10);
      if (Number.isNaN(digit) || digit < 1) return;
      const opt = q.options[digit - 1];
      if (!opt) return;
      pickOption(set, 0, opt);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const batchBar = bufferedCount > 0 && (
    <div className="ws-inbox-batch-bar">
      <span className="ws-inbox-batch-bar-label">
        {t('inbox.batchQueued', { count: bufferedCount })}
      </span>
      <button
        type="button"
        className="ws-btn ws-inbox-batch-bar-send"
        onClick={() => onFlushBuffered?.()}
      >
        {t('inbox.sendNow')}
      </button>
    </div>
  );

  if (queueItems.length === 0) {
    return (
      <div className="ws-inbox-root">
        {batchBar}
        <div className="ws-empty">{t('inbox.empty')}</div>
      </div>
    );
  }

  const renderDecision = (set: PendingQuestionSet) => {
    const primary = set.questions[0];
    const optionCount = Math.max(1, ...set.questions.map((q) => q.options.length));
    const merge = mergeState(set);

    return (
      <div className="ws-decision-card">
        {/* Band 1 — Header */}
        <div className="ws-decision-head">
          <div className="ws-decision-head-left">
            <AgentBrandIcon provider="antigravity" size={13} />
            <span className="ws-decision-author">{t('inbox.orchestrator')}</span>
            <span className="ws-decision-sep">·</span>
            {set.taskId && <span className="ws-decision-task">{taskLabel(set.taskId)}</span>}
          </div>
          <div className="ws-decision-head-right">
            {primary?.header && (
              <span className="ws-decision-header-label">{primary.header}</span>
            )}
            <span className="ws-decision-await" aria-hidden="true" />
            {queueItems.length >= 2 && (
              <span className="ws-decision-queue-meta">
                <span className="ws-decision-queue-count">
                  {activeIndex + 1}/{queueItems.length}
                </span>
                <button
                  type="button"
                  className="ws-decision-queue-nav"
                  aria-label={t('inbox.previous')}
                  onClick={() => moveActive(-1)}
                >
                  ‹
                </button>
                <button
                  type="button"
                  className="ws-decision-queue-nav"
                  aria-label={t('inbox.next')}
                  onClick={() => moveActive(1)}
                >
                  ›
                </button>
              </span>
            )}
          </div>
        </div>

        {/* Band 2 — Body */}
        <div className="ws-decision-body">
          {set.questions.length > 1 ? (
            <div className="ws-decision-title">
              {set.questions.map((q, idx) => (
                <div key={idx} className="ws-decision-title-line">
                  {set.questions.length > 1 && (
                    <span className="ws-decision-qheader">{q.header}</span>
                  )}
                  {q.question}
                </div>
              ))}
            </div>
          ) : (
            primary && <div className="ws-decision-title">{primary.question}</div>
          )}

          {merge.action?.kind === 'pr' && (
            <div className="ws-decision-evidence">
              {merge.action.expectedRepo} {merge.action.prNumbers.map(n => `#${n}`).join(', ')}
            </div>
          )}

          {set.questions.some((q) => q.context) && (
            <div className="ws-decision-evidence">
              {set.questions.map((q, idx) =>
                q.context ? (
                  <div key={idx} className="ws-decision-evidence-line">
                    {set.questions.length > 1 && (
                      <span className="ws-decision-qheader">{q.header}</span>
                    )}
                    {q.context}
                  </div>
                ) : null
              )}
            </div>
          )}

          {set.questions.map((q, idx) => {
            const currentPick = selection(set, idx);
            const parsed = q.options.map((opt, i) => parseOption(opt, i));
            const draft = custom[set.id]?.[idx];
            const hasCustom = !!(q.mergeAction ? draft : draft?.trim());
            return (
              <div key={idx} className="ws-decision-options">
                {parsed.map((opt) => {
                  const isSelected = !hasCustom && currentPick.includes(opt.raw);
                  return (
                    <button
                      key={opt.raw}
                      type="button"
                      className={`ws-decision-option ${isSelected ? 'selected' : ''}`}
                      role={q.multiSelect === true ? 'checkbox' : undefined}
                      aria-checked={q.multiSelect === true ? isSelected : undefined}
                      onClick={() => pickOption(set, idx, opt.raw)}
                    >
                      <OptionCheck selected={isSelected} />
                      <span className="ws-decision-option-body">
                        {opt.label}
                        {opt.recommended && (
                          <span className="ws-decision-tag">{t('inbox.recommended')}</span>
                        )}
                      </span>
                      <span className="ws-decision-keycap">{opt.shortcut}</span>
                    </button>
                  );
                })}
                <div className={`ws-decision-custom ${hasCustom ? 'active' : ''}`}>
                  {hasCustom ? (
                    <span className="ws-decision-custom-check" aria-hidden="true">
                      <svg width="13" height="13" viewBox="0 0 13 13" fill="none">
                        <circle cx="6.5" cy="6.5" r="6" fill="var(--text-primary)" />
                        <path
                          d="M4 6.6L5.9 8.4L9.2 4.7"
                          stroke="var(--bg-primary)"
                          strokeWidth="1.7"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                  ) : (
                    <svg
                      className="ws-decision-custom-icon"
                      width="14"
                      height="14"
                      viewBox="0 0 14 14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M9.5 2.5l2 2L5 11l-2.6.6L3 9z" />
                    </svg>
                  )}
                  <input
                    className="ws-decision-input"
                    placeholder={t('inbox.customPlaceholder')}
                    value={custom[set.id]?.[idx] || ''}
                    onChange={(e) => setCustomText(set.id, idx, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        submitSet(set);
                      }
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>

        {/* Band 3 — Footer */}
        <div className="ws-decision-footer">
          <span className="ws-decision-hint">1–{optionCount} · ↵</span>
          <button
            className="ws-btn primary ws-decision-confirm"
            disabled={merge.blocked}
            aria-busy={merge.merging}
            onClick={() => submitSet(set)}
          >
            {merge.merging
              ? t(merge.accept ? 'inbox.accepting' : 'inbox.mergingAndVerifying')
              : merge.action
                ? t(merge.accept ? 'inbox.acceptAndDone' : 'inbox.mergeAndVerify')
                : pending.length > 1
                  ? t('inbox.next')
                  : t('inbox.confirm')}{' '}
            <span className="ws-decision-confirm-hint">↵</span>
          </button>
        </div>
      </div>
    );
  };

  const renderAttention = (item: AttentionItem) => (
    <div className="ws-decision-card">
      {/* Band 1 — Header */}
      <div className="ws-decision-head">
        <div className="ws-decision-head-left">
          <AgentBrandIcon provider="antigravity" size={13} />
          <span className="ws-decision-author">{t('inbox.review')}</span>
          <span className="ws-decision-sep">·</span>
          {item.taskId && <span className="ws-decision-task">{taskLabel(item.taskId)}</span>}
        </div>
        <div className="ws-decision-head-right">
          {queueItems.length >= 2 && (
            <span className="ws-decision-queue-meta">
              <span className="ws-decision-queue-count">
                {activeIndex + 1}/{queueItems.length}
              </span>
              <button
                type="button"
                className="ws-decision-queue-nav"
                aria-label={t('inbox.previous')}
                onClick={() => moveActive(-1)}
              >
                ‹
              </button>
              <button
                type="button"
                className="ws-decision-queue-nav"
                aria-label={t('inbox.next')}
                onClick={() => moveActive(1)}
              >
                ›
              </button>
            </span>
          )}
          <span className="ws-decision-await" aria-hidden="true" />
        </div>
      </div>

      {/* Band 2 — Body */}
      <div className="ws-decision-body">
        <div className="ws-decision-title">{item.note}</div>
        <div className="ws-decision-evidence">
          <span className="ws-mono">{item.target}</span>
        </div>
      </div>

      {/* Band 3 — Footer */}
      <div className="ws-decision-footer">
        <span className="ws-decision-hint">{item.resolvedPath}</span>
        <div className="ws-decision-footer-actions">
          <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(item.resolvedPath)}>
            {t('inbox.open')}
          </button>
          <button className="ws-btn ws-btn-sm primary" onClick={() => onDismissAttention(item.id)}>
            {t('inbox.done')}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="ws-inbox-root">
      {batchBar}
      {queueItems.length >= 2 && (
        <div className="ws-inbox-queue" role="listbox" aria-label={t('inbox.queue')}>
          {queueItems.map((item) => {
            const isActive = item.id === activeItem?.id;
            const taskId = queueTaskId(item);
            return (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={isActive}
                className={`ws-inbox-queue-row ${isActive ? 'active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <span
                  className={`ws-inbox-queue-dot ${item.kind === 'decision' ? 'decision' : 'attention'}`}
                  aria-hidden="true"
                />
                {taskId && <span className="ws-inbox-queue-task">{taskLabel(taskId)}</span>}
                <span className="ws-inbox-queue-label">{queueLabel(item, t)}</span>
              </button>
            );
          })}
        </div>
      )}

      {activeItem?.kind === 'decision' && renderDecision(activeItem.set)}
      {activeItem?.kind === 'attention' && renderAttention(activeItem.item)}
    </div>
  );
}
