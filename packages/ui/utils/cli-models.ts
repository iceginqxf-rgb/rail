/** Model and reasoning-effort choices per CLI, shared by both sidebars. */
import { CODEX_SERVICE_TIERS, serviceTierFields, supportsServiceTier } from '../../core/server/service-tier';
import type { Translate } from '../i18n/translate';
import type { DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProvider } from '../types';
import { WORKER_ROLES, type CanonicalWorkerRole } from './worker-roles';

export { supportsServiceTier };

export function serviceTierOptions(t: Translate) {
  return [
    { value: 'inherit', label: t('settings.serviceTier.inherit') },
    ...CODEX_SERVICE_TIERS.map(value => ({ value, label: t(`settings.serviceTier.${value}`) })),
  ];
}

export function selectedServiceTier(value: string) {
  return CODEX_SERVICE_TIERS.find(tier => tier === value);
}

export function workerProfilePatch(
  profile: WorkerProfileSelection,
  roles: Partial<Record<CanonicalWorkerRole, WorkerProfileSelection>>
) {
  const clean = ({ provider, model, reasoningEffort, serviceTier }: WorkerProfileSelection) => ({
    provider, model: model.trim() || 'inherit', reasoningEffort, ...serviceTierFields(provider, serviceTier),
  });
  const roleOverrides: Partial<Record<CanonicalWorkerRole, WorkerProfileSelection | null>> = {};
  for (const role of WORKER_ROLES) roleOverrides[role] = roles[role] ? clean(roles[role]) : null;
  return { defaultProfile: clean(profile), roleOverrides };
}

const EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh'];

/**
 * Reasoning efforts each CLI family understands, in ascending strength. Used
 * to project a rich per-model effort ladder (e.g. `xhigh`/`max`/`ultra`) onto
 * the levels the selected CLI can actually consume.
 */
const PROVIDER_EFFORT_LADDER: Record<WorkerProvider, string[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  droid: ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  claude: ['low', 'medium', 'high'],
  antigravity: ['low', 'medium', 'high', 'xhigh', 'max'],
};

function clampEffortToLadder(effort: string, ladder: string[]): string {
  if (ladder.includes(effort)) return effort;
  const all = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
  const idx = all.indexOf(effort);
  if (idx < 0) return ladder[ladder.length - 1] || effort;
  // Nearest lower rung the provider supports, otherwise its strongest.
  for (let i = idx; i >= 0; i--) {
    if (ladder.includes(all[i])) return all[i];
  }
  return ladder[ladder.length - 1];
}

export interface EffortChoice {
  value: string;
  label: string;
}

export function resolveEffortChoices(
  cli: DetectedCliInfo | undefined,
  model: string
): { options: EffortChoice[]; defaultEffort: string } {
  const ladder = (cli && PROVIDER_EFFORT_LADDER[cli.provider]) || EFFORTS;
  const opt = cli?.modelOptions?.find((m) => m.id === model);
  const fallback = ladder.includes('high') ? 'high' : ladder[ladder.length - 1] || 'high';
  if (!opt) {
    return {
      options: ladder.map((lvl) => ({ value: lvl, label: lvl })),
      defaultEffort: fallback,
    };
  }
  const raw =
    opt.supportedReasoningEfforts && opt.supportedReasoningEfforts.length > 0
      ? opt.supportedReasoningEfforts
      : ladder;
  const supported = raw.filter((lvl) => ladder.includes(lvl));
  const levels = supported.length > 0 ? supported : ladder;
  const desired = opt.defaultReasoningEffort || fallback;
  const defaultEffort = levels.includes(desired) ? desired : clampEffortToLadder(desired, levels);
  return {
    options: levels.map((lvl) => ({ value: lvl, label: lvl })),
    defaultEffort: levels.includes(defaultEffort) ? defaultEffort : levels[levels.length - 1],
  };
}

export function firstModel(cli: DetectedCliInfo | undefined): string | undefined {
  return cli?.modelOptions?.[0]?.id ?? cli?.suggestedModels[0];
}

export function buildModelOptions(cli: DetectedCliInfo | undefined, model: string) {
  const raw =
    cli?.modelOptions && cli.modelOptions.length > 0
      ? cli.modelOptions
      : (cli?.suggestedModels || []).map((id) => ({ id, label: id }));
  const mapped = raw.map((m) => ({
    value: m.id,
    label: m.label,
    sublabel: m.label !== m.id ? m.id : undefined,
  }));
  if (model && !mapped.some((m) => m.value === model)) {
    return [{ value: model, label: model }, ...mapped];
  }
  return mapped;
}

// Mirrors the server-side pickBestAvailableProfile ordering.
const CLI_PRIORITY: WorkerProvider[] = ['droid', 'codex', 'claude', 'pi', 'antigravity'];

/** The best ready CLI to fall back to when the selected one is missing. */
export function bestAvailableCli(clis: DetectedCliInfo[]): DetectedCliInfo | null {
  const ready = CLI_PRIORITY.flatMap((provider) => clis.filter((c) => c.provider === provider && c.available));
  // The host's own subagents are always there, so they come last.
  return ready.find((c) => !c.native) ?? ready[0] ?? null;
}
