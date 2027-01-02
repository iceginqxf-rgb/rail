import { isTerminalStatus, type StatusColumn } from '../../../core/server/task-status';
import type { TaskRecord, WorkerRunMeta } from '../../../ui/types';
import { formatShortDate } from '../../../ui/utils/format';
import { labelledColumns } from '../../../ui/utils/task-columns';
import {
  UNASSIGNED_AGENT_ID,
  computeAgentCounts,
  computeStatusCounts,
  countActiveFilters,
  filterAndSortTasks,
  getTaskAgentIds,
  listFilterableAgents,
  type TaskSortDirection,
  type TaskSortField,
} from '../../../ui/utils/task-filter';
import { stripDuplicatedRolePrefix, workerRoleLabelKey } from '../../../ui/utils/worker-roles';
import {
  FILL, LINE, SIZE, SPACE, button, caption, capped, card, check, chevron, cliChip, column, dim, empty, fixed, flatButton, flexible, floatingToggle, hairline, hung,
  icon, inset, isDesktop, link, listRow, menuItem, menuLabel, page, picture, pillButton, px, py, roleBadge, row, search, sectionHead, sectionTitle, segmented, select,
  shrinking, soft, spacer, statusGlyph, text, textButton, toggle, toolbar, workerIcon, type Node, type View,
} from './kit';
import { ICONS, PRIORITY_SVG, brandSvg, type Icon } from './icons';
import { isMultiRepoSnapshot, refLabel, refUrl, taskLinkRefs, type EntityRef } from './references';

const MAX_VISIBLE_ENTITIES = 4;
const BOARD_COLUMN_WIDTH = 30;

const PRIORITY_MARKS = { Urgent: ['!!!', 'error'], High: ['!!', 'warning'], Medium: ['!', 'inactive'], Low: ['·', 'inactive'] } as const;

/** What an entry under an open task looks like. */
const ENTRY = { ...soft(FILL.none, px(6), SIZE.control), width: '100%' };

/** What stands under an open task and in the filter: an icon and one quiet line. */
const entry = (v: View, key: string, label: string, lead: Node | null, act: () => void, trail?: Node): Node =>
  flatButton(v, key, label, act, [lead, flexible(v, label, { size: 'caption', dimColor: true }), trail], ENTRY);

const sessionEntry = (v: View, key: string, worker: WorkerRunMeta, act: () => void): Node =>
  flatButton(v, key, worker.title, act, [
    workerIcon(v, worker),
    roleBadge(v, v.sb.t(workerRoleLabelKey(worker.role)), worker.role),
    flexible(v, stripDuplicatedRolePrefix(worker.title), { size: 'caption', weight: 'medium' }),
  ], ENTRY);

const linkEntry = (v: View, href: string, label: string, mark: Node | null): Node =>
  row(v, [mark, link(v, href, label, { size: 'caption', color: 'subtle' })], ENTRY);

interface Scope {
  columns: StatusColumn[];
  waiting: Set<string>;
  workersByTask: Map<string, WorkerRunMeta[]>;
}

function priorityMark(v: View, { priority }: TaskRecord): Node | null {
  const [mark, color] = priority ? PRIORITY_MARKS[priority] : [];
  return picture(v, PRIORITY_SVG[priority ?? 'none'], priority ?? '', mark ? text(v, mark, { color, size: 'caption' }) : null);
}

