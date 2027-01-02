import type { MergeMethodUi, PullRequestSummary } from '../../../ui/types';
import { relativeTime } from '../../../ui/utils/format';
import { MERGE_METHOD_KEYS } from '../../../ui/utils/merge-methods';
import {
  SIZE, SPACE, badge, button, buttonWhen, callout, capped, caption, column, dim, empty, fixed, framed, icon, iconButton, isDesktop, link, page, picture, px, py, row,
  search, sectionHead, select, shrinking, text, toggle, toolbar, type Node, type View,
} from './kit';
import { CI_SVG, ICONS } from './icons';
import { isMultiRepoSnapshot, prRowRef, refLabel, refRepoKey, refUrl, snapshotRefs, type EntityRef } from './references';

const GROUPS = [
  ['OPEN', 'prs.group.open', 'success'],
  ['CLOSED', 'prs.group.closed', 'error'],
  ['MERGED', 'prs.group.merged', 'merged'],
] as const;

const CI_MARKS = { pass: ['✓', 'success'], fail: ['✕', 'error'], pending: ['●', 'warning'], none: null } as const;

const STATE_ICONS = { OPEN: ICONS.prOpen, CLOSED: ICONS.prClosed, MERGED: ICONS.prMerged } as const;

/** A link keeps lines of 20px, whatever the size of its text. */
const LINE_HEIGHT = 1;

function prRow(v: View, pr: PullRequestSummary, color: string, multi: boolean): Node {
  const { sb } = v;
  const { prs: view, t } = sb;
  const ci = CI_MARKS[pr.ciStatus];
  const merging = view.merging.has(pr.number);
  const method = view.method.get(pr.number) ?? 'squash';
  const about = `#${pr.number} · ${relativeTime(pr.updatedAt)}${pr.isDraft ? ` · ${t('prs.draft')}` : ''}`;
  const changed = pr.additions + pr.deletions > 0;
  const mergeable = pr.state === 'OPEN' && !pr.isDraft && !!pr.headRefOid;
  const flat = isDesktop(v);
  const merge = mergeable && [
    buttonWhen(v, !merging && !view.loading, `merge:${pr.number}`, t(merging ? 'prs.merging' : 'prs.merge'), () => sb.run(sb.mergePr(pr))),
    select(
      v, `method:${pr.number}`, method,
      (Object.keys(MERGE_METHOD_KEYS) as MergeMethodUi[]).map((value) => ({ value, label: t(MERGE_METHOD_KEYS[value].subKey) })),
      (value) => view.method.set(pr.number, value as MergeMethodUi)
    ),
  ];
  const mark = icon(v, STATE_ICONS[pr.state], '', { color });
  if (flat) {
    return row(v, [
      row(v, [mark], { height: LINE_HEIGHT, flexShrink: 0 }),
      column(v, [
        row(v, [
          multi && badge(v, pr.repo),
          shrinking(v, link(v, pr.url, pr.title, { size: 'footnote', weight: 'medium', color: 'text' })),
          row(v, [
            changed && fixed(v, `+${pr.additions}`, { color: 'success', dimColor: false, tabular: true }),
            changed && fixed(v, `−${pr.deletions}`, { color: 'error', dimColor: false, tabular: true }),
            // Keeps its place when there is no check, so that the numbers line up.
            v.el.Box({ width: px(14), flexShrink: 0, children: ci ? [picture(v, CI_SVG[pr.ciStatus as keyof typeof CI_SVG], pr.ciStatus, null)!] : [] }),
          ], { height: LINE_HEIGHT, flexShrink: 0, columnGap: SPACE.tight }),
        ], { alignItems: 'flex-start', columnGap: SPACE.gap }),
        caption(v, about, { wrap: 'truncate-end' }),
        merge && row(v, merge, { columnGap: SPACE.tight, paddingTop: py(6) }),
      ], { flexGrow: 1, flexShrink: 1, minWidth: 0 }),
    ], { alignItems: 'flex-start', columnGap: SPACE.gap, paddingX: SPACE.inset, paddingY: py(7) });
  }
  return column(v, [
    row(v, [mark, multi && badge(v, pr.repo), shrinking(v, link(v, pr.url, pr.title)), ci && text(v, ci[0], { color: ci[1] })]),
    row(v, [
      dim(v, about),
      changed && text(v, `+${pr.additions}`, { color: 'success', size: 'footnote', tabular: true }),
      changed && text(v, `-${pr.deletions}`, { color: 'error', size: 'footnote', tabular: true }),
    ], { paddingLeft: 2 }),
    merge && row(v, merge, { paddingLeft: 2 }),
  ], { paddingBottom: 'xs' });
}

function linkedRefRow(v: View, ref: EntityRef, multi: boolean): Node {
  const href = refUrl(ref);
  const label = refLabel(ref, multi);
  const mark = icon(v, ref.kind === 'pr' ? ICONS.prOpen : ICONS.issue, '');
  if (isDesktop(v)) {
    return row(v, [
      mark,
      href ? link(v, href, label, { size: 'footnote', color: 'text' }) : text(v, label, { size: 'footnote' }),
    ], { paddingX: SPACE.inset, height: SIZE.line, columnGap: SPACE.gap });
  }
  return row(v, [mark, href ? link(v, href, label) : text(v, label)]);
}

export function drawPrs(v: View): Node {
  const { sb } = v;
  const { prs: view, t } = sb;
  const multi = isMultiRepoSnapshot(sb.snapshot);
  const q = view.query.text.trim().toLowerCase();
  const found = view.prs.filter((pr) => [pr.title, String(pr.number), pr.headRefName].some((s) => s.toLowerCase().includes(q)));
  const groups = GROUPS.flatMap(([state, label, color]) => {
    const items = found.filter((pr) => pr.state === state);
    if (items.length === 0) return [];
    const closed = view.collapsed.has(state);
    return [column(v, [
      sectionHead(v, `prs:${state}`, t(label), items.length, closed, () => toggle(view.collapsed, state)),
      ...(closed ? [] : items.map((pr) => prRow(v, pr, color, multi))),
    ])];
  });
  const linkedRefs = snapshotRefs(sb.snapshot)
    .filter((ref) => {
      if (q) {
        const hay = `${refLabel(ref, multi)} ${ref.owner ?? ''} ${ref.repo ?? ''} ${ref.number ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return !(ref.kind === 'pr' && view.prs.some((pr) => prRowRef(pr) === refRepoKey(ref)));
    });
  const linked = linkedRefs.length > 0 && framed(v, capped(v, 'prs:linked', linkedRefs, (ref) => [linkedRefRow(v, ref, multi)]));

  const field = search(v, 'prs-search', view.query, t('prs.searchPlaceholder'));
  const reload = () => sb.run(sb.loadPrs(true));
  return page(v, [
    ...(isDesktop(v) ? [toolbar(v, [
      shrinking(v, field),
      view.loading ? fixed(v, t('prs.loading')) : iconButton(v, 'prs-refresh', ICONS.refresh, t('prs.refresh'), reload),
    ])] : [
      field,
      row(v, [view.loading ? dim(v, t('prs.loading')) : button(v, 'prs-refresh', `↻ ${t('prs.refresh')}`, reload, { plain: true, dimColor: true })]),
    ]),
    view.error && callout(v, view.error, 'error'),
    ...groups,
    linked,
    groups.length === 0 && !view.loading && linkedRefs.length === 0 && empty(v, view.repo ? t('prs.emptyRepo', { repo: view.repo }) : t('prs.empty')),
  ]);
}
