import { hasWorkerResult, unexpectedInterruption } from '../../core/server/types';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { taskLabels } from '../../core/server/task-label';
import type {
  CodexServiceTier,
  HandoffRecord,
  ReasoningEffort,
  TranscriptRound,
  TranscriptSegment,
  TranscriptWorkStep,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from '../types';
import { useI18n } from '../i18n';
import { supportsServiceTier } from '../utils/cli-models';
import { SelectMenu, ServiceTierMenu } from './Controls';
import { AgentBrandIcon, IconAlert, IconChevron, IconSend, IconStop, IconUser } from './Icons';
import { RoleChip } from './WorkerIdentity';
import { MarkdownView } from './MarkdownView';
import {
  countOperations,
  formatDuration,
  handoffRoundAt,
  messageTime,
  processingStartedAt,
  replyState,
  replyTime,
  roundDurationMs,
  splitReply,
  type ReplyState,
} from '../utils/session-view';
import { hostName, hostProvider } from '../utils/orchestrator-messages';
import { actionLine, receiptStatusPill, stepsSummary } from '../utils/session-labels';

interface AgentSessionTabProps {
  workerId: string;
  snapshot: WorkstreamSnapshot;
  loadTranscript: (
    workerId: string
  ) => Promise<{ worker: WorkerRunMeta; handoff: HandoffRecord | null; transcript: WorkerTranscript } | null>;
  onSendMessage: (
    workerId: string,
    message: string,
    model?: string,
    reasoningEffort?: ReasoningEffort,
    serviceTier?: CodexServiceTier | null
  ) => Promise<WorkerRunMeta | undefined>;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
  onOpenSettings?: () => void;
  onInstallCli?: (provider: WorkerRunMeta['provider']) => void;
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];
const PRODUCED_FILES_COLLAPSE_AT = 4;

function firstNonEmptyLine(text: string): string {
  const line = text
    .split('\n')
    .map((ln) => ln.trim())
    .find((ln) => ln.length > 0);
  return line || '';
}

/* ---------- Frameless disclosure row (work, summary and error rows) ---------- */

function DisclosureRow({
  icon,
  label,
  summary,
  expandable,
  expanded,
  onToggle,
  children,
}: {
  icon: React.ReactNode;
  label: React.ReactNode;
  summary?: React.ReactNode;
  expandable: boolean;
  expanded: boolean;
  onToggle: () => void;
  children?: React.ReactNode;
}) {
  const hasBody = expandable && children != null;
  return (
    <div className="ws-session-row">
      <button
        type="button"
        className="ws-session-row-head"
        onClick={() => hasBody && onToggle()}
        disabled={!hasBody}
        aria-expanded={hasBody ? expanded : undefined}
      >
        {icon && <span className="ws-session-row-icon" aria-hidden="true">{icon}</span>}
        {label ? (
          <span className="ws-session-row-label">{label}</span>
        ) : null}
        {summary != null && summary !== '' && (
          <span className="ws-session-row-summary" title={typeof summary === 'string' ? summary : undefined}>
            {summary}
          </span>
        )}
        {hasBody && (
          <span className="ws-session-row-chevron">
            <IconChevron open={expanded} />
          </span>
        )}
      </button>
      {hasBody && expanded && <div className="ws-session-row-body">{children}</div>}
    </div>
  );
}

/* ---------- Orchestrator / user messages and system lines ---------- */


const CLAMP_LINES = 5;

type PromptProps = Pick<AgentSessionTabProps, 'onOpenExternal' | 'onJumpToTask'>;

function PromptText({ text, onOpenExternal, onJumpToTask }: PromptProps & { text: string }) {
  return <MarkdownView variant="prompt" text={text} onLinkClick={onOpenExternal} onTaskClick={onJumpToTask} />;
}

function ClampedText({ text, ...actions }: PromptProps & { text: string }) {
  const { t, rawLocale } = useI18n();
  const id = React.useId();
  const ref = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState<'vertical' | 'horizontal' | null>(
    () => text.split('\n').length > CLAMP_LINES ? 'vertical' : null
  );

  useLayoutEffect(() => {
    const el = ref.current!;
    const tables = Array.from(el.querySelectorAll<HTMLElement>('.ws-md-table-wrap'));
    const controls = el.querySelectorAll<HTMLElement>('a, button');
    if (open) {
      for (const control of [...tables, ...controls]) control.inert = false;
      return;
    }
    let active = true;
    function isolate(control: HTMLElement, hidden: boolean) {
      if (control.inert === hidden) return;
      if (hidden && control.contains(document.activeElement)) {
        if (toggle.current) toggle.current.focus({ preventScroll: true });
        else restoreFocus.current = true;
      }
      control.inert = hidden;
    }
    function measure() {
      if (!active) return;
      const vertical = el.scrollHeight > el.clientHeight + 1;
      const horizontal = tables.some(table => table.scrollWidth > table.clientWidth);
      setOverflow(vertical ? 'vertical' : horizontal ? 'horizontal' : null);
      if (!vertical && !horizontal) {
        for (const control of [...tables, ...controls]) isolate(control, false);
        return;
      }
      const bounds = el.getBoundingClientRect();
      const em = parseFloat(getComputedStyle(el).fontSize);
      const tableRects = new Map(tables.map(table => [table, table.getBoundingClientRect()]));
      for (const control of controls) {
        const table = control.closest<HTMLElement>('.ws-md-table-wrap');
        const viewport = table && tableRects.get(table);
        const left = viewport ? Math.max(bounds.left, viewport.left) : bounds.left;
        const right = viewport ? Math.min(bounds.right, viewport.right) : bounds.right;
        const rects = control.getClientRects();
        // WebKit reports full rectangles even behind the last line's ellipsis.
        const hidden = !rects.length || Array.from(rects).some(r =>
          r.top < bounds.top - 0.5 || r.bottom > bounds.bottom + 0.5 ||
          r.left < left - 0.5 || r.right > right + 0.5 ||
          (vertical && !table && r.bottom > bounds.bottom - em && r.right > right - em)
        );
        isolate(control, hidden);
      }
      // Chrome can tab to a scroll container even when it has no links.
      for (const [table, rect] of tableRects) {
        isolate(table, rect.top >= bounds.bottom || rect.bottom <= bounds.top);
      }
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    for (const table of tables) {
      observer.observe(table);
      if (table.firstElementChild) observer.observe(table.firstElementChild);
      table.addEventListener('scroll', measure);
    }
    void document.fonts.ready.then(measure);
    document.fonts.addEventListener('loadingdone', measure);
    return () => {
      active = false;
      for (const table of tables) table.removeEventListener('scroll', measure);
      document.fonts.removeEventListener('loadingdone', measure);
      observer.disconnect();
    };
  }, [text, rawLocale, open]);

  useLayoutEffect(() => {
    if (restoreFocus.current && toggle.current) {
      toggle.current.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [overflow]);

  return (
    <>
      <div
        ref={ref}
        id={id}
        style={open ? undefined : { WebkitLineClamp: CLAMP_LINES }}
        className={`ws-msg-body${open ? '' : ' clamped'}${!open && overflow === 'vertical' ? ' faded' : ''}`}
      >
        <PromptText text={text} {...actions} />
      </div>
      {overflow && (
        <button type="button" className="ws-msg-toggle" ref={toggle} aria-controls={id}
          onClick={() => setOpen((s) => !s)} aria-expanded={open}>
          {open ? t('session.showLess') : t('session.expand')}
        </button>
      )}
    </>
  );
}

function PromptMessage({ prompt, ...actions }: PromptProps & { prompt: TranscriptRound['prompt'] }) {
  const { t } = useI18n();
  const time = messageTime(prompt.ts);

  if (prompt.kind === 'auto_retry') {
    return (
      <div className="ws-system-line">
        {t('session.autoRetry', { attempt: prompt.attempt ?? 1, limit: prompt.limit ?? 1 })}
        {time && ` · ${time}`}
      </div>
    );
  }
  if (!prompt.text) return null;

  const isUser = prompt.kind === 'user';
  const source = isUser ? undefined : hostName(prompt.host);
  return (
    <div className={`ws-msg ${isUser ? 'ws-msg-user' : 'ws-msg-orchestrator'}`}>
      <div className="ws-msg-head">
        {isUser ? (
          <span className="ws-msg-icon" aria-hidden="true"><IconUser /></span>
        ) : (
          <span className="ws-msg-icon" role="img" aria-label={source} title={source}>
            <AgentBrandIcon provider={hostProvider(prompt.host)} size={14} />
          </span>
        )}
        {isUser ? <span className="ws-role-chip ws-role-user">{t('session.you')}</span> : <RoleChip role="orchestrator" />}
        {time && <time className="ws-msg-time">{time}</time>}
      </div>
      {isUser ? (
        <div className="ws-msg-body"><PromptText text={prompt.text} {...actions} /></div>
      ) : (
        <ClampedText key={prompt.text} text={prompt.text} {...actions} />
      )}
    </div>
  );
}

/* ---------- Worker reply: chronological process + conclusion ---------- */

function ErrorRow({
  text,
  kindKey,
}: {
  text: string;
  kindKey: 'session.status.failed' | 'session.status.interrupted' | 'session.status.error';
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const summary = firstNonEmptyLine(text);
  const expandable = text.length > 0;
  return (
    <DisclosureRow
      icon={<IconAlert />}
      label={t(kindKey)}
      summary={summary}
      expandable={expandable}
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      <div className="ws-session-card ws-session-card-error">{text}</div>
    </DisclosureRow>
  );
}

function ActivityRow({ steps }: { steps: TranscriptWorkStep[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const summary = stepsSummary(steps, t);
  const failed = steps.some((s) => s.kind === 'action' && s.action.isError);

  return (
    <DisclosureRow
      icon={failed ? <IconAlert /> : null}
      label={null}
      summary={summary}
      expandable
      expanded={open}
      onToggle={() => setOpen((s) => !s)}
    >
      <div className="ws-timeline">
        {steps.map((step, i) =>
          step.kind === 'thinking' ? (
            <div key={i} className="ws-tl-item ws-tl-thinking">
              {step.text}
            </div>
          ) : (
            <div
              key={i}
              className={`ws-tl-item ws-tl-action${step.action.isError ? ' error' : ''}`}
              title={step.action.outputPreview}
            >
              {actionLine(step.action, t)}
            </div>
          )
        )}
      </div>
    </DisclosureRow>
  );
}

function Timeline({
  segments,
  onOpenExternal,
  onJumpToTask,
}: {
  segments: TranscriptSegment[];
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  return (
    <div className="ws-process">
      {segments.map((segment, i) => {
        if (segment.kind === 'activity') return <ActivityRow key={i} steps={segment.steps} />;
        if (segment.kind === 'error') {
          return <ErrorRow key={i} text={segment.text} kindKey="session.status.error" />;
        }
        return (
          <div key={i} className="ws-commentary">
            <MarkdownView text={segment.text} onTaskClick={onJumpToTask} onLinkClick={onOpenExternal} />
          </div>
        );
      })}
    </div>
  );
}

function VerificationDetails({ handoff }: { handoff: HandoffRecord }) {
  const { verification, discoveredIssues } = handoff.handoff;
  return (
    <div className="ws-receipt-verify-body">
      {verification.commandsRun.length > 0 && (
        <div className="ws-receipt-commands">
          {verification.commandsRun.map((c, i) => (
            <div key={i} className="ws-receipt-command">
              <code className="ws-receipt-command-text">{c.command}</code>
              <span className={`ws-receipt-exit ${c.exitCode === 0 ? 'ok' : 'fail'}`}>exit {c.exitCode}</span>
              {c.observation && <div className="ws-receipt-observation">{c.observation}</div>}
            </div>
          ))}
        </div>
      )}
      {discoveredIssues.length > 0 && (
        <div className="ws-receipt-issues">
          {discoveredIssues.map((issue, i) => (
            <div key={i} className="ws-receipt-issue">
              <span
                className={`ws-badge ${issue.severity === 'blocking' ? 'danger' : issue.severity === 'suggestion' ? 'info' : 'warn'}`}
              >
                {issue.severity}
              </span>
              <span>{issue.description}</span>
              {issue.suggestedFix && <span className="ws-receipt-issue-fix">→ {issue.suggestedFix}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function WorkerReply({
  round,
  state,
  isLast,
  worker,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  round: TranscriptRound;
  state: ReplyState;
  isLast: boolean;
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const { t } = useI18n();
  const [processOpen, setProcessOpen] = useState(false);
  const [verifyOpen, setVerifyOpen] = useState(false);
  const running = state === 'running';
  const time = replyTime(round, state);
  const { process, conclusion } = splitReply(round.segments, state);
  const receipt = running ? null : handoff;
  const prose = conclusion || receipt?.handoff.salientSummary || '';
  const files = running ? [] : round.producedFiles;

  if (!running && state === 'completed' && process.length === 0 && !prose && !receipt && files.length === 0) {
    return null;
  }

  const hasVerification =
    receipt != null &&
    (receipt.handoff.verification.commandsRun.length > 0 || receipt.handoff.discoveredIssues.length > 0);
  const pill = receipt ? receiptStatusPill(receipt, t) : null;
  const leftUndone = receipt && !conclusion ? receipt.handoff.whatWasLeftUndone?.trim() || '' : '';

  const durationMs = running ? null : roundDurationMs(round, state, isLast, worker, Date.now());
  const operations = countOperations(process);
  const summaryParts: string[] = [];
  if (state === 'interrupted') summaryParts.push(t(isLast && unexpectedInterruption(worker) ? 'session.status.unexpected' : 'session.status.interrupted'));
  if (state === 'failed') summaryParts.push(t('session.status.failed'));
  if (durationMs != null) summaryParts.push(t('session.processed', { duration: formatDuration(durationMs) }));
  if (state === 'completed' && operations > 0) {
    summaryParts.push(
      t(operations === 1 ? 'session.operations_one' : 'session.operations', { count: operations })
    );
  }
  if (summaryParts.length === 0 && process.length > 0) summaryParts.push(t('session.processLog'));

  const errorSegment = [...process].reverse().find((s) => s.kind === 'error');
  const failureText =
    state === 'failed' && isLast && !prose
      ? (errorSegment?.kind === 'error' ? errorSegment.text : '') || worker.failureReason || ''
      : '';

  return (
    <div className="ws-reply">
      <div className="ws-reply-head">
        <span className="ws-msg-icon">
          <AgentBrandIcon provider={worker.provider} running={running} size={14} />
        </span>
        <RoleChip role={worker.role} />
        {time && <time className="ws-msg-time">{time}</time>}
        {pill && (
          <button
            type="button"
            className={`ws-badge ${pill.cls} ws-receipt-pill`}
            onClick={() => hasVerification && setVerifyOpen((s) => !s)}
            aria-expanded={hasVerification ? verifyOpen : undefined}
          >
            {pill.label}
            {hasVerification && (
              <span className="ws-receipt-pill-chevron">
                <IconChevron open={verifyOpen} />
              </span>
            )}
          </button>
        )}
      </div>
      {receipt && hasVerification && verifyOpen && <VerificationDetails handoff={receipt} />}

      {running ? (
        <Timeline segments={process} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
      ) : (
        summaryParts.length > 0 && (
          <div className="ws-reply-summary">
            <DisclosureRow
              icon={null}
              label={null}
              summary={summaryParts.join(' · ')}
              expandable={process.length > 0}
              expanded={processOpen}
              onToggle={() => setProcessOpen((s) => !s)}
            >
              <Timeline segments={process} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
            </DisclosureRow>
          </div>
        )
      )}

      {prose && (
        <div className="ws-conclusion">
          <MarkdownView text={prose} onTaskClick={onJumpToTask} onLinkClick={onOpenExternal} />
        </div>
      )}
      {leftUndone && (
        <div className="ws-receipt-undone">
          <span className="ws-receipt-undone-label">{t('session.leftUndone')}</span>
          <div className="ws-receipt-undone-text">
            <PromptText text={leftUndone} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
          </div>
        </div>
      )}
      {failureText && <ErrorRow text={failureText} kindKey="session.status.failed" />}
      {files.length > 0 && <ProducedFiles files={files} onOpenFile={onOpenFile} />}
    </div>
  );
}

export function SessionConversation({
  rounds,
  worker,
  handoff,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
}: {
  rounds: TranscriptRound[];
  worker: WorkerRunMeta;
  handoff: HandoffRecord | null;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onJumpToTask: () => void;
}) {
  const handoffAt = handoffRoundAt(rounds, handoff);
  return (
    <div className="ws-flow">
      {rounds.map((round, i) => {
        const isLast = i === rounds.length - 1;
        return (
          <div className="ws-round" key={round.index}>
            <PromptMessage prompt={round.prompt} onOpenExternal={onOpenExternal} onJumpToTask={onJumpToTask} />
            <WorkerReply
              round={round}
              state={replyState(round, isLast, worker.status)}
              isLast={isLast}
              worker={worker}
              handoff={i === handoffAt ? handoff : null}
              onOpenFile={onOpenFile}
              onOpenExternal={onOpenExternal}
              onJumpToTask={onJumpToTask}
            />
          </div>
        );
      })}
    </div>
  );
}

function ProcessingPill({ since }: { since: string }) {
  const { t } = useI18n();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const elapsed = now - Date.parse(since);
  return (
    <div className="ws-processing" role="status">
      <span className="ws-processing-pill">
        <span className="ws-processing-dot" aria-hidden="true" />
        {t('session.processing', { duration: formatDuration(Number.isFinite(elapsed) ? elapsed : 0) })}
      </span>
    </div>
  );
}

function CliMissingCallout({
  worker,
  cliInfo,
  onOpenSettings,
  onInstallCli,
}: {
  worker: WorkerRunMeta;
  cliInfo?: { label: string; provider: WorkerRunMeta['provider']; installCommand?: string | null };
  onOpenSettings?: () => void;
  onInstallCli?: (provider: WorkerRunMeta['provider']) => void;
}) {
  const { t } = useI18n();
  const label = cliInfo?.label || worker.provider;
  const installable = Boolean(cliInfo?.installCommand);
  return (
    <div className="ws-cli-missing-card">
      <div className="ws-cli-missing-title">{t('session.cliMissingTitle', { cli: label })}</div>
      <div className="ws-cli-missing-body">
        {t('session.cliMissingBody', { cli: label })}
      </div>
      <div className="ws-cli-missing-actions">
        {installable && onInstallCli && (
          <button
            type="button"
            className="ws-btn ws-btn-sm primary"
            onClick={() => onInstallCli(worker.provider)}
          >
            {t('session.installCli', { cli: label })}
          </button>
        )}
        {onOpenSettings && (
          <button type="button" className="ws-btn ws-btn-sm" onClick={onOpenSettings}>
            {t('session.openSettings')}
          </button>
        )}
      </div>
    </div>
  );
}

function ProducedFiles({
  files,
  onOpenFile,
}: {
  files: TranscriptRound['producedFiles'];
  onOpenFile: (absPath: string) => void;
}) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? files : files.slice(0, PRODUCED_FILES_COLLAPSE_AT);
  const hiddenCount = files.length - PRODUCED_FILES_COLLAPSE_AT;
  return (
    <div className="ws-round-files">
      {visible.map((file) => (
        <div key={file.absPath} className="ws-file-card">
          <div className="ws-file-row" title={file.absPath}>
            <span className="ws-file-badge">{file.ext.slice(0, 3)}</span>
            <div className="ws-file-info">
              <div className="ws-file-name">{file.name}</div>
              <div className="ws-file-path">
                {file.kind === 'created' ? t('session.producedCreated') : t('session.producedEdited')} · <span className="ws-mono">{file.relativePath}</span>
              </div>
            </div>
          </div>
          <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(file.absPath)}>
            {t('session.producedOpen')}
          </button>
        </div>
      ))}
      {files.length > PRODUCED_FILES_COLLAPSE_AT && (
        <button
          type="button"
          className="ws-files-toggle"
          onClick={() => setExpanded((s) => !s)}
        >
          {expanded ? t('session.showLess') : t('session.showMore', { count: hiddenCount })}
        </button>
      )}
    </div>
  );
}

function growDraft(input: HTMLTextAreaElement) {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function useSessionLayout(workerId: string, ready: boolean, hasRounds: boolean, missingCli: boolean, draft: string) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);

  useLayoutEffect(() => {
    pinned.current = !missingCli;
  }, [workerId, missingCli]);

  useLayoutEffect(() => {
    if (inputRef.current) growDraft(inputRef.current);
  }, [ready, draft]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const wrap = wrapRef.current;
    const input = inputRef.current;
    if (!scroll || !wrap || !input) return;
    let menu: Element | null = null;
    let width = input.clientWidth;
    const onScroll = () => {
      pinned.current = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 3;
    };
    const measure = () => {
      if (input.clientWidth !== width) {
        width = input.clientWidth;
        growDraft(input);
      }
      // The fixed menu sits 4px above the wrap and contributes no layout height.
      const menuHeight = menu ? menu.getBoundingClientRect().height + 4 : 0;
      const height = Math.ceil(wrap.getBoundingClientRect().height + menuHeight);
      const value = `${height}px`;
      if (scroll.style.getPropertyValue('--overlay-h') !== value) {
        scroll.style.setProperty('--overlay-h', value);
      }
      if (scroll.scrollHeight <= scroll.clientHeight) pinned.current = true;
      if (pinned.current) scroll.scrollTop = scroll.scrollHeight;
    };
    const resize = new ResizeObserver(measure);
    const observe = (node: Element) => resize.observe(node, { box: 'border-box' });
    observe(scroll);
    observe(wrap);
    const flow = scroll.querySelector('.ws-flow');
    if (flow) observe(flow);
    const trackMenu = () => {
      const current = wrap.querySelector('.ws-select-menu');
      if (current === menu) return;
      if (menu) resize.unobserve(menu);
      menu = current;
      if (menu) observe(menu);
      measure();
    };
    const changes = new MutationObserver(trackMenu);
    changes.observe(wrap, { childList: true, subtree: true });
    trackMenu();
    measure();
    scroll.addEventListener('scroll', onScroll);
    const onFonts = () => {
      growDraft(input);
      measure();
    };
    document.fonts.addEventListener('loadingdone', onFonts);
    return () => {
      resize.disconnect();
      changes.disconnect();
      scroll.removeEventListener('scroll', onScroll);
      document.fonts.removeEventListener('loadingdone', onFonts);
    };
  }, [workerId, ready, hasRounds]);

  return { scrollRef, wrapRef, inputRef, pinned };
}

// Snapshot and transcript reads can arrive out of order. Worker timestamps are UTC ISO strings.
function latestWorker(current: WorkerRunMeta | null, next: WorkerRunMeta) {
  return current && (current.updatedAt ?? '') > (next.updatedAt ?? '') ? current : next;
}

export function AgentSessionTab({
  workerId,
  snapshot,
  loadTranscript,
  onSendMessage,
  onInterrupt,
  onNotifyOrchestrator,
  onOpenFile,
  onOpenExternal,
  onJumpToTask,
  onOpenSettings,
  onInstallCli,
}: AgentSessionTabProps) {
  const { t } = useI18n();
  const taskLabel = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const snapshotWorker = snapshot.workers.find((w) => w.workerId === workerId) ?? null;
  const [worker, setWorker] = useState(snapshotWorker);
  const [handoff, setHandoff] = useState<HandoffRecord | null>(snapshot.handoffs[workerId] || null);
  const [transcript, setTranscript] = useState<WorkerTranscript | null>(null);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [model, setModel] = useState(snapshotWorker?.model || '');
  const [effort, setEffort] = useState<ReasoningEffort>(snapshotWorker?.reasoningEffort || 'high');
  // Until edited, follow the live worker. A null draft explicitly clears its override.
  const [tierDraft, setTierDraft] = useState<CodexServiceTier | null>();
  const [sendError, setSendError] = useState<string | null>(null);
  const missingCli = worker?.failureReason === 'cli_not_found';
  const { scrollRef, wrapRef, inputRef, pinned } = useSessionLayout(
    workerId, !loading && !!worker, !!transcript?.rounds.length, missingCli, draft
  );

  // A completed tab has no transcript timer. The project snapshot can wake it on external resume.
  useEffect(() => {
    if (snapshotWorker) setWorker(current => latestWorker(current, snapshotWorker));
  }, [snapshotWorker]);

  const refresh = useCallback(async () => {
    const res = await loadTranscript(workerId);
    if (res) {
      setWorker(current => latestWorker(current, res.worker));
      setHandoff(res.handoff);
      setTranscript(res.transcript);
      if (!model && res.worker.model) setModel(res.worker.model);
    }
    setLoading(false);
  }, [workerId, loadTranscript, model]);

  useEffect(() => {
    void refresh();
  }, [workerId, snapshotWorker?.status]);

  useEffect(() => {
    if (worker?.status !== 'running') return;
    const id = setInterval(() => void refresh(), 2000);
    return () => clearInterval(id);
  }, [worker?.status, refresh]);

  const cliInfo = worker
    ? snapshot.detectedClis.find((c) => c.provider === worker.provider)
    : undefined;

  const modelChoices =
    cliInfo?.modelOptions && cliInfo.modelOptions.length > 0
      ? cliInfo.modelOptions
      : (cliInfo?.suggestedModels || []).map((id) => ({ id, label: id }));

  // Dynamic per-model reasoning effort ladder, passed through from the CLI
  // detection (60s server cache). Falls back to the classic four levels when
  // the model carries no ladder metadata.
  const effortChoices = (() => {
    const opt = cliInfo?.modelOptions?.find((m) => m.id === model);
    const levels =
      opt?.supportedReasoningEfforts && opt.supportedReasoningEfforts.length > 0
        ? opt.supportedReasoningEfforts
        : EFFORTS;
    const options = levels.map((lvl) => ({ value: lvl, label: lvl }));
    if (!options.some((o) => o.value === effort)) {
      options.push({ value: effort, label: effort });
    }
    return options;
  })();

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || !worker || sending) return;
    setSending(true);
    setSendError(null);
    setDraft('');
    try {
      const confirmed = await onSendMessage(worker.workerId, text, model || undefined, effort, tierDraft);
      if (confirmed) setWorker(confirmed);
      setTierDraft(current => current === tierDraft ? undefined : current);
      await refresh();
      pinned.current = true;
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const friendly = /cli_not_found|not available|ENOENT|not installed/i.test(raw)
        ? t('session.sendError.cli', { cli: cliInfo?.label || worker.provider })
        : t('session.sendError.generic');
      setSendError(/writing workers run one at a time/i.test(raw) ? t('session.sendError.busy') : friendly);
      setDraft(text);
    } finally {
      setSending(false);
    }
  };

  if (loading && !transcript) {
    return <div className="ws-empty">{t('session.loading')}</div>;
  }

  if (!worker) {
    return <div className="ws-empty">{t('session.notFound', { id: workerId })}</div>;
  }

  const durationLabel = transcript?.metrics.durationMs
    ? formatDuration(transcript.metrics.durationMs)
    : null;

  const turns = transcript?.metrics.numTurns;
  const metadata = [durationLabel, turns ? t('session.turns', { count: turns }) : null].filter(Boolean).join(' · ');
  const rounds = transcript?.rounds || [];
  const interruptible = worker.status === 'running' || worker.status === 'pending';
  const processingSince = interruptible
    ? processingStartedAt(rounds, worker.createdAt)
    : null;
  const hasDraft = draft.trim() !== '';
  const showStopButton = interruptible && !hasDraft;

  return (
    <div className="ws-session-wrap">
      <div className="ws-session-head">
        <div className="ws-session-info">
          <div className="ws-session-title-row">
            <span className="ws-session-brand" title={worker.provider}>
              <AgentBrandIcon
                provider={worker.provider}
                running={worker.status === 'running'}
                statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
                size={16}
              />
            </span>
            <span className="ws-session-title" title={worker.title}>{worker.title}</span>
            <button className="ws-chip" title={worker.taskId} onClick={onJumpToTask}>{taskLabel(worker.taskId)}</button>
          </div>
          {metadata && <div className="ws-session-meta-row">{metadata}</div>}
        </div>
        {hasWorkerResult(worker) && !worker.orchestratorNotified && (
          <button
            className="ws-btn ws-btn-sm primary ws-session-report"
            onClick={() => onNotifyOrchestrator(worker)}
          >
            {t('session.report')}
          </button>
        )}
      </div>

      <div
        className="ws-session-scroll"
        ref={scrollRef}
        onClickCapture={(event) => {
          // Keep the start of a long brief in view when the reader expands it.
          if ((event.target as Element).closest('.ws-msg-toggle[aria-expanded="false"]')) pinned.current = false;
        }}
      >
        {missingCli && (
          <CliMissingCallout
            worker={worker}
            cliInfo={cliInfo}
            onOpenSettings={onOpenSettings}
            onInstallCli={onInstallCli}
          />
        )}
        {rounds.length === 0 ? (
          <div className="ws-empty">{t('session.noEvents')}</div>
        ) : (
          <SessionConversation
            rounds={rounds}
            worker={worker}
            handoff={handoff}
            onOpenFile={onOpenFile}
            onOpenExternal={onOpenExternal}
            onJumpToTask={onJumpToTask}
          />
        )}
      </div>

      <div className="ws-composer-wrap" ref={wrapRef}>
        {processingSince && <ProcessingPill key={processingSince} since={processingSince} />}
        {sendError && (
          <div className="ws-send-error" role="alert">
            {sendError}
          </div>
        )}
        <div className="ws-composer">
          <div className="ws-composer-box">
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                worker.status === 'running'
                  ? t('session.steerPlaceholder')
                  : t('session.messagePlaceholder')
              }
            />
            <div className="ws-composer-foot">
              <div className="ws-composer-choices">
                <SelectMenu
                  compact
                  searchable
                  placement="up"
                  menuWidth={260}
                  maxWidth={195}
                  value={model}
                  options={
                    model && !modelChoices.some((m) => m.id === model)
                      ? [{ value: model, label: model }, ...modelChoices.map((m) => ({ value: m.id, label: m.label, sublabel: m.id }))]
                      : modelChoices.map((m) => ({ value: m.id, label: m.label, sublabel: m.id }))
                  }
                  onChange={(val) => setModel(val)}
                />
                <SelectMenu
                  compact
                  placement="up"
                  align="right"
                  value={effort}
                  options={effortChoices}
                  onChange={(val) => setEffort(val as ReasoningEffort)}
                />
                {supportsServiceTier(worker.provider) && (
                  <ServiceTierMenu
                    compact
                    placement="up"
                    value={tierDraft === undefined ? worker.serviceTier : tierDraft ?? undefined}
                    onChange={(tier) => setTierDraft(tier ?? null)}
                  />
                )}
              </div>
              {showStopButton ? (
                <button
                  className="ws-send-btn ws-stop-btn"
                  onClick={() => onInterrupt(worker.workerId)}
                  title={t('session.stop')}
                  aria-label={t('session.stop')}
                >
                  <IconStop />
                </button>
              ) : (
                <button
                  className="ws-send-btn"
                  disabled={!draft.trim() || sending}
                  onClick={() => void handleSend()}
                  title={interruptible ? t('session.sendSteer') : t('session.sendMessage')}
                  aria-label={interruptible ? t('session.sendSteer') : t('session.sendMessage')}
                >
                  <IconSend />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