function entities(v: View, scope: Scope, task: TaskRecord): Node[] {
  const { sb } = v;
  const { snapshot } = sb;
  const flat = isDesktop(v);
  const multi = isMultiRepoSnapshot(snapshot);
  const items: Node[] = [];
  for (const [index, l] of task.links.entries()) {
    if (!('document' in l)) continue;
    const { path, label } = l.document;
    const file = path.startsWith('/') ? path : `${snapshot.state.workstreamDir}/${path}`;
    const key = `doc:${task.id}:${index}`;
    const open = () => sb.openFile(file);
    items.push(flat ? entry(v, key, label || path, icon(v, ICONS.files, ''), open) : button(v, key, `▤ ${label || path}`, open, { plain: true }));
  }
  const external = (url: string, mark: Icon, label: string) =>
    items.push(flat ? linkEntry(v, url, label, icon(v, mark, '')) : link(v, url, `${mark.glyph} ${label}`));
  const prIcon = (ref: EntityRef) =>
    ref.kind === 'pr' && task.status === 'done' ? ICONS.prMerged
      : ref.kind === 'pr' && task.status === 'canceled' ? ICONS.prClosed
      : ref.kind === 'pr' ? ICONS.prOpen : ICONS.issue;
  for (const ref of taskLinkRefs(task)) {
    const url = refUrl(ref);
    const label = refLabel(ref, multi);
    if (!url) {
      items.push(flat ? row(v, [icon(v, prIcon(ref), ''), text(v, label, { size: 'caption', color: 'subtle' })], ENTRY) : text(v, label));
      continue;
    }
    external(url, prIcon(ref), label);
  }
  const workers = new Map(snapshot.workers.map((w) => [w.workerId, w]));
  for (const id of getTaskAgentIds(task, scope.workersByTask)) {
    const worker = workers.get(id);
    if (!worker) continue;
    const key = `task-worker:${task.id}:${id}`;
    const open = () => sb.openSession(worker);
    items.push(
      flat ? sessionEntry(v, key, worker, open) : listRow(v, key, worker.title, {
        lead: [workerIcon(v, worker)],
        title: flexible(v, worker.title),
        trail: [dim(v, worker.provider)],
        act: open,
      })
    );
  }
  for (const sub of snapshot.tasks.filter((s) => s.parentTaskId === task.id)) {
    const key = `sub:${task.id}:${sub.id}`;
    const label = `${sb.taskLabel(sub.id)} ${sub.title}`;
    const glyph = statusGlyph(v, sub.status, scope.waiting.has(sub.id));
    const open = () => toggle(sb.tasks.expanded, sub.id);
    items.push(
      flat ? entry(v, key, label, glyph, open) : listRow(v, key, label, {
        lead: [glyph, dim(v, sub.id, { mono: true })],
        title: flexible(v, sub.title),
        act: open,
      })
    );
  }
  return items;
}

function taskDetails(v: View, scope: Scope, task: TaskRecord): Node | null {
  const { sb } = v;
  const items = entities(v, scope, task);
  if (!items.length) return null;
  const all = sb.tasks.allEntities.has(task.id);
  const hidden = items.length - MAX_VISIBLE_ENTITIES;
  const details = [
    ...(all ? items : items.slice(0, MAX_VISIBLE_ENTITIES)),
    hidden > 0 && inset(v, textButton(
      v, `entities:${task.id}`, all ? sb.t('tasks.showLess') : sb.t('tasks.showMore', { count: hidden }),
      () => toggle(sb.tasks.allEntities, task.id)
    )),
  ];
  if (!isDesktop(v)) return column(v, details, { paddingLeft: 3, paddingBottom: 'xs' });
  return row(v, [
    v.el.Box({ width: px(1), flexShrink: 0, backgroundColor: LINE, children: [] }),
    column(v, details, { flexGrow: 1, flexShrink: 1, minWidth: 0, rowGap: SPACE.rows }),
  ], { alignItems: 'stretch', columnGap: SPACE.tight, paddingLeft: px(14), paddingBottom: py(6) });
}

/** The bar over a group, as in `.ws-task-group`. */
const groupBar = (v: View, key: string, label: string, count: number, closed: boolean, act: () => void, glyph: Node): Node =>
  flatButton(v, key, `${label} ${count}`, act, [
    glyph,
    fixed(v, label, { weight: 'medium' }),
    fixed(v, String(count), { tabular: true }),
    spacer(v),
    chevron(v, closed),
  ], { ...soft(FILL.group, SPACE.inset, SIZE.control), width: '100%', columnGap: SPACE.gap });

