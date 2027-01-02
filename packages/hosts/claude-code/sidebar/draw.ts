import { countActiveAgents, getWaveState, waveLabel, workerStatusLabelKey } from '../../../ui/utils/agent-groups';
import type { BuiltinTabKey } from '../../../ui/types';
import { drawAgents } from './agents';
import { drawFile, drawFiles } from './files';
import { drawInbox, queueOf } from './inbox';
import {
  FILL, LIFT, LINE, RAISED, SIZE, SPACE, TINT, backdrop, badge, button, callout, caption, card, chevron, clip, column, dim, dot, empty, fixed, flatButton, flexible, floatingToggle, floated, hairline, hung, icon,
  iconButton, isDesktop, listRow, nativeButton, page, ph, picture, pillButton, press, px, py, row, soft, spacer, text, wordWidth, workerIcon, type Node, type View,
} from './kit';
import { ICONS, brandSvg } from './icons';
import { drawPrs } from './prs';
import { composerHeight, dockComposer, drawComposer, drawSession } from './session';
import { drawSettings, knownProjects } from './settings';
import type { Session, Sidebar, Tab } from './sidebar';
import { drawTasks } from './tasks';
import { currentWorkstream, workstreamCreateForm, workstreamList } from './workstreams';

const VIEWS: BuiltinTabKey[] = ['tasks', 'agents', 'prs', 'files', 'inbox', 'settings'];
const MAX_TAB_LABEL = 16;
/** With more tabs than this, only the open one keeps its name, so that it stays in sight. */
const MAX_NAMED_TABS = 4;

function tabIcon(v: View, tab: Tab): Node | null {
  if (tab.kind === 'builtin') return icon(v, ICONS[tab.id], '');
  if (tab.kind === 'file') return icon(v, ICONS.files, '');
  const worker = v.sb.snapshot.workers.find((w) => w.workerId === tab.workerId) ?? v.sb.sessions.get(tab.workerId)?.worker;
  return worker ? picture(v, brandSvg(worker.provider, undefined, 16, worker.status === 'running'), '', null) : null;
}

/** What waits for the person, and otherwise what runs. */
function tabCounts({ sb }: View) {
  const { runningCount, waitingCount } = countActiveAgents(sb.snapshot);
  return { waitingCount, inbox: queueOf(sb).length, agents: waitingCount || runningCount };
}

const shorten = (title: string) => (title.length > MAX_TAB_LABEL ? `${title.slice(0, MAX_TAB_LABEL - 1)}…` : title);

/** Pixels that a tab takes with its name. */
const tabWidth = (title: string, tally: number, closable: boolean) =>
  38 + wordWidth(shorten(title)) + (tally > 0 ? 24 : 0) + (closable ? 20 : 0);

