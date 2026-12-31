/** Drawing helpers. Elements are plain functions, so every view is a function from state to a tree. */
import type { StandardStatus } from '../../../core/server/task-status';
import type { TaskStatus, WorkerRole, WorkerRunMeta } from '../../../ui/types';
import { canonicalWorkerRole } from '../../../ui/utils/worker-roles';
import { CHECK_SVG, DOT_SVG, ICONS, brandSvg, statusSvg, type Dot, type Icon } from './icons';
import { Field, type Sidebar } from './sidebar';

/** An element built by the mods API, or text. */
export type Node = object | string;
type Children = ReadonlyArray<Node | null | false | undefined | ''>;
type Element = (props: Record<string, unknown>) => Node;

export interface Elements {
  Box: Element;
  Text: Element;
  Button: Element;
  Input: Element;
  Select: Element;
  Markdown: Element;
  Code: Element;
  Link: Element;
  /** Drawn by the desktop app only. */
  Svg: Element;
  Client: Element;
}

export interface View {
  sb: Sidebar;
  el: Elements;
  /** Which app draws: `terminal`, `desktop` or `vscode`. */
  surface: string;
  /** Cells across the pane, where the app tells. */
  columns?: number;
  /** Lines down the pane, where the app tells. */
  rows?: number;
  /** The first tree row the pane window shows, where the app tells. */
  scrollOffset?: number;
  /** Anchor the session composer to the bottom of the content. */
  atEnd?: boolean;
}

export type Tone = 'success' | 'error' | 'warning' | 'suggestion' | 'inactive';

const some = (children: Children): Node[] => children.filter((c): c is Node => Boolean(c));

export function column(v: View, children: Children, props: Record<string, unknown> = {}): Node {
  return tile(v, { flexDirection: 'column', ...props, children: some(children) });
}

export function row(v: View, children: Children, props: Record<string, unknown> = {}): Node {
  return tile(v, { flexDirection: 'row', alignItems: 'center', columnGap: 1, ...props, children: some(children) });
}

/** What places a box among others. The rest of its look belongs to what is drawn. */
const OUTER = new Set(['width', 'minWidth', 'flexGrow', 'flexShrink', 'alignSelf']);

/** A box, with the small corners that `soft` asks for. */
function tile(v: View, { fill, corner, ...props }: Record<string, unknown>): Node {
  if (fill === undefined || fill === FILL.none) return v.el.Box(props);
  const [outer, inner] = placing(props);
  return clipped(v, v.el.Box({ ...inner, flexGrow: 1, backgroundColor: fill }), outer, corner as Corner);
}

/** Parts the props that place a box from those of its look. */
function placing(props: Record<string, unknown>) {
  const pick = (outer: boolean) => Object.fromEntries(Object.entries(props).filter(([name]) => OUTER.has(name) === outer));
  return [pick(true), pick(false)] as const;
}

type Corner = 'small' | 'tiny';

/**
 * Cuts what it holds to corners of 6px, or 5px. The app has no such radius, only 8px. A see-through border
 * of 2px or 3px leaves that much less inside it, and hangs over the edge so that it takes no room. A button
 * may not hold such a box, so what stands inside one asks `soft` for a `plain` corner.
 */
export function clipped(v: View, child: Node, props: Record<string, unknown> = {}, corner: Corner = 'small'): Node {
  const edge = corner === 'tiny' ? 3 : 2;
  return v.el.Box({
    flexDirection: 'column', overflow: 'hidden', ...props,
    children: [v.el.Box({
      flexDirection: 'column', flexGrow: 1, overflow: 'hidden', borderStyle: edge === 3 ? 'double' : 'bold', borderColor: FILL.none, padding: 0,
      marginLeft: px(-edge), marginRight: px(-edge), marginTop: py(-edge), marginBottom: py(-edge), children: [child],
    })],
  });
}

// Worker output carries terminal escapes and other control characters, which a tree may not hold.
const CONTROL_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]/g;
const plain = (value: string) => value.replace(CONTROL_RE, '');

export function text(v: View, value: string, props: Record<string, unknown> = {}): Node {
  // Ellipsis applies to each explicit line separately, even on a one-line label.
  const single = props.wrap && props.wrap !== 'wrap' && props.wrap !== 'clip' && (props.maxLines === undefined || props.maxLines === 1);
  const shown = single ? plain(value.replace(/\r/g, ' ')).replace(/\s+/g, ' ').trim() : plain(value);
  return v.el.Text({ ...props, children: shown ? [shown] : [] });
}

/** Long text is cut, because a tree draws at most 100,000 characters in all. */
export const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);

export const markdown = (v: View, value: string, max = 12_000) => v.el.Markdown({ text: clip(plain(value), max) });

export const code = (v: View, value: string, max: number, path?: string) =>
  v.el.Code({ source: clip(plain(value), max), ...(path && { path }) });

export const dim = (v: View, value: string, props: Record<string, unknown> = {}) =>
  text(v, value, { dimColor: true, size: 'footnote', ...props });

/** A title that gives way before what stands beside it. */
export const flexible = (v: View, value: string, props: Record<string, unknown> = {}) =>
  v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [text(v, value, { wrap: 'truncate-end', ...props })] });