/** One task, as in `.ws-task-row`. */
function taskRow(v: View, scope: Scope, task: TaskRecord, date: string, worker?: WorkerRunMeta): Node {
  const { expanded } = v.sb.tasks;
  return flatButton(v, `task:${task.id}`, `${v.sb.taskLabel(task.id)} ${task.title}`, () => toggle(expanded, task.id), [
    priorityMark(v, task),
    fixed(v, v.sb.taskLabel(task.id), { tabular: true }),
    statusGlyph(v, task.status, scope.waiting.has(task.id)),
    task.githubStatusPending && caption(v, '↑'),
    flexible(v, task.title, { size: 'footnote', weight: 'medium', ...(isTerminalStatus(task.status) && { dimColor: true }) }),
    worker && cliChip(v, worker),
    fixed(v, date, { tabular: true }),
  ], { ...soft(expanded.has(task.id) ? FILL.faint : FILL.none, SPACE.inset, SIZE.row), width: '100%', columnGap: SPACE.gap });
}

function list(v: View, scope: Scope, tasks: TaskRecord[]): Node[] {
  const { sb } = v;
  const { expanded, collapsed, sortField } = sb.tasks;
  const groups = [
    { key: 'waiting', label: sb.t('tasks.group.waiting'), items: tasks.filter((t) => scope.waiting.has(t.id)), glyph: statusGlyph(v, 'in_review', true) },
    ...scope.columns.map((col) => ({
      key: col.key as string,
      label: col.label,
      items: tasks.filter((t) => t.status === col.key && !scope.waiting.has(t.id)),
      glyph: statusGlyph(v, col.key),
    })),
  ];
  return groups.filter((g) => g.items.length > 0).map((group) => {
    const closed = collapsed.has(group.key);
    return column(v, [
      isDesktop(v)
        ? groupBar(v, `group:${group.key}`, group.label, group.items.length, closed, () => toggle(collapsed, group.key), group.glyph)
        : sectionHead(v, `group:${group.key}`, group.label, group.items.length, closed, () => toggle(collapsed, group.key), group.glyph),
      ...(closed ? [] : capped(v, `tasks:${group.key}`, group.items, (task) => {
        const [worker] = scope.workersByTask.get(task.id) ?? [];
        const done = isTerminalStatus(task.status);
        const date = formatShortDate(task[sortField] || task.updatedAt, sb.locale.rawLocale);
        return [
          isDesktop(v) ? taskRow(v, scope, task, date, worker) : listRow(v, `task:${task.id}`, `${sb.taskLabel(task.id)} ${task.title}`, {
            lead: [statusGlyph(v, task.status, scope.waiting.has(task.id)), dim(v, sb.taskLabel(task.id), { mono: true }), priorityMark(v, task)],
            title: flexible(v, task.title, { dimColor: done }),
            trail: [
              worker && cliChip(v, worker),
              task.githubStatusPending && dim(v, '↑'),
              dim(v, date, { tabular: true }),
            ],
            act: () => toggle(expanded, task.id),
          }),
          expanded.has(task.id) && taskDetails(v, scope, task),
        ];
      })),
    ], isDesktop(v) ? { rowGap: SPACE.rows } : {});
  });
}

