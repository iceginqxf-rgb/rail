import { isStandardStatus, statusColumns, type StatusColumn } from '../../core/server/task-status';
import type { Translate } from '../i18n/translate';
import type { WorkstreamSnapshot } from '../types';

/** The board's status columns with translated labels. Same-named options carry their id. */
export function labelledColumns({ state, tasks }: WorkstreamSnapshot, t: Translate): StatusColumn[] {
  const { taskSource, githubProject } = state;
  const project = taskSource === 'github_project' ? (githubProject.enabled ? githubProject : {}) : null;
  const directory = statusColumns(project, tasks);
  const names = new Map<string, number>();
  for (const col of directory) names.set(col.label, (names.get(col.label) ?? 0) + 1);
  return directory.map((col) => {
    const label = isStandardStatus(col.key) ? t(`tasks.status.${col.key}`)
      : col.unset ? t('tasks.status.unset')
      : col.optionId ? col.label : `${t('tasks.status.unavailable')} (${col.key})`;
    const duplicate = col.optionId && (names.get(col.label) ?? 0) > 1;
    return { ...col, label: duplicate ? `${label} (${col.optionId})` : label };
  });
}