/** See-through greys, so that they sit on the light and the dark theme alike. */
export const FILL = { none: '#00000000', faint: '#8b8f9a14', group: '#8b8f9a1d', rest: '#8b8f9a24', on: '#8b8f9a40' } as const;

/** Fills, pictures and rounded corners are for the desktop app. Elsewhere glyphs and plain text do. */
export const isDesktop = (v: View) => v.surface === 'desktop';

// ---------------------------------------------------------------- Sizes on the desktop app
//
// Every page takes its sizes from here, and they are the ones of `ui/styles.css`. The app counts a width
// in cells of 8.4px, a height in lines of 20px and a vertical space in half lines.

const exact = (n: number) => Math.round(n * 1000) / 1000;
/** Pixels across: widths, `paddingX`, `columnGap`. */
export const px = (n: number) => exact(n / 8.4);
/** Pixels down: `paddingY`, `rowGap`. */
export const py = (n: number) => exact(n / 10);
/** Pixels of height. */
export const ph = (n: number) => exact(n / 20);

export const SIZE = {
  /** Tags, page controls, toolbar controls, settings and list rows. */
  tag: ph(18), inner: ph(24), control: ph(28), line: ph(32), row: ph(36),
} as const;
export const SPACE = {
  /** From the edge of a row or a card to what it holds. Text on the bare pane keeps the inset of a row. */
  inset: px(8), card: px(12),
  /** Between things in a row, and between an icon and its word. */
  gap: px(8), tight: px(6),
  /** Between rows, between blocks, and between sections. */
  rows: py(2), blocks: py(8), sections: py(16),
} as const;

/** Hairlines and the raised segment take theme names, because no see-through grey does for them. */
export const LINE = 'promptBorderShimmer';
export const RAISED = 'userMessageBackgroundHover';
const EDGE = '#8b8f9a30';
/** Over the raised color, which is white on the light theme but darker than its frame on the dark one. */
export const LIFT = '#ffffff24';

/** A narrow pane drops what repeats: names beside a logo, and words beside an icon. */
export const isNarrow = ({ columns }: View) => columns !== undefined && columns < 46;

/** A rounded fill without a frame, for `row` and `column`. `round` is for tags and discs. */
export const soft = (fill: string, paddingX: number, height?: number, corner: Corner | 'plain' | 'round' = 'small') => ({
  ...(corner === 'round' || corner === 'plain'
    // Only a border rounds corners, and a see-through one lets the fill show.
    ? { borderStyle: corner === 'round' ? 'round' : 'single', borderColor: FILL.none, backgroundColor: fill, paddingY: 0, paddingX }
    : { fill, corner, paddingY: height ? 0 : py(1), paddingX: paddingX + px(1) }),
  ...(height && { height }),
});

/**
 * One press with a look of its own. The desktop app adds the highlight under the pointer, always with corners
 * of 12px. So the button is a little larger than the clip around it, which gives the highlight the corners of
 * the fill. A round one needs none of that.
 */
export const flatButton = (
  v: View, key: string, label: string, act: () => void, children: Children, props: Record<string, unknown>,
  hotkey?: string
): Node => {
  const { fill, corner = 'small', ...look } = props;
  const wrap = (inside: Record<string, unknown>) =>
    v.el.Button({ key, label: plain(label) || key, plain: true, ...(hotkey && { hotkey }), onPress: press(v, act), children: [row(v, children, inside)] });
  if (look.borderStyle || !isDesktop(v)) return wrap(look);
  const [outer, inner] = placing(look);
  const edge = corner === 'tiny' ? 3 : 2;
  const more = (name: string, by: number) => ({ [name]: exact(Number(inner[name] ?? 0) + by) });
  const held = wrap({
    ...inner, ...more('paddingX', px(edge)), ...more('paddingY', py(edge)), ...(inner.height !== undefined && more('height', ph(2 * edge))),
    ...(fill !== undefined && fill !== FILL.none && { backgroundColor: fill }),
  });
  return clipped(v, v.el.Box({
    flexDirection: 'column', marginLeft: px(-edge), marginRight: px(-edge), marginTop: py(-edge), marginBottom: py(-edge), children: [held],
  }), outer, corner as Corner);
};

/** Pixels that a word of 12px takes. A guess on the large side: Chinese is as wide as it is high. */
export const wordWidth = (word: string) => [...word].reduce((sum, c) => sum + (c.charCodeAt(0) > 0x2e7f ? 12 : 7), 0);

export const caption = (v: View, value: string, props: Record<string, unknown> = {}) => dim(v, value, { size: 'caption', ...props });

/** Text that keeps its line and its width, while the title beside it gives way. */
export const fixed = (v: View, value: string, props: Record<string, unknown> = {}): Node =>
  v.el.Box({ flexShrink: 0, children: [caption(v, value, { wrap: 'truncate-end', ...props })] });

/** A line across, or across what a row has left. */
export const hairline = (v: View, props: Record<string, unknown> = { width: '100%', flexShrink: 0 }): Node =>
  v.el.Box({ height: 0.05, backgroundColor: LINE, ...props, children: [] });