function board(v: View, scope: Scope, tasks: TaskRecord[]): Node {
  const { sb } = v;
  const byId = new Map(sb.snapshot.tasks.map((t) => [t.id, t]));
  const multi = isMultiRepoSnapshot(sb.snapshot);
  const columns = scope.columns.map((col) => {
    const items = tasks.filter((t) => t.status === col.key);
    return column(v, [
      row(v, [
        statusGlyph(v, col.key),
        isDesktop(v) ? fixed(v, col.label, { weight: 'medium' }) : text(v, col.label, { size: 'footnote', weight: 'semibold' }),
        isDesktop(v) ? fixed(v, String(items.length), { tabular: true }) : dim(v, String(items.length)),
      ], isDesktop(v) ? { ...soft(FILL.group, SPACE.inset, SIZE.control), columnGap: SPACE.gap } : {}),
      ...capped(v, `board:${col.key}`, items, (task) => {
        const parent = task.parentTaskId ? byId.get(task.parentTaskId) : undefined;
        const [worker] = scope.workersByTask.get(task.id) ?? [];
        const refs = taskLinkRefs(task);
        const ref = refs.find((candidate) => candidate.kind === 'pr') ?? refs[0];
        const refHref = ref ? refUrl(ref) : undefined;
        return [card(v, [
          parent && caption(v, `${sb.taskLabel(parent.id)} › ${parent.title}`, { wrap: 'truncate-end' }),
          text(v, task.title, { maxLines: 3, ...(isDesktop(v) && { size: 'footnote', weight: 'medium' }) }),
          row(v, [
            priorityMark(v, task),
            isDesktop(v) ? fixed(v, sb.taskLabel(task.id), { tabular: true }) : dim(v, sb.taskLabel(task.id), { mono: true }),
            task.githubStatusPending && caption(v, '↑'),
            worker && (isDesktop(v)
              ? flatButton(v, `card-worker:${task.id}`, worker.provider, () => sb.openSession(worker), [
                cliChip(v, worker),
              ], { ...soft(FILL.none, 0, SIZE.inner), flexShrink: 0 })
              : button(v, `card-worker:${task.id}`, worker.provider, () => sb.openSession(worker), { plain: true })),
            ref && (refHref ? link(v, refHref, refLabel(ref, multi)) : text(v, refLabel(ref, multi), { size: 'caption' })),
          ]),
        ])];
      }),
    ], { width: BOARD_COLUMN_WIDTH, flexShrink: 0, rowGap: isDesktop(v) ? SPACE.blocks : 'xs' });
  });
  // Only the desktop app scrolls sideways. Elsewhere the columns wrap under each other.
  return v.el.Box({
    flexDirection: 'row',
    alignItems: 'flex-start',
    ...(isDesktop(v) ? { columnGap: px(8), overflowX: 'scroll' } : { gap: 1, flexWrap: 'wrap' }),
    children: columns,
  });
}

const ORDERS: Array<[TaskSortField, TaskSortDirection]> = [
  ['updatedAt', 'desc'], ['updatedAt', 'asc'], ['createdAt', 'desc'], ['createdAt', 'asc'],
];

const flip = <T>(items: T[], item: T) => (items.includes(item) ? items.filter((i) => i !== item) : [...items, item]);

/** What the filter offers, with the number of tasks behind each choice. */
function filterChoices({ sb }: View, scope: Scope) {
  const { tasks: view, snapshot } = sb;
  const query = view.query.text;
  const counts = computeStatusCounts(snapshot.tasks, scope.workersByTask, {
    agentIds: view.agentIds, query, keys: scope.columns.map((col) => col.key),
  });
  const agentCounts = computeAgentCounts(snapshot.tasks, scope.workersByTask, { statuses: view.statuses, query });
  return { counts, agentCounts, agents: listFilterableAgents(snapshot.workers, agentCounts.byWorkerId, view.agentIds) };
}

function filters(v: View, scope: Scope, clear: Node | false): Node {
  const { sb } = v;
  const { tasks: view, t } = sb;
  const { counts, agentCounts, agents } = filterChoices(v, scope);
  const option = (key: string, on: boolean, label: string, count: number, act: () => void) => listRow(v, key, label, {
    lead: [check(v, on, true)],
    title: flexible(v, label),
    trail: [dim(v, String(count), { tabular: true })],
    act,
  });
  return card(v, [
    sectionTitle(v, t('tasks.filterSection.status')),
    ...scope.columns.map((col) =>
      option(`filter-status:${col.key}`, view.statuses.includes(col.key), col.label, counts[col.key] ?? 0, () => {
        view.statuses = flip(view.statuses, col.key);
      })
    ),
    sectionTitle(v, t('tasks.filterSection.agent')),
    option('filter-agent:none', view.agentIds.includes(UNASSIGNED_AGENT_ID), t('tasks.filter.unassigned'), agentCounts.unassigned, () => {
      view.agentIds = flip(view.agentIds, UNASSIGNED_AGENT_ID);
    }),
    ...agents.map((w) =>
      option(`filter-agent:${w.workerId}`, view.agentIds.includes(w.workerId), w.title, agentCounts.byWorkerId[w.workerId] ?? 0, () => {
        view.agentIds = flip(view.agentIds, w.workerId);
      })
    ),
    select(
      v, 'order', `${view.sortField}:${view.sortDirection}`,
      ORDERS.map(([field, direction]) => ({
        value: `${field}:${direction}`,
        label: `${t(field === 'createdAt' ? 'tasks.order.created' : 'tasks.order.updated')} · ${t(direction === 'desc' ? 'tasks.order.newest' : 'tasks.order.oldest')}`,
      })),
      (value) => {
        const order = ORDERS.find((o) => o.join(':') === value);
        if (order) [view.sortField, view.sortDirection] = order;
      },
      t('tasks.filter.ordering')
    ),
    clear,
  ]);
}

