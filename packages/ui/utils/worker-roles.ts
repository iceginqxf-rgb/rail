import type { WorkerRole } from '../types';
import type { MessageKey } from '../i18n/translate.js';

/**
 * The four canonical worker roles, mirroring the role model in Settings.
 * Historical `role: 'default'` (and missing/unknown values) display as
 * `implementation` so old runs blend in without a migration.
 */
export const WORKER_ROLES = ['research', 'implementation', 'review', 'verification'] as const;
export type CanonicalWorkerRole = (typeof WORKER_ROLES)[number];

export function canonicalWorkerRole(role: WorkerRole | undefined | null): CanonicalWorkerRole {
  switch (role) {
    case 'research':
    case 'review':
    case 'verification':
      return role;
    default:
      return 'implementation';
  }
}

const ROLE_LABEL_KEYS: Record<CanonicalWorkerRole, MessageKey> = {
  research: 'settings.roles.research',
  implementation: 'settings.roles.implementation',
  review: 'settings.roles.review',
  verification: 'settings.roles.verification',
};

/** Settings-dictionary translation key for a canonical role label. */
export function workerRoleLabelKey(role: WorkerRole | undefined | null): MessageKey {
  return ROLE_LABEL_KEYS[canonicalWorkerRole(role)];
}

/**
 * Legacy titles were sometimes prefixed with the review role name already
 * (`审查 TASK-61` / `Review TASK-61`). Now that the role chip carries that
 * information, strip the duplicated leading prefix at render time.
 */
export function stripDuplicatedRolePrefix(title: string): string {
  return title.replace(/^\s*(?:审查|審查|review)\s+/i, '');
}