/** Lines up text on the bare pane with the text in the rows. */
export const inset = (v: View, child: Node): Node =>
  isDesktop(v) ? column(v, [child], { paddingX: SPACE.inset }) : child;

/** Takes what a row has left, and gives way first. */
export const shrinking = (v: View, child: Node): Node =>
  v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [child] });

export const picture = (v: View, source: string, alt: string, glyph: Node | null): Node | null =>
  isDesktop(v) ? v.el.Svg({ source, alt }) : glyph;

export const icon = (v: View, { glyph, source }: Icon, alt: string, props: Record<string, unknown> = { dimColor: true }) =>
  picture(v, source, alt, glyph ? text(v, glyph, props) : null);

export const TINT: Record<Tone, string> = {
  success: '#26a55c1f', error: '#e5484d1f', warning: '#e0a92e24', suggestion: '#4f73e81f', inactive: FILL.group,
};

/** A rounded label. `fill` is for the colors of the roles, which the theme has no name for. */
function pill(v: View, label: string, fill: string, props: Record<string, unknown>): Node {
  const shown = text(v, label, { size: 'caption', weight: 'medium', ...props });
  return isDesktop(v)
    ? row(v, [text(v, label, { size: 'caption', weight: 'medium', wrap: 'truncate-end', ...props })], {
      ...soft(fill, px(6), SIZE.tag, 'round'), flexShrink: 0, alignSelf: 'center',
    })
    : shown;
}

/** The CLI that works on something: its logo, and its name where there is room. */
export const cliChip = (v: View, worker: WorkerRunMeta): Node => {
  if (!isDesktop(v)) return row(v, [workerIcon(v, worker), dim(v, worker.provider)]);
  if (isNarrow(v)) return workerIcon(v, worker);
  return row(v, [workerIcon(v, worker, false, 13), fixed(v, worker.provider, { weight: 'medium' })], {
    ...soft(FILL.group, px(6), ph(20), 'round'), flexShrink: 0, columnGap: px(5),
  });
};

export const badge = (v: View, label: string, tone?: Tone) =>
  pill(v, label, TINT[tone ?? 'inactive'], tone ? { color: tone } : { dimColor: true });

/** A tag that can be pressed. With `closed` told, an arrow says whether it is folded. */
export const tagButton = (v: View, key: string, label: string, tone: Tone | undefined, closed: boolean | undefined, act: () => void): Node =>
  v.el.Box({ flexShrink: 0, children: [flatButton(v, key, label, act, [
    fixed(v, label, { weight: 'medium', ...(tone && { color: tone, dimColor: false }) }), closed !== undefined && chevron(v, closed),
  ], { ...soft(TINT[tone ?? 'inactive'], px(6), ph(20), 'round'), columnGap: px(3), flexShrink: 0 })] });

const ROLE_COLORS = {
  research: ['#5a84cf', '#7498d629'],
  implementation: ['#8a6fdc', '#9480d829'],
  review: ['#b37d1c', '#d8ab5429'],
  verification: ['#35996a', '#6aba8a29'],
  orchestrator: ['#cc6592', '#d577a229'],
} as const;

export function roleBadge(v: View, label: string, role: WorkerRole | 'orchestrator' | undefined): Node {
  if (!isDesktop(v)) return badge(v, label);
  const [color, fill] = ROLE_COLORS[role === 'orchestrator' ? role : canonicalWorkerRole(role)];
  return pill(v, label, fill, { color });
}

/** Runs a press and draws the result. Promises go through `Sidebar.run`, which reports failures. */
export const press = (v: View, act: () => void) => () => {
  act();
  v.sb.host.redraw();
};

/** The button of the surface itself. On the desktop app its text is larger than ours. */
export const nativeButton = (v: View, key: string, label: string, act: () => void, props: Record<string, unknown> = {}): Node =>
  v.el.Button({ key, label: plain(label), onPress: press(v, act), ...props });

/** A button in words. The desktop app gets one of our own, so that every control has the same text and height. */
export function button(
  v: View, key: string, label: string, act: () => void,
  props: { variant?: 'primary'; plain?: boolean; dimColor?: boolean; hotkey?: string } = {}
): Node {
  if (!isDesktop(v)) return nativeButton(v, key, label, act, props);
  const primary = props.variant === 'primary';
  const word = { weight: 'medium', dimColor: Boolean(props.dimColor), ...(primary && { color: 'inverseText' }) };
  return v.el.Box({ flexShrink: 0, children: [flatButton(v, key, label, act, [fixed(v, label, word)], {
    ...soft(primary ? 'text' : props.plain ? FILL.none : FILL.group, props.plain ? 0 : px(10), SIZE.inner), flexShrink: 0,
  }, props.hotkey)] });
}

/** A control that cannot be used now. The elements have no disabled state, so it is drawn as text. */
export const buttonWhen = (
  v: View, enabled: boolean, key: string, label: string, act: () => void, props: Parameters<typeof button>[4] = {}
) => {
  if (enabled) return button(v, key, label, act, props);
  // As tall as the button, so that nothing moves when it comes back.
  return isDesktop(v) ? row(v, [fixed(v, label)], { ...soft(FILL.faint, px(10), SIZE.inner), flexShrink: 0 }) : dim(v, label);
};

