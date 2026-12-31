export const STANDARD_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'staging', 'done', 'canceled'] as const;
export type StandardStatus = typeof STANDARD_STATUSES[number];
export type ProjectStatus = `gh:${string}:${string}`;
export type TaskStatus = StandardStatus | ProjectStatus;
export interface StatusOption { id: string; name: string }
export interface StatusCatalog {
  projectId?: string;
  statusFieldId?: string;
  statusColumns?: StatusOption[];
  statusOptions?: Record<string, string>;
}
export interface StatusColumn {
  key: TaskStatus;
  label: string;
  optionId?: string;
  writable: boolean;
  unset?: boolean;
}

export function isCurrentStatus(
  task: { status: TaskStatus; githubStatusOptionId?: string },
  column: StatusColumn
): boolean {
  return task.status === column.key && task.githubStatusOptionId === column.optionId;
}

export const STATUS_TO_GITHUB = {
  backlog: 'Backlog', todo: 'Todo', in_progress: 'In Progress', in_review: 'In Review',
  staging: 'Staging', done: 'Done', canceled: 'Canceled',
} as const satisfies Record<StandardStatus, string>;

export const GITHUB_TO_STATUS = new Map<string, StandardStatus>(
  STANDARD_STATUSES.map(key => [STATUS_TO_GITHUB[key].toLowerCase(), key])
);
GITHUB_TO_STATUS.set('cancelled', 'canceled');

export function isStandardStatus(value: string): value is StandardStatus {
  return STANDARD_STATUSES.some(key => key === value);
}

export function isTerminalStatus(status?: string) {
  return status === 'done' || status === 'canceled';
}

export function projectStatus(projectId: string, optionId = ''): ProjectStatus {
  return `gh:${encodeURIComponent(projectId)}:${encodeURIComponent(optionId)}`;
}

export function isProjectStatus(value: string): value is ProjectStatus {
  const [, project, option] = value.split(':');
  try {
    return !!project && option !== undefined && value === projectStatus(decodeURIComponent(project), decodeURIComponent(option));
  } catch {
    return false;
  }
}

export function statusIndex(config: StatusCatalog) {
  const options = config.statusColumns ?? Object.entries(config.statusOptions ?? {}).map(([name, id]) => ({ name, id }));
  const candidates = new Map<StandardStatus, StatusOption[]>();
  for (const option of options) {
    const key = GITHUB_TO_STATUS.get(option.name.trim().toLowerCase());
    if (key) candidates.set(key, [...(candidates.get(key) ?? []), option]);
  }
  // Duplicate canonical names are ambiguous too. Keep each distinct option selectable by ID.
  const standard = new Map<string, StandardStatus>();
  for (const [key, matches] of candidates) {
    const exact = matches.filter(o => o.name === STATUS_TO_GITHUB[key]);
    const choices = exact.length ? exact : matches;
    if (choices.length === 1) standard.set(choices[0].id, key);
  }
  const byId = new Map<string, TaskStatus>();
  const byKey = new Map<TaskStatus, StatusColumn>();
  const byName = new Map<string, TaskStatus | undefined>();
  if (config.projectId) {
    for (const { id, name } of options) {
      if (!id) continue;
      const key = standard.get(id) ?? projectStatus(config.projectId, id);
      byName.set(name, byName.has(name) ? undefined : key);
      byId.set(id, key);
      byKey.set(key, { key, label: name, optionId: id, writable: !!config.statusFieldId });
    }
  }
  return { byId, byKey, byName };
}

export function statusColumns(project: StatusCatalog | null, tasks: readonly { status: TaskStatus }[]): StatusColumn[] {
  if (!project) return STANDARD_STATUSES.map(key => ({ key, label: STATUS_TO_GITHUB[key], writable: true }));
  const { byKey } = statusIndex(project);
  const missing = new Set(tasks.map(t => t.status).filter(key => !byKey.has(key)));
  const columns = [...byKey.values()];
  for (const key of STANDARD_STATUSES) {
    if (missing.delete(key)) columns.push({ key, label: STATUS_TO_GITHUB[key], writable: false });
  }
  for (const key of [...missing].sort()) {
    const unset = !!project.projectId && key === projectStatus(project.projectId);
    columns.push({ key, label: unset ? 'Unset' : key, writable: false, unset });
  }
  return columns;
}
