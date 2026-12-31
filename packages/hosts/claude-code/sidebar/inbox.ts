import type { AttentionItem, PendingQuestionSet } from '../../../ui/types';
import { parseOption, resolveBackendAction } from '../../../ui/utils/inbox-actions';
import { ICONS, brandSvg } from './icons';
import { Field, type Sidebar } from './sidebar';
import {
  FILL, SIZE, SPACE, badge, button, buttonWhen, card, check, clip, column, dim, dot, empty, fixed, flexible, framed, hairline,
  hint, icon, iconButton, isDesktop, listRow, oneLine, page, picture, px, py, row, shrinking, soft, spacer, text, type Node, type View,
} from './kit';

type QueueItem =
  | { kind: 'decision'; id: string; set: PendingQuestionSet }
  | { kind: 'attention'; id: string; item: AttentionItem };

type Question = PendingQuestionSet['questions'][number];

export function queueOf({ snapshot }: Sidebar): QueueItem[] {
  return [
    ...snapshot.pendingQuestions.flatMap((set): QueueItem[] => (set.status === 'pending' ? [{ kind: 'decision', id: set.id, set }] : [])),
    ...snapshot.attentionItems.flatMap((item): QueueItem[] => (item.dismissed ? [] : [{ kind: 'attention', id: item.id, item }])),
  ];
}

const slot = (set: PendingQuestionSet, index: number) => `${set.id}:${index}`;

function customField({ inbox }: Sidebar, set: PendingQuestionSet, index: number): Field {
  const key = slot(set, index);
  const field = inbox.custom.get(key) ?? new Field();
  inbox.custom.set(key, field);
  return field;
}

/** The first option is picked until the person picks another, except where several may be ticked. */
function picks({ inbox }: Sidebar, set: PendingQuestionSet, index: number, q: Question): string[] {
  return inbox.selected.get(slot(set, index)) ?? (q.multiSelect === true ? [] : q.options.slice(0, 1));
}

function pick(sb: Sidebar, set: PendingQuestionSet, index: number, q: Question, option: string): void {
  const custom = customField(sb, set, index);
  const current = custom.text.trim() ? [] : (sb.inbox.selected.get(slot(set, index)) ?? []);
  if (custom.text) custom.set('');
  sb.inbox.selected.set(
    slot(set, index),
    q.multiSelect !== true ? [option]
      : current.includes(option) ? current.filter((p) => p !== option) : [...current, option]
  );
}

function answersOf(sb: Sidebar, set: PendingQuestionSet) {
  return set.questions.map((q, index) => {
    const raw = customField(sb, set, index).text;
    const { header, question } = q;
    // Even a typed option label is free text. A blank draft disables submission.
    if (q.mergeAction && raw) return { header, question, answer: raw.trim(), custom: true };
    const chosen = picks(sb, set, index, q);
    return { header, question, answer: raw.trim() || (q.multiSelect === true ? chosen : (chosen[0] ?? '')) };
  });
}

function stateOf(sb: Sidebar, set: PendingQuestionSet) {
  const merging = sb.mergingSetId === set.id;
  const answers = answersOf(sb, set);
  const action = resolveBackendAction(set, answers, sb.snapshot);
  return {
    answers,
    action,
    merging,
    // Only one merge pipeline may run at a time.
    blocked: merging || (action !== null && sb.mergingSetId !== null) || answers.some((a) => a.answer.length === 0),
    // A running pipeline may already have changed the snapshot the action was derived from.
    accept: action ? action.kind === 'accept' : sb.snapshot.capabilities?.hasGitWorktree === false,
  };
}

function submit(sb: Sidebar, set: PendingQuestionSet): void {
  // Read again at the press, because the drawn answers are as old as the last redraw.
  const { blocked, answers } = stateOf(sb, set);
  if (!blocked) sb.run(sb.answer(set, answers));
}