/** The tabs of the desktop app, as in `.ws-topbar`. The open one keeps its name, and the others do while all fit. */
function flatTabs(v: View, tabs: Array<{ tab: Tab; title: string; tally: number; alert: boolean }>): Node {
  const { sb } = v;
  const wide = tabs.reduce((sum, { tab, title, tally }) => sum + tabWidth(title, tally, !sb.isPinned(tab.id)), 0);
  const active = tabs.findIndex(({ tab }) => tab.id === sb.activeTab.id);
  const available = (v.columns ?? 36) * 8.4 - 36;
  const roomy = v.columns === undefined ? tabs.length <= MAX_NAMED_TABS : wide <= available;
  // Leave space for an icon, a short title and the close button before scrolling the other tabs.
  const compact = tabs.reduce((sum, { tab, tally }, i) =>
    sum + (i === active ? 80 : 34 + (tally ? 17 + wordWidth(String(tally)) : 0) + (sb.isPinned(tab.id) ? 0 : 24)), 0);
  const crowded = !roomy && compact > available;
  const strip = tabs.map(({ tab, title, tally, alert }, index) => {
    const on = index === active;
    const mark = tabIcon(v, tab);
    const label = tally > 0 ? `${title} ${tally}` : title;
    const closable = !sb.isPinned(tab.id);
    const inside = [
        mark,
        (on || !mark || roomy) && flexible(v, shorten(title), { size: 'caption', weight: 'medium', dimColor: !on }),
        tally > 0 && row(v, [fixed(v, String(tally), { weight: 'semibold', tabular: true, ...(alert && { color: 'warning', dimColor: false }) })], {
          ...soft(alert ? TINT.warning : FILL.rest, px(5), ph(16), 'round'), flexShrink: 0,
        }),
    ];
    const look = { ...soft(FILL.none, px(7), SIZE.control), columnGap: SPACE.tight };
    return row(v, [
      // The open one has nothing to press, and so no highlight under the pointer.
      on ? row(v, inside, { ...look, flexShrink: 1, minWidth: 0 }) : flatButton(v, `tab:${tab.id}`, label, () => sb.select(tab.id), inside, look),
      closable && iconButton(v, `close:${tab.id}`, ICONS.close, sb.t('tabbar.closeTab'), () => sb.close(tab.id), false, 'small'),
    ], {
      ...soft(on ? FILL.rest : FILL.none, 0, SIZE.control), columnGap: 0, ...(closable && { paddingRight: px(4) }),
      ...(on && crowded ? { width: px(Math.max(80, Math.min(156, available / 2, tabWidth(title, tally, closable)))), flexShrink: 0 }
        : on ? { flexShrink: 1, minWidth: px(closable ? 76 : 56) } : { flexShrink: 0 }),
    });
  });
  // A horizontal scroller forces max-content on unsized descendants. Keep the active title outside it.
  const track = { flexGrow: 1, flexShrink: 1, minWidth: 0, columnGap: px(2) };
  const visible = crowded
    ? [row(v, strip.filter((_, i) => i !== active), { ...track, overflowX: 'scroll' }), strip[active]]
    : strip;
  return column(v, [
    row(v, [
      row(v, visible, track),
      v.el.Box({ flexShrink: 0, children: [hung(v, iconButton(v, 'tab-menu', ICONS.plus, sb.t('tabbar.openView'), floatingToggle(v, sb.menuOpen, () => {
        sb.menuOpen = true;
      }), sb.menuOpen), sb.menuOpen && viewRows(v), { width: 280, right: true })] }),
    ], { columnGap: px(4) }),
    hairline(v),
  ], { rowGap: SPACE.blocks });
}

function workstreamBar(v: View): Node | null {
  const { sb } = v;
  const { t } = sb;
  if (!sb.hydrated || sb.activeTab.kind === 'session' || sb.activeTab.id === 'settings' || !sb.editable) return null;
  const current = currentWorkstream(sb);
  if (!current) return null;
  const flat = isDesktop(v);
  const title = current.name;
  const openList = () => {
    sb.workstreamOpen = true;
    sb.settings.creatingWorkstream = false;
    sb.settings.workstreamError = null;
    sb.settings.newWorkstreamName.set('');
    sb.settings.newWorkstreamDescription.set('');
  };
  const toggle = floatingToggle(v, sb.workstreamOpen, openList);
  const startCreate = () => {
    sb.closeFloating(v.surface);
    sb.workstreamOpen = true;
    sb.startWorkstreamCreate(true);
  };
  const panel = sb.workstreamOpen
    ? (sb.settings.creatingWorkstream ? [workstreamCreateForm(v, 'wsbar')] : workstreamList(v, 'wsbar', true))
    : null;
  if (!flat) {
    return column(v, [
      row(v, [
        pillButton(v, 'wsbar:trigger', title, () => {
          if (sb.workstreamOpen) sb.closeFloating(v.surface);
          else openList();
        }, { on: sb.workstreamOpen }),
        spacer(v),
        button(v, 'wsbar:new', t('workstream.new'), startCreate, { plain: true, dimColor: true }),
      ], { columnGap: 2 }),
      panel && card(v, panel),
    ], { rowGap: 'xs' });
  }
  const trigger = flatButton(v, 'wsbar:trigger', title, toggle, [
    icon(v, ICONS.logo, ''),
    flexible(v, title, { size: 'caption', weight: 'medium' }),
    chevron(v, !sb.workstreamOpen),
  ], {
    ...soft(sb.workstreamOpen ? FILL.group : FILL.none, SPACE.inset, SIZE.control),
    columnGap: SPACE.tight, flexShrink: 1, minWidth: 0,
  });
  const create = flatButton(v, 'wsbar:new', t('workstream.new'), startCreate, [
    fixed(v, t('workstream.new'), { weight: 'medium', dimColor: false }),
  ], { ...soft(FILL.none, SPACE.inset, SIZE.control), flexShrink: 0 });
  return row(v, [
    hung(v, v.el.Box({ flexShrink: 1, minWidth: 0, children: [trigger] }), panel, { width: 280 }),
    spacer(v),
    create,
  ], { columnGap: SPACE.tight, paddingX: SPACE.inset, flexShrink: 0 });
}