/** Every worker a project had can be picked, so the floating list starts short. */
const AGENTS_STEP = 10;

/** The filter of the desktop app floats, and has pages, as `.ws-filter-popover` does. */
function filterMenu(v: View, scope: Scope, clear: Node | false): Node[] {
  const { sb } = v;
  const { tasks: view, t } = sb;
  const { counts, agentCounts, agents } = filterChoices(v, scope);
  const words = view.filterQuery.text.trim().toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(words);
  const turn = (page: typeof view.filterPage) => () => {
    view.filterPage = page;
    view.filterQuery.set('');
    sb.rowsShown.delete('filter-agents');
  };
  const divider = () => row(v, [hairline(v)], { paddingY: py(4) });
  const total = (count: number) => caption(v, String(count), { tabular: true });
  const option = (key: string, on: boolean, label: string, count: number, act: () => void, mark?: Node) =>
    menuItem(v, key, label, act, { lead: row(v, [check(v, on, true), mark], { flexShrink: 0, columnGap: SPACE.gap }), trail: [total(count)] });
  const agentOptions = (found: WorkerRunMeta[]) => capped(v, 'filter-agents', found, (w) => [
    option(`filter-agent:${w.workerId}`, view.agentIds.includes(w.workerId), w.title, agentCounts.byWorkerId[w.workerId] ?? 0, () => {
      view.agentIds = flip(view.agentIds, w.workerId);
    }, v.el.Svg({ source: brandSvg(w.provider, undefined, 13), alt: w.provider })),
  ], AGENTS_STEP);
  const back = (label: string) => menuItem(v, 'filter-back', label, turn('root'), { lead: icon(v, ICONS.left, '') });
  const fields = { updatedAt: t('tasks.order.updated'), createdAt: t('tasks.order.created') };
  const shown = (nodes: Array<Node | null | false | undefined | ''>) => nodes.filter((n): n is Node => Boolean(n));

  if (view.filterPage === 'agent') {
    const unassigned = t('tasks.filter.unassigned');
    return shown([
      back(t('tasks.filterSection.agent')),
      search(v, 'filter-agents-search', view.filterQuery, t('tasks.filterAgentsPlaceholder')),
      matches(unassigned) && option('filter-agent:none', view.agentIds.includes(UNASSIGNED_AGENT_ID), unassigned, agentCounts.unassigned, () => {
        view.agentIds = flip(view.agentIds, UNASSIGNED_AGENT_ID);
      }),
      ...agentOptions(agents.filter((w) => matches(w.title))),
    ]);
  }
  if (view.filterPage === 'order') {
    const choice = (key: string, label: string, on: boolean, act: () => void) =>
      menuItem(v, `order:${key}`, label, act, { on, trail: [on && icon(v, ICONS.tick, '')] });
    return shown([
      back(t('tasks.filter.ordering')),
      ...(['createdAt', 'updatedAt'] as const).map((field) => choice(field, fields[field], view.sortField === field, () => {
        view.sortField = field;
      })),
      divider(),
      ...(['desc', 'asc'] as const).map((direction) =>
        choice(direction, t(direction === 'desc' ? 'tasks.order.newest' : 'tasks.order.oldest'), view.sortDirection === direction, () => {
          view.sortDirection = direction;
        })),
    ]);
  }
  const columns = scope.columns.filter((col) => matches(col.label));
  const found = words ? agents.filter((w) => matches(w.title)) : [];
  return shown([
    search(v, 'filter-search', view.filterQuery, t('tasks.filterByPlaceholder')),
    columns.length > 0 && menuLabel(v, t('tasks.filterSection.status')),
    ...columns.map((col) =>
      option(`filter-status:${col.key}`, view.statuses.includes(col.key), col.label, counts[col.key] ?? 0, () => {
        view.statuses = flip(view.statuses, col.key);
      }, statusGlyph(v, col.key))
    ),
    found.length > 0 && menuLabel(v, t('tasks.filterSection.agent')),
    ...agentOptions(found),
    ...(words ? [] : [
      divider(),
      menuItem(v, 'filter-agents', t('tasks.filterSection.agent'), turn('agent'), {
        lead: icon(v, ICONS.agents, ''), trail: [view.agentIds.length > 0 && total(view.agentIds.length), chevron(v, true)],
      }),
      divider(),
      menuLabel(v, t('tasks.filterSection.show')),
      menuItem(v, 'filter-order', t('tasks.filter.ordering'), turn('order'), {
        trail: [fixed(v, `${fields[view.sortField]} ${view.sortDirection === 'desc' ? '↓' : '↑'}`), chevron(v, true)],
      }),
    ]),
    clear && divider(),
    clear && row(v, [clear], { paddingX: px(5), paddingBottom: py(3) }),
  ]);
}

