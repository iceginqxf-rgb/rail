import type { ActiveWorkstreamInfo, WorkstreamSummary } from '../../../ui/types';
import {
  SPACE, badge, button, buttonWhen, callout, caption, check, column, flexible, hint, icon, isDesktop, listRow, menuItem, oneLine, py, row,
  text, type Node, type View,
} from './kit';
import { ICONS } from './icons';
import type { Field, Sidebar } from './sidebar';

function streamsOf(sb: Sidebar): WorkstreamSummary[] {
  const listed = sb.snapshot.workstreams ?? [];
  if (listed.length > 0) return listed;
  const current = sb.snapshot.workstream;
  if (!current) return [];
  return [{
    id: current.id, name: current.name, ...(current.description && { description: current.description }), active: true,
    createdAt: '', updatedAt: '', incompleteTasks: 0, completedTasks: 0, totalTasks: 0, runningWorkers: 0,
  }];
}

export function currentWorkstream(sb: Sidebar): ActiveWorkstreamInfo | undefined {
  const streams = streamsOf(sb);
  return sb.snapshot.workstream ?? streams.find((stream) => stream.active) ?? streams[0];
}

function countsOf(v: View, stream: WorkstreamSummary): string {
  const { t } = v.sb;
  return `${t('tab.tasks')} ${stream.incompleteTasks}/${stream.totalTasks} · ${t('tab.agents')} ${stream.runningWorkers}`;
}

export function workstreamRows(v: View, prefix: string, fromBar: boolean): Node[] {
  const { sb } = v;
  const streams = streamsOf(sb);
  const currentId = sb.snapshot.workstream?.id ?? streams.find((stream) => stream.active)?.id;
  const flat = isDesktop(v);
  return streams.map((stream) => {
    const active = stream.active || stream.id === currentId;
    const counts = caption(v, countsOf(v, stream), { wrap: 'truncate-end' });
    const under = stream.description
      ? column(v, [counts, caption(v, stream.description, { wrap: 'truncate-end' })], { rowGap: py(1) })
      : counts;
    return listRow(v, `${prefix}:switch:${stream.id}`, stream.name, {
      on: active,
      title: flexible(v, stream.name, { size: flat ? 'caption' : 'footnote', weight: 'medium' }),
      under,
      trail: active
        ? [badge(v, sb.t('settings.status.active'), 'success')]
        : [icon(v, ICONS.right, '')],
      act: () => {
        if (active) {
          if (fromBar) sb.workstreamOpen = false;
          return;
        }
        sb.run(sb.switchWorkstream(stream.id));
      },
    });
  });
}

function fieldInput(
  v: View,
  prefix: string,
  name: string,
  label: string,
  placeholder: string,
  field: Field,
  submit: () => void
): Node {
  const { sb } = v;
  const flat = isDesktop(v);
  const hintName = `${prefix}:${name}`;
  const input = v.el.Input({
    key: field.key(hintName),
    ...(flat ? { rows: 2 } : { label, placeholder }),
    value: field.seed,
    onInput: (value: string) => {
      field.text = value.replace(/\s*\n\s*/g, ' ');
      sb.host.redraw();
    },
    onSubmit: (value: string) => {
      field.set(value);
      submit();
    },
  });
  if (!flat) return input;
  return column(v, [
    caption(v, label, { weight: 'medium' }),
    oneLine(v, input, hint(v, hintName, field, placeholder)),
  ], { rowGap: py(2) });
}

export function workstreamCreateForm(v: View, prefix: string): Node {
  const { sb } = v;
  const { settings, t } = sb;
  const flat = isDesktop(v);
  const busy = settings.workstreamBusy === 'create';
  const submit = () => {
    if (settings.workstreamBusy) return;
    sb.run(sb.createWorkstream(settings.newWorkstreamName.text, settings.newWorkstreamDescription.text, settings.newWorkstreamActivate));
  };
  return column(v, [
    text(v, t('workstream.create.title'), { weight: 'semibold', ...(flat && { size: 'caption' }) }),
    fieldInput(v, prefix, 'name', t('workstream.create.name'), t('workstream.create.namePlaceholder'), settings.newWorkstreamName, submit),
    fieldInput(v, prefix, 'description', t('workstream.create.description'), t('workstream.create.descriptionPlaceholder'), settings.newWorkstreamDescription, submit),
    menuItem(v, `${prefix}:activate`, t('workstream.create.activate'), () => {
      settings.newWorkstreamActivate = !settings.newWorkstreamActivate;
      sb.host.redraw();
    }, { lead: check(v, settings.newWorkstreamActivate, true), on: settings.newWorkstreamActivate }),
    settings.workstreamError && callout(v, settings.workstreamError, 'error'),
    row(v, [
      button(v, `${prefix}:cancel`, t('workstream.create.cancel'), () => sb.cancelWorkstreamCreate()),
      buttonWhen(v, settings.workstreamBusy === null, `${prefix}:create`,
        t(busy ? 'workstream.create.creating' : 'workstream.create.submit'), submit, { variant: 'primary' }),
    ], flat ? { justifyContent: 'flex-end', columnGap: SPACE.gap, paddingTop: py(4) } : {}),
  ], { rowGap: flat ? SPACE.blocks : 'xs' });
}

export function workstreamErrorMessage(v: View): Node | null {
  const { settings } = v.sb;
  return settings.workstreamError ? callout(v, settings.workstreamError, 'error') : null;
}

function workstreamStatus(v: View): Node | null {
  return v.sb.settings.workstreamBusy === 'switch'
    ? caption(v, v.sb.t('workstream.switching'))
    : null;
}

export function workstreamList(v: View, prefix: string, fromBar: boolean): Node[] {
  const { sb } = v;
  const { t } = sb;
  return [
    workstreamErrorMessage(v),
    workstreamStatus(v),
    ...workstreamRows(v, prefix, fromBar),
    menuItem(v, `${prefix}:menu-new`, t('workstream.new'), () => {
      sb.startWorkstreamCreate(fromBar);
    }, { lead: icon(v, ICONS.plus, '') }),
  ].filter((node): node is Node => Boolean(node));
}

export function workstreamSectionBody(v: View, prefix: string): Node {
  const { sb } = v;
  const { settings, t } = sb;
  if (settings.creatingWorkstream) return workstreamCreateForm(v, prefix);
  return column(v, [
    workstreamErrorMessage(v),
    workstreamStatus(v),
    ...workstreamRows(v, prefix, false),
    row(v, [
      button(v, `${prefix}:new`, t('workstream.new'), () => sb.startWorkstreamCreate(false)),
    ], isDesktop(v) ? { paddingTop: py(4) } : {}),
  ].filter((node): node is Node => Boolean(node)), { rowGap: isDesktop(v) ? SPACE.blocks : 'xs' });
}