function tabBar(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const { waitingCount, inbox, agents } = tabCounts(v);
  const tabs = sb.tabs.map((tab) => ({
    tab,
    title: tab.kind === 'builtin' ? t(`tab.${tab.id}`) : tab.title,
    tally: tab.id === 'agents' ? agents : tab.id === 'inbox' ? inbox : 0,
    alert: tab.id === 'inbox' || waitingCount > 0,
  }));
  if (isDesktop(v)) return flatTabs(v, tabs);
  const strip = tabs.map(({ tab, title, tally, alert }) => {
    const on = tab.id === sb.activeTab.id;
    const label = tally > 0 ? `${title} ${tally}` : title;
    return row(v, [
      v.el.Button({
        key: `tab:${tab.id}`, label, plain: true, onPress: press(v, () => sb.select(tab.id)),
        children: [text(v, shorten(label), {
          wrap: 'truncate-end',
          ...(on ? { weight: 'semibold', underline: true } : { dimColor: true }),
          ...(tally > 0 && alert && { color: 'warning' }),
        })],
      }),
      !sb.isPinned(tab.id) && iconButton(v, `close:${tab.id}`, ICONS.close, t('tabbar.closeTab'), () => sb.close(tab.id)),
    ], { columnGap: 0, flexShrink: 0 });
  });
  return row(v, [
    row(v, strip, { flexGrow: 1, flexShrink: 1, minWidth: 0, flexWrap: 'wrap', columnGap: 2 }),
    iconButton(v, 'tab-menu', ICONS.plus, t('tabbar.openView'), () => {
      sb.menuOpen = !sb.menuOpen;
    }, sb.menuOpen),
  ]);
}

/** What the plus button lists. */
const viewRows = (v: View): Node[] => VIEWS.map((id) => {
  const { sb } = v;
  const { t } = sb;
  const flat = isDesktop(v);
  return listRow(v, `open:${id}`, t(`tab.${id}`), {
    lead: [icon(v, ICONS[id], '')],
    title: flat ? flexible(v, t(`tab.${id}`), { size: 'caption', weight: 'medium' }) : column(v, [
      text(v, t(`tab.${id}`), { weight: 'medium' }), dim(v, t(`tabbar.${id}Desc`), { wrap: 'truncate-end' }),
    ], { flexGrow: 1, flexShrink: 1, minWidth: 0 }),
    under: flat && caption(v, t(`tabbar.${id}Desc`), { wrap: 'truncate-end' }),
    trail: [sb.tabs.some((tab) => tab.id === id) && (flat ? icon(v, ICONS.tick, t('tabbar.open')) : dim(v, t('tabbar.open')))],
    act: () => sb.open(id),
  });
});

/** The desktop app floats the same rows under the button. */
const viewMenu = (v: View): Node | null => (v.sb.menuOpen && !isDesktop(v) ? card(v, viewRows(v)) : null);

/** The tone of a worker's status pill in the wave popover, as `.ws-wave-popover-pill`. */
const WAVE_TONES = { running: 'success', completed: 'success', failed: 'error', waiting: 'inactive', pending: 'inactive', interrupted: 'inactive' } as const;

