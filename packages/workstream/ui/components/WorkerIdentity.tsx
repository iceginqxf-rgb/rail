import { useI18n } from '../i18n';
import type { WorkerRole, WorkerRunMeta } from '../types';
import { canonicalWorkerRole, stripDuplicatedRolePrefix, workerRoleLabelKey } from '../utils/worker-roles';

export function RoleChip({ role }: { role: WorkerRole | 'orchestrator' }) {
  const { t } = useI18n();
  const kind = role === 'orchestrator' ? role : canonicalWorkerRole(role);
  const label = t(kind === 'orchestrator' ? 'settings.roles.orchestrator' : workerRoleLabelKey(kind));
  return (
    <span className={`ws-role-chip ws-role-${kind}`} title={label}>
      {label}
    </span>
  );
}

export function WorkerTitle({ worker }: { worker: WorkerRunMeta }) {
  const title = stripDuplicatedRolePrefix(worker.title);
  return (
    <>
      <RoleChip role={worker.role} />
      <span className="ws-agent-title" title={title}>{title}</span>
    </>
  );
}
