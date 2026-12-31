import { hasWorkerResult, unexpectedInterruption } from '../../../core/server/types';
import type { WorkerRunMeta } from '../../../ui/types';
import {
  TIME_WINDOW_LABEL_KEYS,
  TIME_WINDOW_OPTIONS,
  agentGroupingContext,
  computeAgentGroups,
  type TimeWindow,
} from '../../../ui/utils/agent-groups';
import { extractPrNumber, relativeTime } from '../../../ui/utils/format';
import { stripDuplicatedRolePrefix, workerRoleLabelKey } from '../../../ui/utils/worker-roles';
import {
  FILL, SIZE, SPACE, button, caption, capped, column, dim, empty, fixed, flatButton, flexible, floatingToggle, hung, icon, iconButton, inset, isDesktop, isNarrow, listRow, menuItem, page, px, py,
  roleBadge, row, search, sectionHead, select, shrinking, soft, text, toggle, toolbar, workerIcon, type Node, type View,
} from './kit';
import { ICONS } from './icons';

const EMPTY_KEYS = { idle: 'agents.empty.idle', archived: 'agents.empty.archived' } as const;

/** What can be done with a worker: rows that float on the desktop app, and buttons elsewhere. */
function actions(v: View, worker: WorkerRunMeta, archived: boolean): Node[] {
  const { sb } = v;
  const { t } = sb;
  const { workerId, status } = worker;
  const done = hasWorkerResult(worker);
  const action = (name: string, label: string, act: () => void, primary = false) => isDesktop(v)
    ? menuItem(v, `agent-${name}:${workerId}`, label, () => {
      sb.closeFloating();
      act();
    })
    : button(v, `agent-${name}:${workerId}`, label, act, primary ? { variant: 'primary' } : {});
  return [
    action('open', t('agents.menu.openSession'), () => sb.openSession(worker)),
    status === 'running' && action('stop', t('agents.menu.stop'), () => sb.run(sb.interrupt(workerId))),
    done && !worker.orchestratorNotified && !sb.reporting.has(workerId) &&
      action('report', t('agents.menu.report'), () => sb.run(sb.report(worker)), true),
    worker.failureReason === 'cli_not_found' && action('settings', t('agents.menu.openSettings'), () => sb.open('settings')),
    action('archive', t(archived ? 'agents.menu.unarchive' : 'agents.menu.archive'), () => sb.run(sb.archive(workerId, !archived))),
  ].filter((node): node is Node => Boolean(node));
}

