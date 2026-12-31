import { useI18n, type MessageKey } from '../i18n';
import { ConfirmDialog } from './ConfirmDialog';

export function TaskSourceConfirmDialog({
  action,
  project,
  busyCount,
  onConfirm,
  onCancel,
}: {
  action: 'bind' | 'unbind';
  /** Board title, shown when binding. */
  project?: string;
  /** Running or pending workers; any blocks the switch. */
  busyCount: number;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const points: MessageKey[] = [
    `settings.taskSource.confirm.${action}Isolation`,
    `settings.taskSource.confirm.${action}Sync`,
  ];

  return (
    <ConfirmDialog
      titleId="ws-source-confirm-title"
      describedBy="ws-source-confirm-points"
      title={t(`settings.taskSource.confirm.${action}Title`, { project: project ?? '' })}
      confirmDisabled={busyCount > 0}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <ul className="ws-modal-points" id="ws-source-confirm-points">
        {points.map((key) => (
          <li key={key}>{t(key)}</li>
        ))}
      </ul>
      {busyCount > 0 && (
        <div className="ws-inline-callout ws-inline-callout-warn" role="alert">
          <span className="ws-inline-callout-text">
            {t('settings.taskSource.busy', { count: busyCount })}
          </span>
        </div>
      )}
    </ConfirmDialog>
  );
}