function heading(v: View, items: QueueItem[], index: number, author: string, taskId: string, label: string): Node {
  const { sb } = v;
  const move = (delta: number) => () => {
    sb.inbox.activeId = items[(index + delta + items.length) % items.length]!.id;
  };
  if (isDesktop(v)) {
    return column(v, [
      row(v, [
        items[index]!.kind === 'decision' ? picture(v, brandSvg('claude'), '', null) : icon(v, ICONS.files, ''),
        fixed(v, author, { weight: 'medium', dimColor: false }),
        taskId && fixed(v, taskId, { tabular: true }),
        label ? flexible(v, label, { size: 'caption', dimColor: true }) : spacer(v),
        items.length > 1 && fixed(v, `${index + 1}/${items.length}`, { tabular: true }),
        items.length > 1 && row(v, [
          iconButton(v, 'inbox-previous', ICONS.left, '‹', move(-1), false, 'small', '['),
          iconButton(v, 'inbox-next', ICONS.right, '›', move(1), false, 'small', ']'),
        ], { columnGap: 0, flexShrink: 0 }),
      ], { height: SIZE.inner, columnGap: SPACE.gap }),
      hairline(v),
    ], { rowGap: SPACE.blocks });
  }
  return row(v, [
    text(v, author, { size: 'footnote', weight: 'semibold' }),
    taskId && dim(v, taskId, { mono: true }),
    v.el.Box({ flexGrow: 1, children: [] }),
    label && dim(v, label),
    items.length > 1 && dim(v, `${index + 1}/${items.length}`, { tabular: true }),
    items.length > 1 && button(v, 'inbox-previous', '‹', move(-1), { plain: true, hotkey: '[' }),
    items.length > 1 && button(v, 'inbox-next', '›', move(1), { plain: true, hotkey: ']' }),
  ]);
}

function decision(v: View, items: QueueItem[], index: number, set: PendingQuestionSet): Node {
  const { sb } = v;
  const { t } = sb;
  const { action, merging, blocked, accept } = stateOf(sb, set);
  const flat = isDesktop(v);
  const several = set.questions.length > 1;
  const pending = sb.pendingQuestions().length;
  const label = merging ? t(accept ? 'inbox.accepting' : 'inbox.mergingAndVerifying')
    : action ? t(accept ? 'inbox.acceptAndDone' : 'inbox.mergeAndVerify')
    : t(pending > 1 ? 'inbox.next' : 'inbox.confirm');

  const reply = (_q: Question, qIndex: number) => {
    const custom = customField(sb, set, qIndex);
    const input = v.el.Input({
      ...(flat && { rows: 2 }),
      key: custom.key(`custom:${slot(set, qIndex)}`),
      ...(!flat && { placeholder: t('inbox.customPlaceholder') }),
      value: custom.seed,
      // The desktop app draws a second button for this name, beside the one below.
      ...(!flat && { submitLabel: label }),
      onInput: (value: string) => {
        custom.text = value;
        sb.host.redraw();
      },
      onSubmit: (value: string) => {
        custom.set(value);
        submit(sb, set);
        sb.host.redraw();
      },
    });
    return flat ? oneLine(v, input, hint(v, `custom:${slot(set, qIndex)}`, custom, t('inbox.customPlaceholder'))) : input;
  };

  const question = (q: Question, qIndex: number) => {
    const custom = customField(sb, set, qIndex);
    const typed = q.mergeAction ? custom.text : custom.text.trim();
    const chosen = picks(sb, set, qIndex, q);
    const options = q.options.map((raw, optionIndex) => {
      const option = parseOption(raw, optionIndex);
      const on = !typed && chosen.includes(raw);
      // Hotkeys reach the first question only, as the digits do in the original panel.
      const hotkey = qIndex === 0 && option.shortcut <= 9 ? String(option.shortcut) : undefined;
      const mark = check(v, on, q.multiSelect === true);
      return v.el.Button({
        key: `option:${slot(set, qIndex)}:${optionIndex}`,
        label: option.label,
        plain: true,
        ...(hotkey && { hotkey }),
        onPress: () => {
          pick(sb, set, qIndex, q, raw);
          sb.host.redraw();
        },
        children: [flat ? row(v, [
          mark,
          // An option may take several lines, because the person has to read all of it.
          v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, option.label, { size: 'footnote', ...(on && { weight: 'medium' }) })] }),
          option.recommended && fixed(v, t('inbox.recommended')),
          spacer(v),
          hotkey && fixed(v, hotkey, { tabular: true }),
        ], { width: '100%', paddingX: px(10), paddingY: py(8), columnGap: SPACE.gap }) : row(v, [
          mark,
          v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, option.label, on ? { weight: 'medium' } : {})] }),
          option.recommended && badge(v, t('inbox.recommended'), 'success'),
        ])],
      });
    });
    return column(v, [
      several && row(v, [badge(v, q.header)]),
      text(v, q.question, { weight: 'semibold' }),
      q.context && (flat
        ? column(v, [dim(v, clip(q.context, 4_000))], { ...soft(FILL.faint, px(10)), paddingY: py(8) })
        : dim(v, clip(q.context, 4_000), { size: 'body' })),
      flat ? framed(v, options) : column(v, options),
      (!flat || several) && reply(q, qIndex),
    ], { rowGap: flat ? SPACE.blocks : 'xs' });
  };

  return card(v, [
    heading(v, items, index, t('inbox.orchestrator'), set.taskId ? sb.taskLabel(set.taskId) : '', several ? '' : (set.questions[0]?.header ?? '')),
    action?.kind === 'pr' && dim(v, `${action.expectedRepo} ${action.prNumbers.map((n) => `#${n}`).join(', ')}`, { mono: true }),
    ...set.questions.map(question),
    row(v, [
      // One question leaves room for the field beside the button.
      flat && !several && shrinking(v, reply(set.questions[0]!, 0)),
      buttonWhen(v, !blocked, `submit:${set.id}`, label, () => submit(sb, set), { variant: 'primary' }),
    ], { justifyContent: 'flex-end' }),
  ]);
}

