import {
  SPACE, button, callout, capped, code, column, dim, empty, fixed, flexible, hairline, icon, iconButton, inset, isDesktop, listRow, markdown, row,
  sectionTitle, type Node, type View,
} from './kit';
import { taskPlanPath } from '../../../ui/utils/orchestrator-messages';
import { ICONS } from './icons';

const MAX_PREVIEW = 60_000;

export function drawFiles(v: View): Node {
  const { sb } = v;
  const { snapshot, t } = sb;
  const section = (title: string, none: string, files: Array<{ label: string; path: string }>) =>
    column(v, [
      sectionTitle(v, title, (isDesktop(v) ? fixed : dim)(v, String(files.length), { tabular: true })),
      ...(files.length === 0 ? [empty(v, none)] : capped(v, `files:${title}`, files, ({ label, path }) => [
        listRow(v, `file:${path}`, label, {
          lead: [icon(v, { ...ICONS.files, glyph: '▤' }, '')],
          title: flexible(v, label, isDesktop(v) ? { size: 'footnote' } : { mono: true }),
          act: () => sb.openFile(path),
        }),
      ])),
    ], isDesktop(v) ? { rowGap: SPACE.rows } : {});
  return column(v, [
    section(t('files.taskPlans'), t('files.noPlans'), snapshot.tasks.map(task => ({
      label: `${sb.taskLabel(task.id)} / plan.md`,
      path: taskPlanPath(task, snapshot.state.workstreamDir),
    }))),
    section(t('files.sharedFolder'), t('files.empty'), snapshot.sharedFiles.map((f) => ({
      label: f.relativePath,
      path: f.absolutePath,
    }))),
  ], { rowGap: isDesktop(v) ? SPACE.sections : 1 });
}

/** Claude Code cannot open a file in a pane of its own for a plugin, so the sidebar shows it. */
export function drawFile(v: View, path: string): Node {
  const { sb } = v;
  const file = sb.files.get(path);
  const flat = isDesktop(v);
  const reload = () => sb.run(sb.loadFile(path));
  const copy = () => sb.run(sb.copy(path));
  return column(v, [
    row(v, [
      flexible(v, path, { mono: true, size: flat ? 'caption' : 'footnote', dimColor: true, wrap: 'truncate-start' }),
      flat ? iconButton(v, 'file-reload', ICONS.refresh, '↻', reload) : button(v, 'file-reload', '↻', reload, { plain: true, dimColor: true }),
      flat ? iconButton(v, 'file-copy', ICONS.copy, '⧉', copy) : button(v, 'file-copy', '⧉', copy, { plain: true, dimColor: true }),
    ], flat ? { columnGap: SPACE.rows, paddingLeft: SPACE.inset } : {}),
    flat && hairline(v),
    !file ? empty(v, '…')
      : file.text === undefined ? callout(v, file.error ?? '', 'error')
      : /\.(md|markdown)$/i.test(path) ? inset(v, markdown(v, file.text, MAX_PREVIEW))
      : code(v, file.text, MAX_PREVIEW, path),
  ], { rowGap: flat ? SPACE.blocks : 'xs' });
}