/**
 * A button with a look of its own. The desktop app draws its native button around plain text, and
 * nothing around a `Box`, so the `Box` is what shows there.
 */
export function pillButton(
  v: View, key: string, label: string, act: () => void,
  { on = false, lead, tone }: { on?: boolean; lead?: Node | null; tone?: Tone | false } = {}
): Node {
  if (isDesktop(v)) {
    // The box around it keeps the width, which the button itself would give up in a full row.
    return v.el.Box({ flexShrink: 0, children: [
      flatButton(v, key, label, act, [lead, fixed(v, label, { weight: 'medium', ...(tone ? { color: tone, dimColor: false } : { dimColor: !on }) })], {
        ...soft(tone ? TINT[tone] : on ? FILL.on : FILL.group, px(10), SIZE.control), columnGap: SPACE.tight, flexShrink: 0,
      }),
    ] });
  }
  return v.el.Button({
    key,
    label: plain(label) || key,
    plain: true,
    onPress: press(v, act),
    children: [text(v, label, on ? { weight: 'semibold', underline: true } : { dimColor: true })],
  });
}

/** A square button that is only an icon. `name` is what a screen reader says. */
export const iconButton = (
  v: View, key: string, { glyph, source }: Icon, name: string, act: () => void, on = false, size: 'control' | 'small' = 'control',
  hotkey?: string
) => isDesktop(v)
  ? v.el.Box({ flexShrink: 0, children: [flatButton(v, key, name, act, [v.el.Svg({ source, alt: name })], {
    ...soft(on ? FILL.on : FILL.none, 0, size === 'small' ? ph(20) : SIZE.control),
    width: px(size === 'small' ? 20 : 28), justifyContent: 'center', flexShrink: 0,
  }, hotkey)] })
  : v.el.Button({
    key, label: plain(glyph) || key, plain: true, onPress: press(v, act),
    children: [text(v, glyph, on ? { weight: 'semibold', underline: true } : { dimColor: true })],
  });

// The round border has a 12px radius, so a 24px square makes a circle.
export const discButton = (v: View, key: string, glyph: string, name: string, act: () => void, tone: 'text' | 'error' = 'text'): Node =>
  v.el.Box({ flexShrink: 0, children: [flatButton(v, key, name, act, [fixed(v, glyph, { weight: 'bold', color: 'inverseText', dimColor: false })], {
    ...soft(tone, 0, SIZE.inner, 'round'), width: px(24), justifyContent: 'center', flexShrink: 0,
  })] });

/** Stands where a `discButton` comes once there is something to press it for. */
export const discIdle = (v: View, glyph: string): Node => row(v, [fixed(v, glyph, { weight: 'bold' })], {
  ...soft(FILL.rest, 0, SIZE.inner, 'round'), width: px(24), justifyContent: 'center', flexShrink: 0,
});

/** A small action in words, such as folding text open. `filled` is for one that does something. */
export const textButton = (v: View, key: string, label: string, act: () => void, filled = false, color?: Tone): Node => isDesktop(v)
  ? row(v, [flatButton(v, key, label, act, [fixed(v, label, { weight: 'medium', ...(color && { color, dimColor: false }) })], {
    ...soft(filled ? FILL.group : FILL.none, filled ? SPACE.inset : 0, SIZE.inner), flexShrink: 0,
  })])
  : button(v, key, label, act, { plain: true, dimColor: true });

export const chevron = (v: View, closed: boolean) => icon(v, closed ? ICONS.right : ICONS.down, '');

/** Choices side by side in one frame, one of them raised. With `fill` they share the whole width. */
export function segmented(
  v: View, choices: ReadonlyArray<{ key: string; label: string; on: boolean; act: () => void; after?: Node }>, fill = false
): Node {
  if (!isDesktop(v)) {
    return row(v, choices.flatMap(({ key, label, on, act, after }) => [pillButton(v, key, label, act, { on }), after]), { flexShrink: 0 });
  }
  return row(v, choices.map(({ key, label, on, act, after }) => {
    const look = { ...soft(FILL.none, px(8), SIZE.inner, 'tiny'), justifyContent: 'center' };
    const name = [fixed(v, label, { weight: 'medium', dimColor: !on })];
    // The picked one has nothing to press, and so no highlight under the pointer.
    const word = on ? row(v, name, look) : flatButton(v, key, label, act, name, look);
    const width = fill ? { flexGrow: 1, flexShrink: 1, minWidth: 0 } : { flexShrink: 0 };
    const inside = row(v, [word, after], {
      ...soft(on ? LIFT : FILL.none, 0, SIZE.inner, 'tiny'), columnGap: 0, justifyContent: 'center', flexGrow: 1,
    });
    return row(v, [inside], { ...soft(on ? RAISED : FILL.none, 0, SIZE.inner, 'tiny'), ...width });
  }), { ...soft(FILL.group, px(1), SIZE.control), columnGap: px(2), flexShrink: 0 });
}