function attention(v: View, items: QueueItem[], index: number, item: AttentionItem): Node {
  const { sb } = v;
  const { t } = sb;
  return card(v, [
    heading(v, items, index, t('inbox.review'), item.taskId ? sb.taskLabel(item.taskId) : '', ''),
    text(v, item.note, { weight: 'semibold' }),
    dim(v, item.resolvedPath || item.target, { mono: true, ...(isDesktop(v) && { size: 'caption' }) }),
    row(v, [
      button(v, `attention-open:${item.id}`, t('inbox.open'), () => sb.openFile(item.resolvedPath)),
      button(v, `attention-done:${item.id}`, t('inbox.done'), () => sb.run(sb.dismissAttention(item.id)), { variant: 'primary' }),
    ], { justifyContent: 'flex-end' }),
  ]);
}

export function drawInbox(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const items = queueOf(sb);
  const index = Math.max(0, items.findIndex((item) => item.id === sb.inbox.activeId));
  const active = items[index];
  const title = (item: QueueItem) =>
    item.kind === 'attention' ? item.item.note || item.item.target || t('inbox.reviewRequested')
      : item.set.questions[0]?.question || item.set.questions[0]?.header || t('inbox.decisionNeeded');

  const flat = isDesktop(v);
  return page(v, [
    sb.buffered.length > 0 && row(v, [
      flexible(v, t('inbox.batchQueued', { count: sb.buffered.length }), { size: 'footnote' }),
      button(v, 'inbox-send', t('inbox.sendNow'), () => sb.flushAnswers(), { variant: 'primary' }),
    ]),
    items.length > 1 && column(v, items.map((item) => {
      const ref = item.kind === 'attention' ? item.item.taskId : item.set.taskId;
      const taskId = ref ? sb.taskLabel(ref) : '';
      const on = item === active;
      return listRow(v, `queue:${item.id}`, title(item), {
        on,
        height: SIZE.control,
        lead: [
          !flat && text(v, on ? '▸' : ' ', { color: 'suggestion' }),
          item.kind === 'decision' ? dot(v, 'waiting', 'warning') : dot(v, 'running', 'suggestion'),
          taskId && (flat ? fixed(v, taskId, { tabular: true }) : dim(v, taskId, { mono: true })),
        ],
        title: flexible(v, title(item), { dimColor: !on, ...(flat && { size: 'footnote', weight: 'medium' }) }),
        act: () => {
          sb.inbox.activeId = item.id;
        },
      });
    }), flat ? { rowGap: SPACE.rows } : {}),
    !active ? empty(v, t('inbox.empty'))
      : active.kind === 'decision' ? decision(v, items, index, active.set)
      : attention(v, items, index, active.item),
  ]);
}
