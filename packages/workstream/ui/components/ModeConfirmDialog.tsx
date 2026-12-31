import { useI18n } from '../i18n';
import type { DelegationMode } from '../types';
import { MODES } from '../utils/delegation-mode';
import { ConfirmDialog } from './ConfirmDialog';
import { ModeBreakdown } from './ModeBreakdown';

export function ModeConfirmDialog({
  mode,
  onConfirm,
  onCancel,
}: {
  mode: DelegationMode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const info = MODES.find((m) => m.mode === mode)!;

  return (
    <ConfirmDialog
      titleId="ws-mode-confirm-title"
      describedBy="ws-mode-confirm-points"
      title={t('settings.mode.confirm.title', { mode: t(info.labelKey) })}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <ModeBreakdown mode={mode} id="ws-mode-confirm-points" />
    </ConfirmDialog>
  );
}
