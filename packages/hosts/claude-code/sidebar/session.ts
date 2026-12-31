import { hasWorkerResult, unexpectedInterruption } from '../../../core/server/types';
import type { HandoffRecord, ReasoningEffort, TranscriptRound, TranscriptSegment, WorkerRunMeta } from '../../../ui/types';
import {
  resolveEffortChoices, buildModelOptions, selectedServiceTier, serviceTierOptions, supportsServiceTier,
} from '../../../ui/utils/cli-models';
import { getHostDescriptor } from '../../../core/server/host-types';
import { actionLine, receiptStatusPill, stepsSummary } from '../../../ui/utils/session-labels';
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
} from '../../../ui/utils/session-view';
import { stripDuplicatedRolePrefix, workerRoleLabelKey } from '../../../ui/utils/worker-roles';
import type { Translate } from '../../../ui/i18n/translate';
import type { Session } from './sidebar';
import {
  FILL, SHADOW_GAP, SIZE, SPACE, backdrop, badge, button, callout, caption, card, chevron, clip, code, column, dim, discButton, discIdle, dot, empty, fixed, flatButton, flexible, floated, framed, hairline,
  hint, icon, inset, isDesktop, lifted, listRow, markdown, oneLine, ph, picture, pillButton, px, py, roleBadge, row, select, soft, spacer, tagButton, text, textButton, toggle, workerIcon, wordWidth, type Node, type Tone, type View,
} from './kit';
import { ICONS, brandSvg } from './icons';

const BRIEF_LINES = 5;
const MAX_FILES = 4;

const PILL_TONES = { ok: 'success', warn: 'warning', danger: 'error' } as const;
const SEVERITY_TONES: Record<string, Tone> = { blocking: 'error', suggestion: 'suggestion' };

/** A line that folds what is beneath it. */
function disclosure(v: View, session: Session, id: string, label: string, body: () => Node, tone?: Tone): Node {
  const open = session.open.has(id);
  if (isDesktop(v)) {
    // The words stand under the message, and the arrow follows them.
    return column(v, [
      flatButton(v, `fold:${id}`, label, () => toggle(session.open, id), [
        v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, label, { size: 'footnote', wrap: 'truncate-end', ...(tone ? { color: tone } : { dimColor: true }) })] }),
        chevron(v, !open),
      ], { ...soft(FILL.none, 0, SIZE.inner), columnGap: SPACE.tight }),
      open && column(v, [body()], { ...soft(FILL.faint, px(10)), paddingY: py(8) }),
    ], { rowGap: py(4) });
  }
  return column(v, [
    listRow(v, `fold:${id}`, label, {
      lead: [chevron(v, !open)],
      title: flexible(v, label, tone ? { color: tone, size: 'footnote' } : { dimColor: true, size: 'footnote' }),
      act: () => toggle(session.open, id),
    }),
    open && v.el.Box({ paddingLeft: 2, flexDirection: 'column', children: [body()] }),
  ]);
}

function longBrief(p: TranscriptRound['prompt']) {
  return p.kind === 'orchestrator' && (p.text.length > 400 || p.text.split('\n').length > BRIEF_LINES);
}

