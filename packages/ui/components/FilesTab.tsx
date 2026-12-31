import { taskPlanPath } from '../utils/orchestrator-messages';
import { taskLabels } from '../../core/server/task-label';
import type { WorkstreamSnapshot } from '../types';
import { useI18n } from '../i18n';
import { IconFile } from './Icons';

interface FilesTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
}

export function FilesTab({ snapshot, onOpenFile }: FilesTabProps) {
  const { t } = useI18n();
  const taskLabel = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const planFiles = snapshot.tasks.map((t) => ({
    id: t.id,
    label: `${taskLabel(t.id)} / plan.md`,
    absPath: taskPlanPath(t, snapshot.state.workstreamDir),
  }));

  return (
    <div className="ws-pane-pad">
      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('files.taskPlans')}</span>
          <span>{planFiles.length}</span>
        </div>
        {planFiles.length === 0 ? (
          <div className="ws-empty compact">{t('files.noPlans')}</div>
        ) : (
          planFiles.map((p) => (
            <div key={p.id} className="ws-file-card">
              <div className="ws-file-row">
                <IconFile />
                <span className="ws-file-name" title={p.label}>
                  {p.label}
                </span>
              </div>
              <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(p.absPath)}>
                {t('files.open')}
              </button>
            </div>
          ))
        )}
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('files.sharedFolder')}</span>
          <span>{snapshot.sharedFiles.length}</span>
        </div>
        {snapshot.sharedFiles.length === 0 ? (
          <div className="ws-empty compact">{t('files.empty')}</div>
        ) : (
          snapshot.sharedFiles.map((f) => (
            <div key={f.relativePath} className="ws-file-card">
              <div className="ws-file-row">
                <IconFile />
                <span className="ws-mono ws-truncate" title={f.relativePath}>
                  {f.relativePath}
                </span>
              </div>
              <button className="ws-btn ws-btn-sm" onClick={() => onOpenFile(f.absolutePath)}>
                {t('files.open')}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