const VIEWS = ['list', 'board'] as const;

export function drawTasks(v: View): Node {
  const { sb } = v;
  const { snapshot, tasks: view, t } = sb;
  const columns = labelledColumns(snapshot, t);
  // A status that left the board would keep filtering everything out with nothing to untick.
  view.statuses = view.statuses.filter((key) => columns.some((col) => col.key === key));
  const workersByTask = new Map<string, WorkerRunMeta[]>();
  for (const w of snapshot.workers) workersByTask.set(w.taskId, [...(workersByTask.get(w.taskId) ?? []), w]);
  const scope: Scope = { columns, waiting: new Set(snapshot.waitingTaskIds), workersByTask };
  const { statuses, agentIds, sortField, sortDirection } = view;
  const found = filterAndSortTasks(snapshot.tasks, workersByTask, { statuses, agentIds, sortField, sortDirection, query: view.query.text });
  const active = countActiveFilters({ statuses, agentIds });
  const clear = () => {
    view.statuses = [];
    view.agentIds = [];
  };

  const field = search(v, 'tasks-search', view.query, t('tasks.searchPlaceholder'));
  const flat = isDesktop(v);
  const clearButton = active > 0 && textButton(v, 'filter-clear', t('tasks.filter.clear'), clear, true);
  const setFilter = (open: boolean) => {
    view.filterOpen = open;
    view.filterPage = 'root';
    view.filterQuery.set('');
  };
  const filterButton = pillButton(v, 'filter', active === 0 ? t('tasks.filter') : `${t('tasks.filter')} ${flat ? active : `(${active})`}`,
    flat ? floatingToggle(v, view.filterOpen, () => setFilter(true)) : () => setFilter(!view.filterOpen),
    { on: view.filterOpen || active > 0, lead: icon(v, ICONS.filter, ''), tone: flat && active > 0 && 'suggestion' });
  const views = segmented(v, VIEWS.map((kind) => ({
    key: `view-${kind}`,
    label: t(`tasks.${kind}`),
    on: view.view === kind,
    act: () => {
      view.view = kind;
    },
  })));
  // As in `.ws-toolbar`, all on one line.
  const head = flat ? [toolbar(v, [
    v.el.Box({ flexShrink: 0, children: [hung(v, filterButton, view.filterOpen && filterMenu(v, scope, clearButton), { width: 248 })] }),
    shrinking(v, field), views,
  ])] : [
    field,
    row(v, [filterButton, clearButton, spacer(v), views]),
  ];
  return page(v, [
    ...head,
    view.filterOpen && !flat && filters(v, scope, false),
    ...(view.view === 'board' ? [board(v, scope, found)]
      : snapshot.tasks.length === 0 ? [empty(v, t('tasks.empty'))]
      : found.length === 0 ? [empty(v, t('tasks.emptyFiltered')), flat && !view.filterOpen && clearButton && row(v, [clearButton], { justifyContent: 'center' })]
      : list(v, scope, found)),
  ]);
}
