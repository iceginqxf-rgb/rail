import { RoleChip } from './WorkerIdentity';
import { useI18n } from '../i18n';
import type { DelegationMode } from '../types';
import { MODES } from '../utils/delegation-mode';

/** Shared by the `?` popover and the switch confirmation so the two never drift. */
export function ModeBreakdown({ mode, id }: { mode: DelegationMode; id?: string }) {
  const { t } = useI18n();
  const info = MODES.find((m) => m.mode === mode)!;

  return (
    <div className="ws-mode-breakdown" id={id}>
      <div className="ws-mode-summary">{t(info.summaryKey)}</div>
      <ul className="ws-mode-stages">
        {info.stages.map((stage) => (
          <li key={stage.labelKey} className="ws-mode-stage">
            <div className="ws-mode-stage-head">
              <span className="ws-mode-stage-name">{t(stage.labelKey)}</span>
              <span className="ws-mode-roles">
                {stage.roles.map((role) => <RoleChip key={role} role={role} />)}
              </span>
            </div>
            <div className="ws-mode-stage-note">{t(stage.noteKey, { count: info.autoRetries })}</div>
          </li>
        ))}
      </ul>
    </div>
  );
}