/** Tasks under way right now, one press from their sessions. */
function wave(v: View): Node | null {
  const { sb } = v;
  const { t } = sb;
  if (sb.activeTab.kind === 'session' || (isDesktop(v) && sb.menuOpenForPage)) return null;
  const state = getWaveState(sb.snapshot);
  const { activeWorkers, hasFailed, visible, done } = state;
  if (!visible) return null;
  const label = waveLabel(state, t, id => sb.taskLabel(id));

  if (!isDesktop(v)) {
    return column(v, [
      listRow(v, 'wave', label, {
        height: SIZE.control,
        lead: [dot(v, hasFailed ? 'failed' : 'running', hasFailed ? 'error' : 'suggestion')],
        title: flexible(v, label, { size: 'footnote' }),
        trail: [chevron(v, !sb.waveOpen)],
        act: () => {
          sb.waveOpen = !sb.waveOpen;
        },
      }),
      ...(sb.waveOpen ? activeWorkers.map((w) => listRow(v, `wave:${w.workerId}`, w.title, {
        height: SIZE.control,
        lead: [workerIcon(v, w), dim(v, sb.taskLabel(w.taskId), { mono: true })],
        title: flexible(v, w.title),
        trail: [dim(v, t(workerStatusLabelKey(w.status)))],
        act: () => sb.openSession(w),
      })) : []),
    ]);
  }

  const toggle = floatingToggle(v, sb.waveOpen, () => {
    sb.waveOpen = true;
  });
  const progress = done / activeWorkers.length;
  const capsule = flatButton(v, 'wave', label, toggle, [
    text(v, '●', { color: hasFailed ? 'error' : 'success', size: 'caption' }),
    flexible(v, label, { size: 'caption', weight: 'medium', dimColor: true }),
    v.el.Box({
      width: px(44), minHeight: ph(3), flexShrink: 0, flexDirection: 'row', overflow: 'hidden', borderStyle: 'round', borderColor: FILL.none,
      backgroundColor: FILL.rest, padding: 0,
      children: [v.el.Box({ width: px(44 * progress), minHeight: ph(3), backgroundColor: 'subtle', children: [] })],
    }),
    icon(v, sb.waveOpen ? ICONS.down : ICONS.up, ''),
  ], {
    ...soft(RAISED, px(11), DOCK_HEIGHT, 'round'), borderColor: LINE, columnGap: SPACE.gap,
  });
  const popover = sb.waveOpen ? column(v, activeWorkers.map((w) => flatButton(v, `wave:${w.workerId}`, w.title, () => sb.openSession(w), [
    workerIcon(v, w, false, 13, true),
    fixed(v, sb.taskLabel(w.taskId), { tabular: true, weight: 'medium' }),
    flexible(v, w.title, { size: 'caption', dimColor: true }),
    badge(v, t(workerStatusLabelKey(w.status)), WAVE_TONES[w.status] ?? 'inactive'),
  ], { ...soft(FILL.none, px(8), SIZE.control), width: '100%', columnGap: SPACE.gap })), {
    borderStyle: 'round', borderColor: LINE, backgroundColor: RAISED, paddingX: px(4), paddingY: py(2),
  }) : null;
  return waveDock(v, capsule, popover);
}

const DOCK_HEIGHT = ph(34);
const DOCK_OFFSET = ph(10);

/** The app scrolls the whole tree. Anchor to the visible bottom when the host reports it. */
function waveDock(v: View, capsule: Node, popover: Node | null): Node {
  // A zero-height anchor leaves the space beside the capsule clickable through to the backdrop.
  const anchor = v.rows === undefined ? { bottom: DOCK_OFFSET + DOCK_HEIGHT }
    : { top: (v.scrollOffset ?? 0) + v.rows - DOCK_OFFSET - DOCK_HEIGHT };
  return column(v, [
    popover && column(v, floated(v, [popover]), {
      position: 'absolute', bottom: ph(6), left: px(10), right: px(10),
    }),
    column(v, floated(v, [capsule]), { flexShrink: 0, minWidth: 0 }),
  ], { position: 'absolute', ...anchor, height: 0, left: 0, right: 0, alignItems: 'center', paddingX: px(10) });
}