export function drawAgents(v: View): Node {
  const { sb } = v;
  const { snapshot, agents: view, t } = sb;
  const { taskStatusMap, waitingTaskSet } = agentGroupingContext(snapshot);
  const prs = new Map(
    snapshot.tasks.map((task) => [task.id, task.links.flatMap((l) => ('pr_url' in l ? [extractPrNumber(l.pr_url)] : []))])
  );
  const q = view.query.text.trim().toLowerCase();
  const workers = snapshot.workers.filter((w) =>
    [w.title, sb.taskLabel(w.taskId), w.provider, w.model].some((value) => value.toLowerCase().includes(q))
  );
  const { groups } = computeAgentGroups(workers, taskStatusMap, waitingTaskSet, view.idleWindow, view.archivedWindow, t);
  const windows = TIME_WINDOW_OPTIONS.map((value) => ({ value, label: t(TIME_WINDOW_LABEL_KEYS[value]) }));

  const windowPicker = (key: 'idle' | 'archived') =>
    select(v, `window-${key}`, key === 'idle' ? view.idleWindow : view.archivedWindow, windows, (value) => {
      if (key === 'idle') view.idleWindow = value as TimeWindow;
      else view.archivedWindow = value as TimeWindow;
      view.collapsed.delete(key);
    }, undefined, {
      right: true,
      trigger: (label, toggle) => flatButton(v, `window-${key}`, label, toggle, [
        icon(v, ICONS.clock, ''),
        flexible(v, label, { size: 'caption', weight: 'medium', color: '#8b8f9a', hover: { color: 'subtle' } }),
        icon(v, ICONS.smallDown, ''),
      ], { ...soft(FILL.none, px(4), SIZE.inner), key: `time-${key}`, columnGap: px(3) }),
    });

  const flat = isDesktop(v);
  const narrow = isNarrow(v);
  const note = flat ? fixed : dim;
  const quiet = flat ? caption : dim;

  const agentRow = (worker: WorkerRunMeta, group: (typeof groups)[number]) => {
    const { workerId } = worker;
    const title = stripDuplicatedRolePrefix(worker.title);
    const missing = worker.failureReason === 'cli_not_found';
    const cli = snapshot.detectedClis.find((c) => c.provider === worker.provider)?.label || worker.provider;
    const [pr, ...more] = prs.get(worker.taskId) ?? [];
    const open = view.menu === workerId;
    const menuButton = iconButton(v, `agent-menu:${workerId}`, ICONS.more, title, flat
      ? floatingToggle(v, open, () => { view.menu = workerId; })
      : () => { view.menu = open ? null : workerId; }, open);
    return [
      row(v, [
        column(v, [
            listRow(v, `agent:${workerId}`, title, {
              lead: [workerIcon(v, worker, group.key === 'waiting'), roleBadge(v, t(workerRoleLabelKey(worker.role)), worker.role)],
              on: open,
              title: flexible(v, title, flat ? { size: 'footnote', weight: 'medium' } : {}),
              trail: [
                pr && !narrow && icon(v, ICONS.prMerged, ''),
                pr && !narrow && note(v, `${pr}${more.length > 0 ? ` +${more.length}` : ''}`),
                !flat && dim(v, worker.provider),
                note(v, relativeTime(worker.updatedAt || worker.createdAt), { tabular: true }),
              ],
              under: missing ? text(v, t('agents.cliMissing', { cli }), { color: 'warning', size: flat ? 'caption' : 'footnote' })
                : unexpectedInterruption(worker) ? quiet(v, t('session.status.unexpected'))
                : group.tone === 'active' && worker.latestActivity
                  ? quiet(v, worker.latestActivity, { wrap: 'truncate-end' }) : null,
              act: () => sb.openSession(worker),
            }),
        ], { flexGrow: 1, flexShrink: 1, minWidth: 0 }),
        // Beside the first line, however many the row has.
        flat ? column(v, [hung(v, menuButton, open && actions(v, worker, group.key === 'archived'), { width: 168, right: true })],
          { flexShrink: 0, paddingTop: py(4) }) : menuButton,
      ], flat ? { columnGap: SPACE.rows, alignItems: 'flex-start' } : {}),
      !flat && open && row(v, actions(v, worker, group.key === 'archived'), { flexWrap: 'wrap', paddingLeft: 2, paddingBottom: 'xs' }),
    ];
  };

  const field = search(v, 'agents-search', view.query, t('agents.searchPlaceholder'));
  return page(v, [
    flat ? toolbar(v, [shrinking(v, field)]) : field,
    ...(groups.length === 0 ? [empty(v, t('agents.empty'))] : groups.map((group) => {
      const closed = view.collapsed.has(group.key);
      const filterable = group.key === 'idle' || group.key === 'archived' ? group.key : null;
      return column(v, [
        row(v, [
          column(v, [
            sectionHead(v, `agents:${group.key}`, group.label, group.items.length, closed, () => toggle(view.collapsed, group.key)),
          ], { flexGrow: 1, flexShrink: 1, minWidth: 0 }),
          filterable && windowPicker(filterable),
        ], { justifyContent: 'space-between' }),
        ...(closed ? []
          : group.items.length === 0 && filterable ? [inset(v, quiet(v, t(EMPTY_KEYS[filterable])))]
          : capped(v, `agents:${group.key}`, group.items, (worker) => agentRow(worker, group))),
      ], flat ? { rowGap: SPACE.rows } : {});
    })),
  ]);
}