export const ROWS_STEP = 100;

/** A project keeps every task and worker it had, and a tree that grows past Claude Code's limits is not drawn at all. */
export function capped<T>(v: View, key: string, items: readonly T[], drawRow: (item: T) => Children, step = ROWS_STEP): Children {
  const { rowsShown } = v.sb;
  const limit = rowsShown.get(key) ?? step;
  const hidden = items.length - limit;
  return [
    ...items.slice(0, limit).flatMap(drawRow),
    hidden > 0 && inset(v, textButton(v, `more:${key}`, v.sb.t('tasks.showMore', { count: hidden }), () => {
      rowsShown.set(key, limit + step);
    })),
  ];
}

/** A list row that is one press wherever it lands, in the manner of a launcher's results. */
export function listRow(
  v: View,
  key: string,
  label: string,
  { lead = [], title, trail = [], under, act, on = false, height = SIZE.row }: {
    lead?: Children;
    title: Node;
    trail?: Children;
    under?: Node | null | false;
    act: () => void;
    on?: boolean;
    height?: number;
  }
): Node {
  if (!isDesktop(v)) {
    const line = row(v, [...lead, title, ...trail], { width: '100%' });
    return v.el.Button({
      key,
      label: plain(label) || key,
      plain: true,
      onPress: press(v, act),
      children: [under ? column(v, [line, under], { width: '100%' }) : line],
    });
  }
  const look = { ...soft(on ? FILL.faint : FILL.none, SPACE.inset, under ? undefined : height), width: '100%', columnGap: SPACE.gap };
  if (!under) return flatButton(v, key, label, act, [...lead, title, ...trail], look);
  // What stands beside a second line keeps to the first one.
  const beside = (nodes: Children) => some(nodes).length > 0 && row(v, nodes, { height: SIZE.tag, flexShrink: 0, columnGap: SPACE.gap });
  return flatButton(v, key, label, act, [
    beside(lead),
    column(v, [row(v, [title], { height: SIZE.tag }), under], { flexGrow: 1, flexShrink: 1, minWidth: 0, rowGap: py(1) }),
    beside(trail),
  ], { ...look, alignItems: 'flex-start', paddingY: py(8) });
}

/** The name of a group: a line runs on to the edge of the pane, as in `.ws-agent-group`. */
export function sectionHead(
  v: View, key: string, label: string, count: number, collapsed: boolean, act: () => void, lead?: Node
): Node {
  if (isDesktop(v)) {
    return flatButton(v, key, `${label} ${count}`, act, [
      lead,
      fixed(v, label, { weight: 'medium' }),
      fixed(v, String(count), { tabular: true }),
      chevron(v, collapsed),
      hairline(v, { flexGrow: 1 }),
    ], { ...soft(FILL.none, SPACE.inset, SIZE.control), width: '100%', columnGap: SPACE.tight });
  }
  return v.el.Button({
    key,
    label: `${label} ${count}`,
    plain: true,
    onPress: press(v, act),
    children: [row(v, [
      chevron(v, collapsed), lead,
      text(v, label, { size: 'footnote', weight: 'semibold', dimColor: true }),
      dim(v, String(count), { tabular: true }),
    ])],
  });
}

export const spacer = (v: View) => v.el.Box({ flexGrow: 1, children: [] });

export const sectionTitle = (v: View, label: string, trail?: Node) => isDesktop(v)
  ? row(v, [flexible(v, label, { size: 'caption', weight: 'medium', dimColor: true }), trail], { paddingX: SPACE.inset, height: SIZE.inner })
  : row(v, [flexible(v, label, { size: 'footnote', weight: 'semibold', dimColor: true }), trail]);

export const empty = (v: View, message: string) =>
  v.el.Box({ paddingY: isDesktop(v) ? py(32) : 1, paddingX: 1, justifyContent: 'center', children: [dim(v, message)] });

/** A sheet on the page, as `.ws-card`: one faint line around it and nothing under it. */
export const lifted = (v: View, children: Children, props: Record<string, unknown>): Node =>
  column(v, children, { borderStyle: 'single', borderColor: EDGE, backgroundColor: RAISED, ...props });

export const card = (v: View, children: Children, tone?: Tone): Node => {
  if (!isDesktop(v)) return column(v, children, { borderStyle: 'round', borderColor: tone ?? 'subtle', rowGap: 'xs', paddingX: 1 });
  const inside = { paddingX: SPACE.card, paddingY: py(10), rowGap: py(6) };
  return tone ? column(v, children, { ...soft(TINT[tone], 0, undefined, 'round'), ...inside }) : lifted(v, children, inside);
};

/** Rows of one kind in one frame, with a line between them. */
export function framed(v: View, rows: Children): Node {
  const shown = some(rows);
  if (!isDesktop(v)) return card(v, shown);
  // The lines keep off the edge, as those of `.ws-cli-row`.
  const divider = () => column(v, [hairline(v)], { paddingX: SPACE.card });
  return lifted(v, shown.flatMap((node, i) => (i === 0 ? [node] : [divider(), node])), { padding: 0 });
}