const BRIEF_LINE = 21;
const FADE_HEIGHT = BRIEF_LINE + 3;
// The default desktop pane uses --cds-surface-1. SVG images cannot read the host's CSS variables.
const paneFade = (height: number, opaqueAt: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${height}">
<style>stop{stop-color:#fff}@media (prefers-color-scheme:dark){stop{stop-color:#191919}}</style>
<linearGradient id="fade" x2="0" y2="1"><stop stop-opacity="0"/><stop offset="${opaqueAt / height}" stop-opacity="1"/></linearGradient>
<rect width="100%" height="100%" fill="url(#fade)"/></svg>`;
const BRIEF_FADE = paneFade(FADE_HEIGHT, BRIEF_LINE);

// Cover the cut with three opaque pixels after the final line fades out.
function foldedBrief(v: View, value: string): Node {
  const lines = value.slice(0, 2_000).trim().split('\n');
  let height = (BRIEF_LINES - 1) * BRIEF_LINE + FADE_HEIGHT;
  let previous = '';
  let count = 0;
  for (const line of lines) {
    const heading = /^ {0,3}(#{1,6})\s/.exec(line)?.[1];
    const block = !line.trim() ? 'gap' : heading ? 'heading' : /^\s*(?:[-*+]|\d+[.)])\s/.test(line) ? 'list' : 'text';
    if (block !== 'gap') {
      if (previous && (previous !== block || heading)) height += 6;
      if (heading) height += Math.ceil(BRIEF_LINE / heading.length);
      if (++count > BRIEF_LINES) break;
    }
    previous = block;
  }
  return column(v, [
    column(v, [markdown(v, value, 2_000)], { height: ph(height), overflow: 'hidden' }),
    column(v, [v.el.Svg({ source: BRIEF_FADE, alt: '' })], { height: ph(FADE_HEIGHT), marginTop: py(-FADE_HEIGHT) }),
  ]);
}

function prompt(v: View, session: Session, { prompt: p, index }: TranscriptRound): Node | null {
  const { t } = v.sb;
  const time = messageTime(p.ts);
  if (p.kind === 'auto_retry') {
    return dim(v, `${t('session.autoRetry', { attempt: p.attempt ?? 1, limit: p.limit ?? 1 })}${time && ` · ${time}`}`);
  }
  if (!p.text) return null;
  const user = p.kind === 'user';
  const sender = getHostDescriptor(p.host);
  const id = `prompt:${index}`;
  const long = longBrief(p);
  const open = !long || session.open.has(id);
  const frame = (children: Array<Node | false>) => (isDesktop(v) ? column(v, children, { rowGap: py(4) }) : card(v, children));
  return frame([
    row(v, [
      isDesktop(v) && (user ? icon(v, ICONS.user, '') : picture(v, brandSvg(sender.brand), sender.displayName, null)),
      user ? badge(v, t('session.you')) : roleBadge(v, t('settings.roles.orchestrator'), 'orchestrator'),
      time && (isDesktop(v) ? fixed : dim)(v, time),
    ], isDesktop(v) ? { columnGap: SPACE.tight } : {}),
    open ? markdown(v, p.text)
      : isDesktop(v) ? foldedBrief(v, p.text)
      : text(v, clip(p.text, 2_000), { maxLines: BRIEF_LINES }),
    long && textButton(v, id, t(open ? 'session.showLess' : 'session.expand'), () => toggle(session.open, id), false, 'suggestion'),
  ]);
}

const SESSION_BUDGET = 40_000;
const clippedLength = (value: string, max = 12_000) => Math.min(value.length, max + 1);

interface PageItem {
  key: string;
  chars: number;
  reply?: { id: string; header: number };
}

// Always take one item. Charge each reply header only once, even on a page starting mid-reply.
function pageRange(items: PageItem[], from: number, step: 1 | -1, stop?: string) {
  let remaining = SESSION_BUDGET;
  let previous: PageItem['reply'];
  let i = from;
  for (let item = items[i]; item; item = items[i]) {
    const { key, chars, reply } = item;
    remaining -= chars + (reply && reply !== previous ? reply.header : 0);
    if (remaining < 0 && i !== from) break;
    previous = reply;
    i += step;
    if (key === stop) break;
  }
  return step === 1 ? { start: from, end: i } : { start: i + 1, end: from + 1 };
}

function foldChars(flat: boolean, label: string) {
  // The button names the disclosure and repeats its label in a Text child.
  return 2 * label.length + (flat ? Math.max(ICONS.right.source.length, ICONS.down.source.length) : 1);
}

function errorLabel(message: string, label: string) {
  const first = message.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  return clip(`${label}  ${first}`, 12_000);
}

function activityLines(segment: Extract<TranscriptSegment, { kind: 'activity' }>, t: Translate) {
  let space = 28_000;
  const lines = [];
  for (const step of segment.steps) {
    const line = step.kind === 'thinking' ? clip(step.text, 1_000) : clip(actionLine(step.action, t), 400);
    if (line.length > space) {
      lines.push({ step, line: clip(line, space) });
      break;
    }
    lines.push({ step, line });
    space -= line.length;
  }
  return lines;
}

function segmentChars(segment: TranscriptSegment, open: boolean, flat: boolean, t: Translate) {
  if (segment.kind === 'activity') {
    const body = open ? activityLines(segment, t).reduce((sum, { line }) => sum + line.length, 0) : 0;
    return foldChars(flat, stepsSummary(segment.steps, t)) + body;
  }
  if (segment.kind === 'error') {
    return foldChars(flat, errorLabel(segment.text, t('session.status.error'))) + (open ? clippedLength(segment.text, 4_000) : 0);
  }
  return clippedLength(segment.text);
}

function timeline(v: View, session: Session, segments: TranscriptSegment[], prefix: string, visible: Set<string>): Node {
  const { t } = v.sb;
  return column(v, segments.map((segment, i) => {
    const id = `${prefix}:${i}`;
    if (!visible.has(id)) return null;
    if (segment.kind === 'activity') {
      const failed = segment.steps.some((s) => s.kind === 'action' && s.action.isError);
      return disclosure(v, session, id, stepsSummary(segment.steps, t), () =>
        column(v, activityLines(segment, t).map(({ step, line }) =>
          step.kind === 'thinking' ? dim(v, line, { italic: true })
            : text(v, line, {
              size: isDesktop(v) ? 'caption' : 'footnote', mono: true, maxLines: 2, ...(step.action.isError ? { color: 'error' } : { dimColor: true }),
            })
        ), isDesktop(v) ? { rowGap: py(4) } : {}), failed ? 'error' : undefined);
    }
    if (segment.kind === 'error') return failure(v, session, id, segment.text, 'session.status.error');
    return markdown(v, segment.text);
  }), { rowGap: 'xs' });
}

function failure(
  v: View, session: Session, id: string, message: string, label: 'session.status.failed' | 'session.status.error'
): Node {
  return disclosure(v, session, id, errorLabel(message, v.sb.t(label)), () => code(v, message, 4_000), 'error');
}

function verification(v: View, handoff: HandoffRecord['handoff'], id: string, visible: Set<string>): Node | null {
  const rows = [
    ...handoff.verification.commandsRun.map((c, i) => visible.has(`${id}:check:${i}`) && column(v, [
      row(v, [
        flexible(v, clip(c.command, 12_000), { mono: true, size: 'footnote' }),
        text(v, `exit ${c.exitCode}`, { size: 'footnote', color: c.exitCode === 0 ? 'success' : 'error' }),
      ]),
      c.observation && dim(v, clip(c.observation, 600)),
    ])),
    ...handoff.discoveredIssues.map((issue, i) => visible.has(`${id}:issue:${i}`) && column(v, [
      row(v, [
        badge(v, issue.severity, SEVERITY_TONES[issue.severity] ?? 'warning'),
        v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, clip(issue.description, 1_000), { size: 'footnote' })] }),
      ], { alignItems: 'flex-start' }),
      issue.suggestedFix && dim(v, `→ ${clip(issue.suggestedFix, 600)}`),
    ])),
  ];
  return rows.some(Boolean) ? card(v, rows) : null;
}

function prepareReply(
  v: View, session: Session, worker: WorkerRunMeta, round: TranscriptRound, isLast: boolean, handoff: HandoffRecord | null
) {
  const { sb } = v;
  const { t } = sb;
  const state = replyState(round, isLast, worker.status);
  const running = state === 'running';
  const { process, conclusion } = splitReply(round.segments, state);
  const receipt = running ? null : handoff;
  const prose = conclusion || receipt?.handoff.salientSummary || '';
  const files = running ? [] : round.producedFiles;
  if (state === 'completed' && process.length === 0 && !prose && !receipt && files.length === 0) return null;

  const id = `reply:${round.index}`;
  const time = replyTime(round, state);
  const pill = receipt && receiptStatusPill(receipt, t);
  const checkable = Boolean(
    receipt && receipt.handoff.verification.commandsRun.length + receipt.handoff.discoveredIssues.length > 0
  );
  const undone = receipt && !conclusion ? receipt.handoff.whatWasLeftUndone?.trim() : '';
  const duration = running ? null : roundDurationMs(round, state, isLast, worker, Date.now());
  const operations = countOperations(process);
  const summary = [
    state === 'interrupted' && t(isLast && unexpectedInterruption(worker) ? 'session.status.unexpected' : 'session.status.interrupted'),
    state === 'failed' && t('session.status.failed'),
    duration != null && t('session.processed', { duration: formatDuration(duration) }),
    state === 'completed' && operations > 0 &&
      t(operations === 1 ? 'session.operations_one' : 'session.operations', { count: operations }),
  ].filter(Boolean).join(' · ') || (process.length > 0 ? t('session.processLog') : '');
  const lastError = process.filter((s) => s.kind === 'error').at(-1);
  const failed = state === 'failed' && isLast && !prose
    ? (lastError?.kind === 'error' ? lastError.text : '') || worker.failureReason || '' : '';
  const allFiles = session.open.has(`${id}:files`);
  const flat = isDesktop(v);
  // A live round also has an endedAt timestamp. Only an explicit round status marks its end.
  const iconStatus = running && flat ? round.status ?? worker.status : state === 'interrupted' ? 'completed' : state;
  const shown = allFiles ? files : files.slice(0, MAX_FILES);
  const checks = receipt && checkable && session.open.has(`${id}:receipt`) ? receipt.handoff : null;
  const expanded = running || session.open.has(id);
  const logo = flat
    ? brandSvg(worker.provider, iconStatus === 'failed' ? 'failed' : undefined, 16, iconStatus === 'running').length + worker.provider.length
    : 1;
  const header = logo + t(workerRoleLabelKey(worker.role)).length + time.length
    + (pill ? foldChars(flat, pill.label) + 2 : 0)
    + (expanded && !running && process.length ? foldChars(flat, summary) : 0)
    + (files.length > MAX_FILES ? 128 : 0);
  const group = { id, header };
  const items: PageItem[] = [];
  const add = (key: string, chars: number) => items.push({ key, chars, reply: group });
  if (checks) {
    checks.verification.commandsRun.forEach((c, i) =>
      add(`${id}:check:${i}`, clippedLength(c.command) + clippedLength(c.observation ?? '', 600) + 40));
    checks.discoveredIssues.forEach((issue, i) =>
      add(`${id}:issue:${i}`, clippedLength(issue.description, 1_000) + clippedLength(issue.suggestedFix ?? '', 600) + 40));
  }
  if (expanded && process.length) {
    process.forEach((segment, i) => {
      const key = `${id}:${i}`;
      add(key, segmentChars(segment, session.open.has(key), flat, t));
    });
  } else if (summary) add(id, process.length ? foldChars(flat, summary) : summary.length);
  if (prose) add(`${id}:prose`, clippedLength(prose));
  if (undone) add(`${id}:undone`, clippedLength(undone, 2_000) + t('session.leftUndone').length + 2);
  if (failed) add(`${id}:failure`, foldChars(flat, errorLabel(failed, t('session.status.failed'))) +
    (session.open.has(`${id}:failure`) ? clippedLength(failed, 4_000) : 0));
  shown.forEach((file, i) => add(`${id}:file:${i}`, 2 * clippedLength(file.name) + clippedLength(file.relativePath)
    + (flat ? ICONS.files.source.length : 1) + 40));
  if (!items.length) add(id, 0);

  const draw = (visible: Set<string>) => {
    if (!items.some(({ key }) => visible.has(key))) return null;
    const hasProcess = visible.has(id) || process.some((_, i) => visible.has(`${id}:${i}`));
    const shownFiles = shown.flatMap((file, i) => {
      if (!visible.has(`${id}:file:${i}`)) return [];
      const name = clip(file.name, 12_000);
      const path = clip(file.relativePath, 12_000);
      const change = t(file.kind === 'created' ? 'session.producedCreated' : 'session.producedEdited');
      return listRow(v, `${id}:file:${file.absPath}`, name, {
        lead: flat ? [icon(v, ICONS.files, '')] : [dim(v, '▤'), text(v, name)],
        title: flat ? flexible(v, name, { size: 'footnote', weight: 'medium' }) : flexible(v, path, { mono: true, size: 'caption', dimColor: true }),
        under: flat && caption(v, path, { wrap: 'truncate-start' }),
        trail: [(flat ? fixed : dim)(v, change)],
        act: () => sb.openFile(file.absPath),
      });
    });

    return column(v, [
      row(v, [
        workerIcon(v, { ...worker, status: iconStatus }),
        roleBadge(v, t(workerRoleLabelKey(worker.role)), worker.role),
        time && (flat ? fixed : dim)(v, time),
        pill && (checkable
          ? flat ? tagButton(v, `${id}:receipt`, pill.label, PILL_TONES[pill.cls], !session.open.has(`${id}:receipt`), () =>
            toggle(session.open, `${id}:receipt`))
          : button(v, `${id}:receipt`, `${pill.label} ${session.open.has(`${id}:receipt`) ? '▾' : '▸'}`, () =>
            toggle(session.open, `${id}:receipt`), { plain: true })
          : badge(v, pill.label, PILL_TONES[pill.cls])),
      ], flat ? { columnGap: SPACE.tight } : {}),
      checks && verification(v, checks, id, visible),
      !hasProcess ? null : running ? process.length > 0 && timeline(v, session, process, id, visible)
        : !summary ? null
        : process.length > 0 ? disclosure(v, session, id, summary, () => timeline(v, session, process, id, visible))
        : dim(v, summary),
      visible.has(`${id}:prose`) && prose && markdown(v, prose),
      visible.has(`${id}:undone`) && undone && (flat ? column(v, [
        caption(v, t('session.leftUndone'), { weight: 'medium' }), text(v, clip(undone, 2_000), { size: 'footnote' }),
      ], { rowGap: py(2) }) : callout(v, `${t('session.leftUndone')}: ${clip(undone, 2_000)}`, 'warning')),
      visible.has(`${id}:failure`) && failed && failure(v, session, `${id}:failure`, failed, 'session.status.failed'),
      ...(flat && shownFiles.length > 0 ? [framed(v, shownFiles)] : shownFiles),
      shownFiles.length > 0 && files.length > MAX_FILES && textButton(
        v, `${id}:files`, allFiles ? t('session.showLess') : t('session.showMore', { count: files.length - MAX_FILES }),
        () => toggle(session.open, `${id}:files`)
      ),
    ], { rowGap: flat ? py(5) : 'xs' });
  };
  return { id, running, items, draw };
}

export function drawSession(v: View, workerId: string): Node {
  const { sb } = v;
  const { t, snapshot } = sb;
  const session = sb.sessions.get(workerId);
  if (!session || (session.loading && !session.transcript)) return empty(v, t('session.loading'));
  const { transcript } = session;
  // The latest snapshot can arrive before the transcript refresh.
  const worker = isDesktop(v) ? snapshot.workers.find((w) => w.workerId === workerId) ?? session.worker : session.worker;
  if (!worker) return empty(v, t('session.notFound', { id: workerId }));

  const rounds = transcript?.rounds ?? [];
  const handoffAt = handoffRoundAt(rounds, session.handoff);
  const metrics = transcript?.metrics;
  const meta = [
    metrics?.durationMs && formatDuration(metrics.durationMs),
    metrics?.numTurns && t('session.turns', { count: metrics.numTurns }),
  ].filter(Boolean).join(' · ');
  const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider);
  const label = cli?.label || worker.provider;
  const done = hasWorkerResult(worker);

  const flat = isDesktop(v);
  const aside = meta && (flat ? caption(v, meta, { tabular: true }) : dim(v, meta));
  const items: PageItem[] = [];
  const replies = rounds.map((round, i) => {
    const { prompt: p, index } = round;
    if (p.text || p.kind === 'auto_retry') {
      const key = `prompt:${index}`;
      const logo = flat ? (p.kind === 'user' ? ICONS.user.source.length : brandSvg(getHostDescriptor(p.host).brand).length) : 0;
      const folded = longBrief(p) && !session.open.has(key);
      const size = folded ? clippedLength(p.text, 2_000) + (flat ? BRIEF_FADE.length : 0) : clippedLength(p.text);
      items.push({ key, chars: p.kind === 'auto_retry' ? 160 : size + logo + 128 });
    }
    const info = prepareReply(v, session, worker, round, i === rounds.length - 1, i === handoffAt ? session.handoff : null);
    if (info) items.push(...info.items);
    return info;
  });

  const anchor = session.page;
  let last = anchor ? items.findIndex((item) => item.key === anchor.last) : -1;
  // Folding a process can replace the page's last segment with its summary, or vice versa.
  if (anchor && last < 0) {
    const id = anchor.last.split(':', 2).join(':');
    last = items.map((item) => item.reply?.id).lastIndexOf(id);
  }
  const { start, end } = pageRange(items, last < 0 ? items.length - 1 : last, -1, anchor?.first);
  const visible = new Set(items.slice(start, end).map((item) => item.key));
  const turn = (from: number, step: 1 | -1) => {
    const page = pageRange(items, from, step);
    const first = items[page.start];
    const last = items[page.end - 1];
    if (!first || !last) return;
    session.page = page.end === items.length ? null : { first: first.key, last: last.key };
    // Keep a live process visible if another round starts while reading its history.
    const live = replies.at(-1);
    if (live?.running && last.reply?.id === live.id && session.page) session.open.add(live.id);
  };
  const messages = [
    rounds.length === 0 && empty(v, t('session.noEvents')),
    start > 0 && textButton(v, 'session-earlier', t('session.earlier'), () => turn(start - 1, -1)),
    end < items.length && textButton(v, 'session-latest', t('session.backToLatest'), () => { session.page = null; }),
    ...rounds.flatMap((round, i) => [
      visible.has(`prompt:${round.index}`) && prompt(v, session, round),
      replies[i]?.draw(visible),
    ]),
    end < items.length && textButton(v, 'session-later', t('session.later'), () => turn(end, 1)),
  ];

  return column(v, [
    row(v, [
      workerIcon(v, worker),
      flat ? v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, worker.title, { size: 'footnote', weight: 'semibold', wrap: 'truncate-end' })] })
        : flexible(v, stripDuplicatedRolePrefix(worker.title), { weight: 'semibold' }),
      flat ? tagButton(v, 'session-task', sb.taskLabel(worker.taskId), undefined, undefined, () => sb.select('tasks'))
        : pillButton(v, 'session-task', sb.taskLabel(worker.taskId), () => sb.select('tasks')),
      flat && spacer(v),
      done && !worker.orchestratorNotified && !sb.reporting.has(workerId) &&
        button(v, 'session-report', t('session.report'), () => sb.run(sb.report(worker)), { variant: 'primary' }),
    ], flat ? { paddingX: SPACE.inset, columnGap: SPACE.tight, height: SIZE.inner } : {}),
    aside && (flat ? inset(v, aside) : aside),
    flat && column(v, [hairline(v)], { paddingTop: py(4), paddingBottom: py(8) }),
    worker.failureReason === 'cli_not_found' && card(v, [
      text(v, t('session.cliMissingTitle', { cli: label }), { weight: 'semibold' }),
      dim(v, t('session.cliMissingBody', { cli: label })),
      row(v, [
        cli?.installCommand &&
          button(v, 'session-install', t('session.installCli', { cli: label }), () => sb.run(sb.installCli(worker.provider)), { variant: 'primary' }),
        button(v, 'session-settings', t('session.openSettings'), () => sb.open('settings')),
      ]),
    ], 'warning'),
    ...(flat ? [column(v, messages, { paddingX: SPACE.inset, rowGap: py(14) })] : messages),
  ], { rowGap: flat ? py(2) : 1 });
}

const isLive = ({ status }: WorkerRunMeta) => status === 'running' || status === 'pending';

const MAX_LINES = 6;

/**
 * Lines that a message takes in the composer. It rather counts one too many, because a line that does not fit
 * is cut off, and leaves room for some words that an input method composes: the app tells of those only later.
 */
export function draftLines({ columns = 60 }: View, message: string): number {
  if (!message) return 1;
  const room = Math.max(80, columns * 8.4 - 44 - 2 * SHADOW_GAP);
  const width = (line: string) => [...line].reduce((sum, char) => sum + (char > '\u2e7f' ? 14.5 : 8.4), 0);
  const lines = message.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil((width(line) + 90) / room)), 0);
  return Math.min(MAX_LINES, lines);
}

const SHADOW_BOTTOM = 11;
const draftHeight = (lines: number) => 20 * lines + 12;
// Frame, padding, controls and gap add 46px to the field.
const sheetHeight = (lines: number) => draftHeight(lines) + 46;
const FADE_ABOVE = 20;
const COMPOSER_FADE = paneFade(FADE_ABOVE, FADE_ABOVE - 2);

// Cover one extra row for the rounded offset and pane inset. The page clips it at the content edge.
function composerShade(v: View, lines: number): Node {
  return column(v, [
    v.el.Svg({ source: COMPOSER_FADE, alt: '' }),
    v.el.Box({ flexGrow: 1, backgroundColor: 'userMessageBackground', children: [] }),
  ], {
    position: 'absolute', left: 0, right: 0, bottom: -1,
    height: ph(FADE_ABOVE + sheetHeight(lines) + SHADOW_BOTTOM) + 1,
  });
}

/** Lines that the composer takes on the desktop app. */
export function composerHeight(v: View, workerId: string): number {
  const { sb } = v;
  const session = sb.sessions.get(workerId);
  if (!session?.worker) return 0;
  const width = Math.max(80, (v.columns ?? 36) * 8.4 - 56);
  const lines = draftLines(v, session.draft.text);
  const progress = isLive(session.worker) ? 30 : 0;
  if (v.scrollOffset === undefined) return ph(74 + SHADOW_BOTTOM + draftHeight(lines) + progress + (session.error ? 40 : 0));
  const error = session.error ? 22 + 17 * Math.ceil(wordWidth(session.error) / width) : 0;
  return ph(8 + SHADOW_BOTTOM + sheetHeight(lines) + progress + error);
}

// The last row can shrink to the actual content edge when the reported offset rounds up.
export function dockComposer(v: View, composer: Node, hidden: boolean): Node {
  const edges = { position: 'absolute', left: 0, right: 0 };
  if (hidden) return column(v, [composer], { ...edges, top: 0, height: 0, overflow: 'hidden' });
  if (v.atEnd) return column(v, [composer], { ...edges, bottom: 0 });
  const end = v.scrollOffset! + v.rows!;
  return column(v, [
    column(v, [column(v, [composer], { ...edges, bottom: 0 })], { height: 1, minHeight: 0, flexShrink: 1 }),
  ], { ...edges, top: end - 1, bottom: 0 });
}

export function drawComposer(v: View, workerId: string): Node | null {
  const { sb } = v;
  const { t, snapshot } = sb;
  const session = sb.sessions.get(workerId);
  const worker = session?.worker;
  if (!session || !worker) return null;
  const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider);
  const live = isLive(worker);
  const since = live ? Date.parse(processingStartedAt(session.transcript?.rounds ?? [], worker.createdAt)) : NaN;
  const flat = isDesktop(v);
  const progress = t('session.processing', { duration: formatDuration(Number.isFinite(since) ? Date.now() - since : 0) });
  const send = (value: string) => {
    session.draft.text = value;
    sb.run(sb.sendToWorker(workerId, value));
  };
  const blank = !session.draft.text.trim();
  const place = flat ? { up: true, bare: true } : { up: true };
  const tier = session.tierDraft === undefined ? worker.serviceTier : session.tierDraft;
  const stop = () => sb.run(sb.interrupt(workerId));
  const progressLine = live && (flat
    ? row(v, [dot(v, 'running', 'suggestion'), fixed(v, progress, { tabular: true })], {
      ...soft(FILL.group, px(8), ph(22), 'round'), columnGap: SPACE.tight,
    })
    : dim(v, `● ${progress}`, { tabular: true }));
  const problem = session.error && callout(v, session.error, 'error');
  const words = t(worker.status === 'running' ? 'session.steerPlaceholder' : 'session.messagePlaceholder');
  const lines = draftLines(v, session.draft.text);
  const input = v.el.Input({
    key: session.draft.key(`draft:${workerId}`),
    ...(!flat && { placeholder: words }),
    value: session.draft.seed,
    rows: flat ? Math.max(2, lines) : 3,
    onInput: (value: string) => {
      const before = session.draft.text;
      session.draft.text = value;
      // The words of the empty field, the send button and the height are all that a letter may change.
      if (!before !== !value || !before.trim() !== !value.trim() || (flat && draftLines(v, before) !== draftLines(v, value))) sb.host.redraw();
    },
    onSubmit: send,
  });
  const field = [
    flat ? oneLine(v, input, hint(v, `draft:${workerId}`, session.draft, words), ph(draftHeight(lines)), lines) : input,
    row(v, [
      select(v, `model:${workerId}`, session.model, buildModelOptions(cli, session.model), (value) => {
        session.model = value;
        const { options, defaultEffort } = resolveEffortChoices(cli, value);
        if (!options.some((o) => o.value === session.effort)) session.effort = defaultEffort as ReasoningEffort;
      }, undefined, place),
      select(v, `effort:${workerId}`, session.effort, resolveEffortChoices(cli, session.model).options, (value) => {
        session.effort = value as ReasoningEffort;
      }, undefined, place),
      supportsServiceTier(worker.provider) && select(v, `tier:${workerId}`, tier ?? 'inherit', serviceTierOptions(t),
        (value) => { session.tierDraft = selectedServiceTier(value) ?? null; }, undefined, { ...place, right: true }),
      spacer(v),
      live && blank && (flat ? discButton(v, 'session-stop', '■', t('session.stop'), stop, 'error') : button(v, 'session-stop', t('session.stop'), stop)),
      flat && (blank ? !live : session.sending) && discIdle(v, '↑'),
      !blank && !session.sending && (flat ? discButton(v, 'session-send', '↑', t(live ? 'session.sendSteer' : 'session.sendMessage'), () => send(session.draft.text))
        : button(v, 'session-send', '↵', () => send(session.draft.text), { variant: 'primary' })),
    ], flat ? { columnGap: px(2), height: SIZE.inner } : { flexWrap: 'wrap' }),
  ];
  if (!flat) return column(v, [progressLine, problem, ...field], { rowGap: 'xs', paddingTop: 'xs' });
  const box = lifted(v, field, { borderStyle: 'round', padding: 0, paddingX: SPACE.inset, paddingY: py(8), rowGap: py(4) });
  const rows = v.scrollOffset === undefined ? 0 : v.rows ?? 0;
  const floating = rows > 0;
  const shade = floating && !v.atEnd && composerShade(v, lines);
  // An absolute child makes the app paint its parent above the shade and the pointer target.
  const front = () => floating && v.el.Box({ position: 'absolute', children: [] });
  const sheet = sb.floating ? (floating ? column(v, [front(), box]) : box) : column(v, floated(v, [box]));
  const notice = (line: Node | false | null) => line
    ? lifted(v, [front(), line], { borderStyle: 'round', borderColor: FILL.none, padding: 0, alignSelf: 'flex-start' }) : line;
  const error = floating ? notice(problem) : problem;
  return column(v, [
    shade, floating && sb.popup && backdrop(v, -rows, -1), notice(progressLine), error, sheet,
  ], { rowGap: py(6), paddingTop: SPACE.blocks, paddingBottom: py(SHADOW_BOTTOM), paddingX: px(SHADOW_GAP) });
}