/** Both hosts show the project, but one plans in it. */
function elsewhere(v: View): Node | null {
  const { sb } = v;
  const host = sb.otherOrchestrator;
  if (!host || sb.activeTab.kind === 'session') return null;
  const by = sb.t('takeOver.by', { host: host.displayName });
  const action = sb.t('takeOver.action');
  if (!isDesktop(v)) return callout(v, by, 'suggestion', [button(v, 'take-over', action, () => sb.run(sb.takeOver()))]);
  return row(v, [
    picture(v, brandSvg(host.brand), '', null),
    flexible(v, by, { size: 'caption', dimColor: true }),
    row(v, [flatButton(v, 'take-over', action, () => sb.run(sb.takeOver()), [fixed(v, action, { weight: 'medium', dimColor: false })], {
      ...soft(LIFT, px(8), SIZE.inner, 'tiny'), flexShrink: 0,
    })], { ...soft(RAISED, 0, SIZE.inner, 'tiny'), flexShrink: 0 }),
  ], { ...soft(FILL.group, px(9), SIZE.control), columnGap: SPACE.gap });
}

function gate(v: View): Node | null {
  const { sb } = v;
  const { snapshot, t } = sb;
  const { workspaceRoot, initialized, title } = snapshot.state;
  if (snapshot.workspaceBlockedReason) {
    return column(v, [
      card(v, [
        text(v, t('app.nonProjectTitle'), { weight: 'semibold' }),
        dim(v, t('app.nonProjectDesc')),
        row(v, [button(v, 'gate-settings', t('session.openSettings'), () => sb.open('settings'))]),
      ]),
      knownProjects(v),
    ], { rowGap: 1 });
  }
  if (!workspaceRoot) {
    return column(v, [
      card(v, [
        text(v, t('app.connectTitle'), { weight: 'semibold' }),
        row(v, [button(v, 'gate-connect', t('app.connect'), () => sb.run(sb.connect()), { variant: 'primary' })]),
      ]),
      knownProjects(v),
    ], { rowGap: 1 });
  }
  if (initialized !== false) return null;
  return card(v, [
    text(v, t('app.initTitle'), { weight: 'semibold' }),
    dim(v, title),
    dim(v, workspaceRoot, { mono: true }),
    row(v, [button(v, 'gate-init', t('app.init'), () => sb.run(sb.init(workspaceRoot)), { variant: 'primary' })]),
  ]);
}

function content(v: View, tab: Tab): Node {
  const { sb } = v;
  if (tab.kind === 'session') return drawSession(v, tab.workerId);
  if (tab.kind === 'file') return drawFile(v, tab.path);
  if (!sb.hydrated) return empty(v, sb.error ?? sb.t('app.loading'));
  if (tab.id === 'settings') return drawSettings(v);
  const closed = gate(v);
  if (closed) return closed;
  switch (tab.id) {
    case 'agents':
      return drawAgents(v);
    case 'inbox':
      return drawInbox(v);
    case 'prs':
      return drawPrs(v);
    case 'files':
      return drawFiles(v);
    default:
      return drawTasks(v);
  }
}

/**
 * One row above the prompt that opens the sidebar. Claude Code gives a mod no place in its menus,
 * and a pane that opens by itself waits, unseen, while the window is narrow. A press always shows it.
 */
export function drawLauncher(v: View, open: () => void, below?: Node | null): Node {
  const { sb } = v;
  const { t } = sb;
  const { waitingCount, inbox, agents } = tabCounts(v);
  const counts = [
    agents > 0 && text(v, `${t('tab.agents')} ${agents}`, { size: 'footnote', ...(waitingCount > 0 ? { color: 'warning' } : { dimColor: true }) }),
    inbox > 0 && text(v, `${t('tab.inbox')} ${inbox}`, { size: 'footnote', color: 'warning' }),
  ];
  const bar = row(v, [
    icon(v, ICONS.logo, ''),
    text(v, 'Workstream', { weight: 'semibold' }),
    ...counts,
    spacer(v),
    nativeButton(v, 'launcher-open', t('app.openSidebar'), open),
    nativeButton(v, 'launcher-dismiss', '×', () => {
      sb.launcherDismissed = true;
    }, { plain: true, dimColor: true }),
  ]);
  return below ? column(v, [below, bar]) : bar;
}