/** A setting: its name at the left, and its control at the right edge. */
export const setting = (v: View, label: string, control: Node, props: Record<string, unknown> = {}): Node =>
  row(v, [
    v.el.Box({ flexShrink: 0, children: [text(v, label, { size: isDesktop(v) ? 'caption' : 'footnote', wrap: 'truncate-end' })] }),
    v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, justifyContent: 'flex-end', children: [control] }),
  ], { columnGap: SPACE.card, ...props });

export const callout = (v: View, message: string, tone: Tone, actions: Children = []) =>
  column(v, [
    text(v, message, { color: tone, size: isDesktop(v) ? 'caption' : 'footnote' }),
    some(actions).length > 0 && row(v, actions, { flexWrap: 'wrap', ...(isDesktop(v) && { rowGap: SPACE.blocks }) }),
  ], isDesktop(v) ? { ...soft(TINT[tone], px(10)), paddingY: py(7), rowGap: SPACE.blocks } : {});

/** What a page starts with: its field and its controls, over a line. */
export const toolbar = (v: View, children: Children): Node =>
  column(v, [row(v, children, { columnGap: SPACE.tight, height: SIZE.control }), hairline(v)], { rowGap: SPACE.blocks });

/** A page: blocks at one distance from each other. While something floats it fills the pane, so that a press anywhere closes it. */
export const page = (v: View, children: Children, fillPane = false) =>
  column(v, children, { rowGap: isDesktop(v) ? SPACE.blocks : 'xs', ...(isDesktop(v) && fillPane && v.rows && { minHeight: v.rows }) });

/**
 * A field of one line that fills its row. The desktop app fills a row with a field of several lines only
 * (`rows: 2`), so this shows its first line: the box cuts off what is around its middle, and the space on
 * top moves the first line there.
 */
export const oneLine = (v: View, input: Node, words: Node | false = false, height = SIZE.control, lines = 1): Node => clipped(v, column(v, [
  v.el.Box({ height: lines === 1 ? 1 : 0, flexShrink: 0, children: [] }),
  words && column(v, [words], { flexShrink: 0, height: 0, marginTop: py(8), marginBottom: py(-8) }),
  // A pixel wider than the box on either side, which cuts off the rest of the field's own edge.
  column(v, [input], { flexShrink: 0, marginLeft: px(-1), marginRight: px(-1) }),
], { height, justifyContent: 'center', overflow: 'hidden' }), { width: '100%' });

/**
 * The words in an empty field. The app draws them, as what is typed, at 14px and takes no other size, so these
 * lie under the see-through field instead. They go as soon as the field has the focus: the app tells of no
 * text while an input method composes it, which would then be drawn over them.
 */
export const hint = (v: View, name: string, field: Field, words: string): Node | false =>
  !field.text && v.sb.focused !== field.key(name) && v.el.Box({
    height: 1, flexShrink: 0, alignItems: 'center', paddingX: px(12),
    children: [fixed(v, words, { weight: 'medium' })],
  });

/** The label stands beside the field, never in it. Without one, the placeholder names the field. */
export function search(v: View, name: string, field: Field, placeholder: string): Node {
  const flat = isDesktop(v);
  const input = v.el.Input({
    key: field.key(name),
    ...(flat ? { rows: 2 } : { label: '⌕' }),
    ...(!flat && { placeholder }),
    value: field.seed,
    onInput: (value: string) => {
      field.text = value.replace(/\s*\n\s*/g, ' ');
      v.sb.host.redraw();
    },
    // Enter empties the field on screen, but the filter it typed still applies.
    onSubmit: (value: string) => {
      field.set(value);
      v.sb.host.redraw();
    },
  });
  return flat ? oneLine(v, input, hint(v, name, field, placeholder)) : input;
}

// ---------------------------------------------------------------- What floats, on the desktop app
//
// Keep unrelated absolute boxes and native pickers out of the tree while the backdrop is up.

// The trigger and backdrop can both close the same drawing, in either order.
export const floatingToggle = (v: View, wasOpen: boolean, open: () => void) => () => {
  v.sb.closeFloating(v.surface);
  if (!wasOpen) open();
};

// A 0.4-column blur spreads about 10px. Inset the plate and leave the rest outside the panel.
export const SHADOW_GAP = 7;
const menuInset = px(SHADOW_GAP);
export function floated(v: View, children: Children, props: Record<string, unknown> = {}): Children {
  return [
    v.el.Box({
      position: 'absolute', top: ph(4), bottom: 0, left: px(4), right: px(4), blur: 0.4,
      borderStyle: 'round', borderColor: FILL.none, padding: 0, backgroundColor: '#00000021', children: [],
    }),
    column(v, [v.el.Box({ position: 'absolute', children: [] }), ...children], props),
  ];
}

