import { CODEX_SERVICE_TIERS, serviceTierFields, supportsServiceTier } from '@rail/core/service-tier'
import type {
  CodexServiceTier, ReasoningEffort, WorkerProfileSelection, WorkerProfilesConfig
} from '@rail/core/types'
import {
  workerProviders,
  type GlobalWorkerProfilePatch,
  type WorkerCli,
  type WorkerCliId,
  type WorkerRoleKey
} from './settings-api'

export const WORKER_REASONING_EFFORTS: ReasoningEffort[] = [
  'none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'
]

export const CODEX_SERVICE_TIER_VALUES = CODEX_SERVICE_TIERS
export { supportsServiceTier }

const DEFAULT_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh']

const PROVIDER_EFFORT_LADDER: Record<WorkerCliId, string[]> = {
  codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
  droid: ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  claude: ['low', 'medium', 'high']
}

function clampEffortToLadder(effort: string, ladder: string[]): string {
  if (ladder.includes(effort)) return effort
  const all = WORKER_REASONING_EFFORTS as string[]
  const idx = all.indexOf(effort)
  if (idx < 0) return ladder[ladder.length - 1] || effort
  for (let i = idx; i >= 0; i--) {
    if (ladder.includes(all[i])) return all[i]
  }
  return ladder[ladder.length - 1]
}

export interface EffortChoice {
  value: ReasoningEffort
  label: string
}

export function resolveEffortChoices(
  cli: WorkerCli | undefined,
  model: string
): { options: EffortChoice[]; defaultEffort: ReasoningEffort } {
  const ladder = (cli && PROVIDER_EFFORT_LADDER[cli.provider]) || DEFAULT_EFFORTS
  const opt = cli?.modelOptions?.find(item => item.id === model)
  const fallback = ladder.includes('high') ? 'high' : (ladder[ladder.length - 1] || 'high')
  if (!opt) {
    return {
      options: ladder.map(level => ({ value: level as ReasoningEffort, label: level })),
      defaultEffort: fallback as ReasoningEffort
    }
  }
  const raw =
    opt.supportedReasoningEfforts && opt.supportedReasoningEfforts.length > 0
      ? opt.supportedReasoningEfforts
      : ladder
  const supported = raw.filter(level => ladder.includes(level))
  const levels = supported.length > 0 ? supported : ladder
  const desired = opt.defaultReasoningEffort || fallback
  const defaultEffort = levels.includes(desired) ? desired : clampEffortToLadder(desired, levels)
  return {
    options: levels.map(level => ({ value: level as ReasoningEffort, label: level })),
    defaultEffort: (levels.includes(defaultEffort) ? defaultEffort : levels[levels.length - 1]) as ReasoningEffort
  }
}

export function firstModel(cli: WorkerCli | undefined): string | undefined {
  return cli?.modelOptions?.[0]?.id ?? cli?.suggestedModels?.[0]
}

export function workerModelIds(cli: WorkerCli | undefined): string[] {
  const ids = [
    ...(cli?.modelOptions ?? []).map(option => option.id),
    ...(cli?.suggestedModels ?? [])
  ]
  return [...new Set(ids.filter(id => typeof id === 'string' && id.trim().length > 0))]
}

/**
 * Desktop providers treat the model as a literal argument. `inherit` is only valid
 * when the detected CLI explicitly advertises it, never as a placeholder before
 * CLI detection finishes.
 */
export function resolveWorkerModel(
  cli: WorkerCli | undefined,
  model: string
): { model: string; resolved: boolean } {
  const trimmed = typeof model === 'string' ? model.trim() : ''
  if (trimmed && trimmed !== 'inherit') return { model: trimmed, resolved: true }
  if (trimmed === 'inherit' && workerModelIds(cli).includes('inherit')) {
    return { model: 'inherit', resolved: true }
  }
  const fallback = firstModel(cli)
  if (fallback) return { model: fallback, resolved: true }
  return { model: trimmed || 'inherit', resolved: false }
}

export function resolveWorkerEffort(
  cli: WorkerCli | undefined,
  model: string,
  effort: ReasoningEffort
): ReasoningEffort {
  const choices = resolveEffortChoices(cli, model)
  return choices.options.some(option => option.value === effort)
    ? effort
    : choices.defaultEffort
}

export function buildWorkerModelOptions(
  cli: WorkerCli | undefined,
  model: string
): Array<{ value: string; label: string; sublabel?: string }> {
  const raw =
    cli?.modelOptions && cli.modelOptions.length > 0
      ? cli.modelOptions
      : (cli?.suggestedModels ?? []).map(id => ({ id, label: id }))
  const mapped = raw.map(item => ({
    value: item.id,
    label: item.label,
    sublabel: item.label !== item.id ? item.id : undefined
  }))
  if (model && !mapped.some(item => item.value === model)) {
    return [{ value: model, label: model }, ...mapped]
  }
  return mapped
}

export function normalizeDesktopProvider(
  provider: string,
  clis: WorkerCli[] | null
): WorkerCliId {
  if (workerProviders.includes(provider as WorkerCliId)) return provider as WorkerCliId
  const ready = clis?.find(cli => cli.available)?.provider
  if (ready) return ready
  return clis?.[0]?.provider ?? 'codex'
}

export function normalizeServiceTier(
  provider: string,
  serviceTier: CodexServiceTier | undefined
): CodexServiceTier | undefined {
  return supportsServiceTier(provider) && serviceTier ? serviceTier : undefined
}

function cleanSelection(selection: WorkerProfileSelection): WorkerProfileSelection {
  return {
    provider: selection.provider,
    model: selection.model.trim() || 'inherit',
    reasoningEffort: selection.reasoningEffort,
    ...serviceTierFields(selection.provider, selection.serviceTier)
  }
}

export function buildGlobalWorkerProfilePatch(
  profile: WorkerProfileSelection,
  roleOverrides: Partial<Record<WorkerRoleKey, WorkerProfileSelection | null>>
): GlobalWorkerProfilePatch {
  const roles: GlobalWorkerProfilePatch['roleOverrides'] = {}
  for (const role of ['research', 'implementation', 'review', 'verification'] as WorkerRoleKey[]) {
    if (!(role in roleOverrides)) continue
    const selection = roleOverrides[role]
    roles[role] = selection ? cleanSelection(selection) : null
  }
  return {
    defaultProfile: cleanSelection(profile),
    ...(Object.keys(roles).length > 0 ? { roleOverrides: roles } : {})
  }
}

export function profileFromConfig(config: WorkerProfilesConfig): WorkerProfileSelection {
  return config.defaultProfile
}