/** Stands in when Claude Code refuses a view, so that the other tabs stay in reach. */
export function drawBroken(v: View, reason: string): Node {
  return page(v, [backdrop(v), tabBar(v), viewMenu(v), callout(v, clip(reason, 1_000), 'error')], v.sb.floating);
}

/** Keeps the composer at the foot of the pane, and room over it for its lists, which open upwards. */
function sessionHeight(v: View, workerId: string): number {
  const least = v.sb.popup ? ph(360) : 0;
  return Math.max(least, (v.rows ?? 0) - TABS_HEIGHT - composerHeight(v, workerId));
}
/** The tabs, the line under them, and the space on both sides of the session. */
const TABS_HEIGHT = ph(56);

/** The rows of `.ws-shell[data-wave]` clearance: the dock, its offset and the gap above it. */
const DOCK_CLEAR = py(56);

type After = (ms: number, callback: () => void) => { cancel(): void };
interface Scroll {
  offset: number;
  bodyRows: number;
  contentRows: number;
  by: number;
  origin: { kind: 'person' | 'plugin' };
}

// Following new output changes the render offset without a scroll event. Only a person's gesture folds the controls.
export function paneRenderer() {
  let id: string | undefined;
  let page: Session['page'] | undefined;
  let atEnd = false;
  let timer: ReturnType<After> | undefined;
  let body: Node | undefined;
  let folded: Node | undefined;
  let viewport: { rows: number; columns?: number; offset: number } | undefined;

  function cancel() {
    timer?.cancel();
    timer = undefined;
    folded = undefined;
    body = undefined;
  }

  function session(sb: Sidebar) {
    const tab = sb.activeTab;
    const current = tab.kind === 'session' ? sb.sessions.get(tab.workerId) : undefined;
    if (id !== tab.id || page !== current?.page) {
      cancel();
      id = tab.id;
      page = current?.page;
      viewport = undefined;
      if (!current) atEnd = false;
    }
    return current;
  }

  return {
    invalidate() {
      if (!timer) body = undefined;
    },
    toEnd(sb: Sidebar) {
      if (!session(sb)) return;
      cancel();
      atEnd = true;
    },
    scroll(sb: Sidebar, e: Scroll, after: After) {
      const current = session(sb);
      if (!viewport) return;
      const person = e.origin.kind === 'person';
      const left = e.contentRows - e.offset - e.bodyRows;
      // A shorter page can clamp the old offset from beyond its new end before ResizeObserver runs.
      if (person && e.by < 0 && left <= 1 && -e.by > left) {
        const tab = sb.activeId;
        if (atEnd) return () => {
          if (atEnd && tab === sb.activeId) sb.host.scrollToEnd();
        };
        return;
      }
      // The app rounds the offset but rounds content rows up. An upward step leaves the end.
      const wasPinned = atEnd;
      atEnd = !!current && (left <= 0 || (left === 1 && (!person || e.by >= 0)));
      if (!person) {
        const redraw = timer || wasPinned !== atEnd;
        cancel();
        if (redraw && viewport.offset === e.offset) sb.host.redraw();
        return;
      }
      if (!e.by) return;
      const first = !timer;
      timer?.cancel();
      timer = after(120, () => {
        timer = undefined;
        folded = undefined;
        body = undefined;
        sb.host.redraw();
      });
      // Only dismiss menus attached to floating controls. A row menu can extend below
      // the page, so the person must be able to scroll down to its last choice.
      if (sb.menuOpen || sb.waveOpen || (current && sb.popup)) sb.closeFloating();
      // The render carrying this offset may already have finished.
      if (first && viewport.offset === e.offset) sb.host.redraw();
    },
    render(v: View) {
      const current = session(v.sb);
      const { rows, columns, scrollOffset: offset } = v;
      if (!isDesktop(v) || !rows || offset === undefined) {
        cancel();
        viewport = undefined;
        return drawSidebar(v);
      }
      if (viewport && (viewport.rows !== rows || viewport.columns !== columns)) cancel();
      const moved = viewport && viewport.offset !== offset;
      viewport = { rows, columns, offset };
      if (timer && current) {
        folded ??= drawSidebar(v, true, body);
        return folded;
      }
      // Offset-only renders can beat ui.scroll. Keep the page while the wave moves independently.
      if (!body || (!timer && !moved)) body = content(v, v.sb.activeTab);
      return drawSidebar({ ...v, atEnd }, !!timer, body);
    },
  };
}