/** Hangs `panel` from `anchor`, under it or over it, without moving the page. Without a width it is as wide as the anchor. */
export function hung(
  v: View, anchor: Node, panel: Children | null | false, { width, right = false, up = false }: { width?: number; right?: boolean; up?: boolean }
): Node {
  if (!panel) return anchor;
  const most = width === undefined || v.columns === undefined ? width : Math.min(width, Math.floor(v.columns * 8.4) - 2 * SHADOW_GAP);
  return v.el.Box({ flexShrink: 1, minWidth: 0, ...(most === undefined && { flexDirection: 'column' }), children: [
    anchor,
    v.el.Box({
      position: 'absolute', flexDirection: 'column', ...(most === undefined ? { left: menuInset, right: menuInset } : { width: px(most), [right ? 'right' : 'left']: menuInset }), [up ? 'bottom' : 'top']: ph(32),
      children: floated(v, panel, {
        borderStyle: 'round', borderColor: LINE, backgroundColor: RAISED, paddingX: px(5), paddingY: py(5), rowGap: py(1),
      }),
    }),
  ] });
}

// A Button clips its children to its label and would highlight the whole page on hover.
export const backdrop = (v: View, top = 0, bottom = 0): Node | null => !isDesktop(v) || !v.sb.floating ? null : v.el.Box({
  position: 'absolute', top, bottom, left: 0, right: 0, overflow: 'hidden', flexDirection: 'column',
  children: [v.el.Client({ key: 'close-floating', module: './backdrop.ts', width: '100%', height: Math.max(2_000, (v.scrollOffset ?? 0) + (v.rows ?? 0)) })],
});

export const menuItem = (
  v: View, key: string, label: string, act: () => void, { lead, trail = [], on = false }: { lead?: Node | null | false; trail?: Children; on?: boolean } = {}
): Node => flatButton(v, key, label, act, [lead, flexible(v, label, { size: 'caption', weight: 'medium' }), ...trail], {
  ...soft(on ? FILL.group : FILL.none, px(7), SIZE.control), width: '100%', columnGap: SPACE.gap,
});

export const menuLabel = (v: View, label: string): Node =>
  row(v, [fixed(v, label, { weight: 'medium' })], { paddingX: px(8), height: SIZE.inner });

/** Claude Code refuses a longer list, and with it the whole pane. */
const MAX_OPTIONS = 64;
/** A floating list cannot scroll by itself, so it starts short. */
const LIST_STEP = 10;

/** `mark` and `state` stand before and after the name on the desktop app. The native picker takes words only. */
export type Option = { value: string; label: string; mark?: () => Node | null; state?: string };

/** The options that match what the person typed, after the picked one. */
function matching(all: Option[], value: string, query: string): Option[] {
  const words = query.trim().toLowerCase().split(/\s+/);
  const found = all.filter((o) => o.value !== value && words.every((w) => `${o.label} ${o.value}`.toLowerCase().includes(w)));
  return [...all.filter((o) => o.value === value), ...found];
}

/** Where the list of a picker goes: `up` at the foot of the pane. */
export interface PickerPlace {
  right?: boolean;
  up?: boolean;
  /** Without a fill, on a sheet of its own. */
  bare?: boolean;
  trigger?: (label: string, toggle: () => void) => Node;
}

function flatSelect(v: View, key: string, value: string, all: Option[], pick: (value: string) => void, { right, up, bare, trigger: custom }: PickerPlace): Node {
  const { sb } = v;
  const open = sb.popup === key;
  const long = all.length > LIST_STEP + 2;
  const picked = all.find((o) => o.value === value);
  const label = picked?.label ?? value;
  const toggle = floatingToggle(v, open, () => {
    sb.popup = key;
    sb.popupQuery.set('');
    sb.rowsShown.delete(`list:${key}`);
  });
  const trigger = v.el.Box({ flexShrink: 1, minWidth: 0, children: [custom ? custom(label, toggle) : flatButton(v, key, label, toggle, [
    picked?.mark?.(),
    v.el.Box({ flexShrink: 1, minWidth: 0, children: [text(v, label, { size: 'caption', weight: 'medium', wrap: 'truncate-end', dimColor: Boolean(bare && up) })] }),
    chevron(v, false),
  ], { ...soft(open ? FILL.on : bare ? FILL.none : FILL.group, px(bare ? 6 : 8), SIZE.inner), columnGap: px(picked?.mark ? 6 : 4) })] });
  if (!open) return trigger;
  const list = [
    long && search(v, `find:${key}`, sb.popupQuery, `${sb.t('select.search')} (${all.length})`),
    ...capped(v, `list:${key}`, long ? matching(all, value, sb.popupQuery.text) : all, (o) => [
      menuItem(v, `pick:${key}:${o.value}`, o.label, () => {
        sb.popup = null;
        if (o.value !== value) pick(o.value);
      }, { lead: o.mark?.(), on: o.value === value, trail: [o.state && badge(v, o.state), o.value === value && icon(v, ICONS.tick, '')] }),
    ], LIST_STEP),
  ];
  const width = Math.max(long ? 240 : 128, ...all.map((o) => wordWidth(o.label) + 56 + (o.mark ? 24 : 0) + (o.state ? wordWidth(o.state) + 24 : 0)));
  return hung(v, trigger, list, { width: Math.min(width, 300), right, up });
}

