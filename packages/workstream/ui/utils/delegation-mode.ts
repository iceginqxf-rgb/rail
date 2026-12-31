import type { MessageKey } from '../i18n/translate.js';
import type { DelegationMode } from '../types';
import type { CanonicalWorkerRole } from './worker-roles';

export type ModeRole = 'orchestrator' | CanonicalWorkerRole;

export interface ModeStage {
  labelKey: MessageKey;
  roles: ModeRole[];
  noteKey: MessageKey;
}

export interface ModeMeta {
  mode: DelegationMode;
  labelKey: MessageKey;
  /** Estimated Orchestrator token savings and how often Workers are called. */
  summaryKey: MessageKey;
  /** Research, plan, execute, review. */
  stages: [ModeStage, ModeStage, ModeStage, ModeStage];
  /** Mirrors getAutoRetryLimit in server/workers/runner.ts. */
  autoRetries: number;
}

function stages(mode: DelegationMode): ModeMeta['stages'] {
  function delegated(role: 'research' | 'review'): ModeRole[] {
    if (mode === 'default') return ['orchestrator'];
    if (mode === 'balanced') return ['orchestrator', role];
    return [role];
  }
  return [
    { labelKey: 'settings.mode.stage.research', roles: delegated('research'), noteKey: `settings.mode.${mode}.research` },
    { labelKey: 'settings.mode.stage.plan', roles: ['orchestrator'], noteKey: `settings.mode.${mode}.plan` },
    { labelKey: 'settings.mode.stage.execute', roles: ['implementation'], noteKey: `settings.mode.${mode}.execute` },
    { labelKey: 'settings.mode.stage.review', roles: delegated('review'), noteKey: `settings.mode.${mode}.review` },
  ];
}

export const MODES: ModeMeta[] = [
  {
    mode: 'default',
    labelKey: 'settings.mode.default',
    summaryKey: 'settings.mode.default.summary',
    stages: stages('default'),
    autoRetries: 0,
  },
  {
    mode: 'balanced',
    labelKey: 'settings.mode.balanced',
    summaryKey: 'settings.mode.balanced.summary',
    stages: stages('balanced'),
    autoRetries: 1,
  },
  {
    mode: 'extreme',
    labelKey: 'settings.mode.extreme',
    summaryKey: 'settings.mode.extreme.summary',
    stages: stages('extreme'),
    autoRetries: 2,
  },
];

/** The mode awaiting confirmation, or null when there is nothing to confirm. */
export function resolvePendingMode(
  current: DelegationMode,
  requested: DelegationMode | null
): DelegationMode | null {
  return requested && requested !== current ? requested : null;
}