// Keep the original row in flow during a gesture, so it scrolls back into place at zero.
// At rest replace it with an equal spacer. The host rounds scrollTop to the nearest row.
function pinnedTabs(v: View, offset: number, rows: number): Node {
  return column(v, [
    // As at the top, blank space dismisses the menu and its positioned choices sit above the backdrop.
    v.sb.menuOpen && backdrop(v, 0, -rows),
    tabBar(v),
  ], {
    // Extend the fill a row up for rounding and the pane inset. Leave half a row above the buttons.
    position: 'absolute', left: 0, right: 0, top: offset - 1,
    backgroundColor: 'userMessageBackground', paddingTop: py(30),
  });
}

export function drawSidebar(v: View, scrolling = false, body?: Node): Node {
  const { sb } = v;
  const tab = sb.activeTab;
  const progress = wave(v);
  const dock = isDesktop(v) && progress !== null;
  const composer = tab.kind === 'session' && drawComposer(v, tab.workerId);
  const floating = composer && isDesktop(v) && !!v.rows && v.scrollOffset !== undefined;
  const overlay = floating && dockComposer(v, composer, scrolling);
  const covered = sb.floating && !sb.popup;
  const pinned = isDesktop(v) && !scrolling && v.rows && v.scrollOffset ? pinnedTabs(v, v.scrollOffset, v.rows) : null;
  // Only the open tab menu needs a page-sized layer. Clip its backdrop at the
  // content edge without covering the list's buttons when the menu is closed.
  const tabMenu = pinned && sb.menuOpen;
  const children = [
    covered && overlay,
    tabMenu ? column(v, [pinned], { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, overflow: 'hidden' }) : pinned,
    !(floating && sb.popup) && !tabMenu && backdrop(v),
    // Heights use rows, spacing uses half rows. Reserve the controls, gap and hairline.
    pinned ? v.el.Box({ height: SIZE.control + SPACE.blocks / 2 + ph(1), flexShrink: 0, children: [] }) : tabBar(v),
    viewMenu(v),
    workstreamBar(v),
    elsewhere(v),
    progress,
    sb.hydrated && sb.error && text(v, sb.error, { color: 'error', size: 'footnote', maxLines: 2 }),
    // The terminal keeps what is above and below this box in place. The desktop app ignores
    // `overflowY` for now and scrolls the whole pane.
    column(v, [body ?? content(v, tab)], {
      overflowY: 'scroll',
      ...(isDesktop(v) && tab.kind === 'session' && (floating
        ? { paddingBottom: composerHeight(v, tab.workerId) * 2 }
        : { minHeight: sessionHeight(v, tab.workerId) })),
      // Room for the floating dock, so the last row can scroll clear of it.
      ...(dock && { paddingBottom: DOCK_CLEAR }),
    }),
    floating ? !covered && overlay : composer,
  ];
  // Sessions clip stale composer offsets. Lists let anchored menus extend the scroll range.
  return floating ? column(v, children, { rowGap: SPACE.blocks, minHeight: v.rows, overflow: 'hidden' })
    : page(v, children, !!pinned || dock || sb.floating);
}