/** A picker. With more options than Claude Code takes, a search field beside it narrows them. */
export function select(
  v: View,
  key: string,
  value: string,
  options: ReadonlyArray<Option>,
  pick: (value: string) => void,
  label?: string,
  place: PickerPlace = {}
): Node {
  // A value that is not on the list would draw as the first option, and one that is on it twice is refused.
  const listed = options.some((o) => o.value === value) ? options : [{ value, label: value || '—' }, ...options];
  const all = listed.filter((o, i) => listed.findIndex((other) => other.value === o.value) === i);
  if (isDesktop(v)) return flatSelect(v, key, value, all, pick, place);
  const long = all.length > MAX_OPTIONS;
  let field = v.sb.pickers.get(key);
  if (long && !field) v.sb.pickers.set(key, (field = new Field()));
  const picker = v.el.Select({
    key,
    ...(label && { label }),
    value,
    options: (long ? matching(all, value, field!.text).slice(0, MAX_OPTIONS) : all).map((o) => ({ value: o.value, label: plain(o.label) || o.value })),
    onSelect: (next: string) => {
      if (next !== value) pick(next);
      v.sb.host.redraw();
    },
  });
  return long ? row(v, [picker, search(v, `find:${key}`, field!, `${v.sb.t('select.search')} (${all.length})`)], { flexWrap: 'wrap' }) : picker;
}

const HTTPS_RE = /^https:\/\//i;

/** Desktop only opens https links, and draws the rest as plain text. */
export const link = (v: View, href: string, label: string, props?: Record<string, unknown>) =>
  HTTPS_RE.test(href)
    ? v.el.Link({ href, label: plain(label) || href, ...(props && { children: [text(v, label, props)] }) })
    : text(v, label, props);

export function confirmation(
  v: View, name: string, title: string, body: Children, confirm: () => void, cancel: () => void, enabled = true
): Node {
  const { t } = v.sb;
  const flat = isDesktop(v);
  const no = button(v, `${name}-cancel`, t('settings.mode.confirm.cancel'), cancel);
  const yes = buttonWhen(v, enabled, `${name}-confirm`, t('settings.mode.confirm.ok'), confirm, { variant: 'primary' });
  const parts = [
    text(v, title, { weight: 'semibold', ...(flat && { size: 'footnote' }) }),
    ...body,
    row(v, flat ? [spacer(v), no, yes] : [yes, no], flat ? { columnGap: SPACE.gap, paddingTop: py(4) } : {}),
  ];
  return flat ? card(v, parts) : card(v, parts, 'suggestion');
}

const STATUS_GLYPHS: Record<StandardStatus, [string, Tone]> = {
  backlog: ['◌', 'inactive'],
  todo: ['○', 'inactive'],
  in_progress: ['◐', 'warning'],
  in_review: ['◑', 'suggestion'],
  staging: ['◕', 'suggestion'],
  done: ['●', 'success'],
  canceled: ['⊘', 'inactive'],
};

export function statusGlyph(v: View, status: TaskStatus, waiting = false): Node {
  const [glyph, color] = waiting ? (['◉', 'warning'] as const) : (STATUS_GLYPHS[status as StandardStatus] ?? ['◇', 'suggestion']);
  return picture(v, statusSvg(status, waiting), '', text(v, glyph, { color }))!;
}

const WORKER_GLYPHS: Record<WorkerRunMeta['status'], [string, Tone]> = {
  pending: ['○', 'inactive'],
  running: ['●', 'suggestion'],
  waiting: ['◉', 'warning'],
  completed: ['●', 'success'],
  failed: ['●', 'error'],
  interrupted: ['◌', 'inactive'],
};

export function workerGlyph(v: View, { status }: WorkerRunMeta, waiting = false): Node {
  const [glyph, color] = waiting && status !== 'failed' ? WORKER_GLYPHS.waiting : WORKER_GLYPHS[status];
  return text(v, glyph, { color });
}

/** Show the worker status on the logo. The wave popover has a separate badge and skips the dot. */
export function workerIcon(v: View, worker: WorkerRunMeta, waiting = false, size = 16, bare = false): Node {
  if (!isDesktop(v)) return workerGlyph(v, worker, waiting);
  const { status, provider } = worker;
  // A running worker sheens instead of showing the blue running dot, as on the web.
  const sheen = status === 'running';
  const dot = waiting && status !== 'failed' ? 'waiting' : !sheen && status in DOT_SVG ? (status as Dot) : undefined;
  return v.el.Svg({ source: brandSvg(provider, bare ? undefined : dot, size, sheen), alt: provider });
}

/** A small dot that says how something stands. */
export const dot = (v: View, state: Dot, color: Tone) => picture(v, DOT_SVG[state], '', text(v, '●', { color }));

/** The mark of an option: round where one may be picked, square where several may. */
export function check(v: View, on: boolean, several: boolean): Node {
  const [marked, unmarked] = several ? ['☑', '☐'] : ['●', '○'];
  return picture(v, CHECK_SVG[several ? 'square' : 'round'][on ? 'on' : 'off'], '',
    text(v, on ? marked! : unmarked!, on ? { color: 'suggestion' } : { dimColor: true }))!;
}

export function toggle<T>(set: Set<T>, value: T): void {
  if (!set.delete(value)) set.add(value);
}
