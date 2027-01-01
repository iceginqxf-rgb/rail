import {
  existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isRegisteredHost, listRegisteredHosts } from '@rail/core/host-types'
import { createProjectTools } from '@rail/core/app-tools'
import { pluginDataDir } from '@rail/core/data-dir'
import { defaultWorkerProfiles, WorkstreamStore } from '@rail/core/storage'
import type {
  DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProfilesConfig, WorkerProvider
} from '@rail/core/types'
import {
  channels, isWorkerCli, workerProviders, workerRoleKeys,
  type GlobalWorkerProfilePatch, type WorkerCli, type WorkerCliId, type WorkerRoleKey
} from '../shared/settings-api'
import {
  CODEX_SERVICE_TIER_VALUES, WORKER_REASONING_EFFORTS
} from '../shared/worker-profile'
import type { HostPluginManager } from './host-plugins'
import { lookupWorkerUpdate, type WorkerUpdateLookup } from './worker-updates'

export function resolveMonorepoRoot(appPath: string): string | null {
  for (let dir = resolve(appPath); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml')) &&
      existsSync(join(dir, 'packages/hosts/plugin.json'))) return dir
    if (dirname(dir) === dir) return null
  }
}

export function resolveHostsDir(appPath: string, mainDir: string, packaged: boolean): string {
  const bundled = resolve(mainDir, '../workstream/hosts')
  // A packaged app must never pick up a different checkout from its ancestors.
  if (packaged || existsSync(join(bundled, 'plugin.json'))) return bundled
  const root = resolveMonorepoRoot(appPath)
  return root ? join(root, 'packages/hosts') : bundled
}

// CLI tools are global. They need neither an active board nor a project initialization.
export function workerTools(userData: string) {
  return createProjectTools(new WorkstreamStore({
    workspaceRoot: join(userData, 'cli-discovery'), pluginDataDir: userData, createIfMissing: false
  }))
}

type CallTool = (name: string, args: Record<string, unknown>) => Promise<{
  structuredContent?: unknown
  isError?: boolean
}>

async function workers(
  call: CallTool,
  provider?: WorkerCliId,
  lookupUpdate: WorkerUpdateLookup = lookupWorkerUpdate
): Promise<WorkerCli[]> {
  const install = provider !== undefined
  const result = await call(install ? 'app_install_cli' : 'app_detect_clis', install ? { provider } : {})
  const data = result.structuredContent as { clis?: DetectedCliInfo[]; started?: boolean } | undefined
  if (result.isError || !Array.isArray(data?.clis) || (install && !data.started)) {
    throw new Error('Worker CLI action failed')
  }
  const clis = data.clis
  const rows = await Promise.all(workerProviders.map(async (provider): Promise<WorkerCli | null> => {
    const cli = clis.find(item => item.provider === provider && !item.native)
    if (!cli) return null
    // No authentication details or installer logs in settings; model choices are needed
    // to edit the global Worker template with the same options as the host sidebar.
    const {
      label, available, version, installCommand, docsUrl, installState, suggestedModels, modelOptions
    } = cli
    const explicitUpdate = (cli as { updateAvailable?: unknown }).updateAvailable
    let updateAvailable = false
    if (available && installState !== 'installing') {
      if (typeof explicitUpdate === 'boolean') {
        updateAvailable = explicitUpdate
      } else if (version) {
        try {
          updateAvailable = await lookupUpdate(provider, version)
        } catch {
          updateAvailable = false
        }
      }
    }
    return {
      provider, label, available, version, installCommand, docsUrl, installState,
      suggestedModels: suggestedModels ?? [],
      ...(modelOptions ? { modelOptions } : {}),
      updateAvailable
    } satisfies WorkerCli
  }))
  return rows.filter((row): row is WorkerCli => row !== null)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const reasoningEfforts = new Set<string>(WORKER_REASONING_EFFORTS)
const serviceTiers = new Set<string>(CODEX_SERVICE_TIER_VALUES)
const workerProviderValues = new Set<string>(['codex', 'droid', 'pi', 'claude', 'antigravity'])
const delegationModes = new Set<string>(['default', 'balanced', 'extreme'])
const uiLanguagePreferences = new Set<string>([
  'auto', 'en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'de', 'fr', 'es', 'pt-BR', 'ru'
])
// Local marketplace installs expose the plugin as <plugin>@<marketplace>. Claude
// sanitizes that installation ID into the global plugin data directory name.
const claudeMarketplacePluginId = 'harness-workstream@harness-workstream'
const claudePluginDataDirName = (pluginId: string) => pluginId.replace(/[^A-Za-z0-9_-]/g, '-')

function sanitizeWorkerProfileSelection(raw: unknown): WorkerProfileSelection {
  if (!isRecord(raw) || !isWorkerCli(raw.provider)) {
    throw new Error('Invalid worker profile')
  }
  if (typeof raw.model !== 'string' || !raw.model.trim()) {
    throw new Error('Invalid worker model')
  }
  if (typeof raw.reasoningEffort !== 'string' || !reasoningEfforts.has(raw.reasoningEffort)) {
    throw new Error('Invalid reasoning effort')
  }
  let serviceTier: WorkerProfileSelection['serviceTier']
  if (raw.serviceTier !== undefined && raw.serviceTier !== null) {
    if (typeof raw.serviceTier !== 'string' || !serviceTiers.has(raw.serviceTier)) {
      throw new Error('Invalid service tier')
    }
    if (raw.provider === 'codex') {
      serviceTier = raw.serviceTier as WorkerProfileSelection['serviceTier']
    }
  }
  return {
    provider: raw.provider,
    model: raw.model.trim(),
    reasoningEffort: raw.reasoningEffort as ReasoningEffort,
    ...(serviceTier ? { serviceTier } : {})
  }
}

function sanitizeWorkerProfilePatch(raw: unknown): GlobalWorkerProfilePatch {
  if (!isRecord(raw)) throw new Error('Invalid worker profile patch')
  const patch: GlobalWorkerProfilePatch = {}
  if (raw.defaultProfile !== undefined) {
    patch.defaultProfile = sanitizeWorkerProfileSelection(raw.defaultProfile)
  }
  if (raw.roleOverrides !== undefined) {
    if (!isRecord(raw.roleOverrides)) throw new Error('Invalid role overrides')
    const roleOverrides: Partial<Record<WorkerRoleKey, WorkerProfileSelection | null>> = {}
    for (const [role, value] of Object.entries(raw.roleOverrides)) {
      if (!workerRoleKeys.includes(role as WorkerRoleKey)) throw new Error('Invalid worker role')
      roleOverrides[role as WorkerRoleKey] = value === null
        ? null
        : sanitizeWorkerProfileSelection(value)
    }
    patch.roleOverrides = roleOverrides
  }
  if (patch.defaultProfile === undefined && patch.roleOverrides === undefined) {
    throw new Error('Empty worker profile patch')
  }
  return patch
}

type RawProfileObject = Record<string, unknown>

function desktopHome(): string {
  return process.env.HOME || homedir()
}

/** Real pluginDataDir defaults each registered host reads when no env override is present. */
export function hostDefaultProfileDataDirs(
  home = desktopHome(),
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const claudeConfig = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR)
    ? env.CLAUDE_CONFIG_DIR
    : join(home, '.claude')
  const claudeDataRoot = join(claudeConfig, 'plugins', 'data')
  const claudeDirs = [join(claudeDataRoot, claudePluginDataDirName(claudeMarketplacePluginId))]
  if (env.CLAUDE_PLUGIN_DATA && isAbsolute(env.CLAUDE_PLUGIN_DATA)) {
    claudeDirs.push(env.CLAUDE_PLUGIN_DATA)
  }
  try {
    for (const entry of readdirSync(claudeDataRoot, { withFileTypes: true })) {
      if ((entry.isDirectory() || entry.isSymbolicLink()) &&
        /^harness-workstream(?:$|[-@])/.test(entry.name)) {
        claudeDirs.push(join(claudeDataRoot, entry.name))
      }
    }
  } catch { /* The default Claude data directory is still created on sync. */ }
  const dirs: string[] = []
  for (const host of listRegisteredHosts()) {
    if (host.workspaceMode === 'picker') {
      dirs.push(join(home, '.config', 'harness-workstream', host.id))
    } else if (host.id === 'claude-code') {
      dirs.push(...claudeDirs)
    } else {
      dirs.push(join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream'))
    }
  }
  return [...new Set(dirs.map(dir => resolve(dir)))]
}

export function profileDataDirs(): string[] {
  return [...new Set([resolve(pluginDataDir()), ...hostDefaultProfileDataDirs()])]
}

interface ProfileFileSnapshot {
  text: string | null
  raw: RawProfileObject | null
}

function invalidGlobalProfiles(): Error {
  return new Error('Invalid global Worker profiles')
}

function readStrictProfileFile(file: string): ProfileFileSnapshot {
  if (!existsSync(file)) return { text: null, raw: null }
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, raw: null }
    throw new Error('Failed to read global Worker profiles', { cause: error })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw invalidGlobalProfiles()
  }
  if (!isRecord(parsed)) throw invalidGlobalProfiles()
  return { text, raw: parsed }
}

function parseStrictProfileSelection(value: unknown): WorkerProfileSelection {
  if (!isRecord(value) ||
    typeof value.provider !== 'string' ||
    !workerProviderValues.has(value.provider)) {
    throw invalidGlobalProfiles()
  }
  if (typeof value.model !== 'string' || !value.model.trim()) throw invalidGlobalProfiles()
  if (typeof value.reasoningEffort !== 'string' ||
    !reasoningEfforts.has(value.reasoningEffort)) {
    throw invalidGlobalProfiles()
  }
  let serviceTier: WorkerProfileSelection['serviceTier']
  if (value.serviceTier !== undefined) {
    if (typeof value.serviceTier !== 'string' || !serviceTiers.has(value.serviceTier)) {
      throw invalidGlobalProfiles()
    }
    if (value.provider === 'codex') {
      serviceTier = value.serviceTier as WorkerProfileSelection['serviceTier']
    }
  }
  return {
    provider: value.provider as WorkerProvider,
    model: value.model,
    reasoningEffort: value.reasoningEffort as ReasoningEffort,
    ...(serviceTier ? { serviceTier } : {})
  }
}

function parseStrictWorkerProfiles(snapshot: ProfileFileSnapshot): WorkerProfilesConfig {
  const defaults = defaultWorkerProfiles()
  if (!snapshot.raw) return defaults
  const raw = snapshot.raw
  const defaultProfile = raw.defaultProfile === undefined
    ? defaults.defaultProfile
    : parseStrictProfileSelection(raw.defaultProfile)
  const roleOverrides: WorkerProfilesConfig['roleOverrides'] = {}
  if (raw.roleOverrides !== undefined) {
    if (!isRecord(raw.roleOverrides)) throw invalidGlobalProfiles()
    for (const [role, value] of Object.entries(raw.roleOverrides)) {
      if (!workerRoleKeys.includes(role as WorkerRoleKey)) throw invalidGlobalProfiles()
      roleOverrides[role as WorkerRoleKey] = parseStrictProfileSelection(value)
    }
  }
  let autoNotifyOrchestrator = defaults.autoNotifyOrchestrator
  if (raw.autoNotifyOrchestrator !== undefined) {
    if (typeof raw.autoNotifyOrchestrator !== 'boolean') throw invalidGlobalProfiles()
    autoNotifyOrchestrator = raw.autoNotifyOrchestrator
  }
  let delegationMode = defaults.delegationMode ?? 'default'
  if (raw.delegationMode !== undefined) {
    if (typeof raw.delegationMode !== 'string' || !delegationModes.has(raw.delegationMode)) {
      throw invalidGlobalProfiles()
    }
    delegationMode = raw.delegationMode as NonNullable<WorkerProfilesConfig['delegationMode']>
  }
  let uiLanguage = defaults.uiLanguage ?? 'auto'
  if (raw.uiLanguage !== undefined) {
    if (typeof raw.uiLanguage !== 'string' || !uiLanguagePreferences.has(raw.uiLanguage)) {
      throw invalidGlobalProfiles()
    }
    uiLanguage = raw.uiLanguage as NonNullable<WorkerProfilesConfig['uiLanguage']>
  }
  let updatedAt = defaults.updatedAt
  if (raw.updatedAt !== undefined) {
    if (typeof raw.updatedAt !== 'string' || !Number.isFinite(Date.parse(raw.updatedAt))) {
      throw invalidGlobalProfiles()
    }
    updatedAt = raw.updatedAt
  }
  return {
    defaultProfile,
    roleOverrides,
    autoNotifyOrchestrator,
    delegationMode,
    uiLanguage,
    updatedAt
  }
}

interface ProfileWritePlan {
  file: string
  data: RawProfileObject
  previousText: string | null
}

function removeTempFile(file: string): void {
  try { rmSync(file, { force: true }) } catch { /* Best-effort cleanup of staged temp files. */ }
}

function writeProfileTransaction(plans: ProfileWritePlan[]): void {
  const staged: Array<{ plan: ProfileWritePlan; temp: string }> = []
  const stamp = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`
  try {
    plans.forEach((plan, index) => {
      const temp = `${plan.file}.${stamp}.${index}.tmp`
      staged.push({ plan, temp })
      mkdirSync(dirname(plan.file), { recursive: true })
      writeFileSync(temp, JSON.stringify(plan.data, null, 2) + '\n', 'utf8')
    })
  } catch (error) {
    for (const item of staged) removeTempFile(item.temp)
    throw error
  }
  const committed: Array<{ plan: ProfileWritePlan; temp: string }> = []
  try {
    for (const item of staged) {
      renameSync(item.temp, item.plan.file)
      committed.push(item)
    }
  } catch (error) {
    for (const item of committed.reverse()) {
      try {
        if (item.plan.previousText === null) {
          rmSync(item.plan.file, { force: true })
        } else {
          writeFileSync(item.plan.file, item.plan.previousText, 'utf8')
        }
      } catch { /* Continue restoring the remaining targets. */ }
    }
    for (const item of staged) {
      if (!committed.includes(item)) removeTempFile(item.temp)
    }
    throw error
  }
}

export function readWorkerProfiles(): WorkerProfilesConfig {
  const primary = resolve(pluginDataDir())
  // Read the primary template exactly once so unreadable or malformed data never
  // falls back to defaults or a second read.
  const snapshot = readStrictProfileFile(join(primary, 'profiles.json'))
  return parseStrictWorkerProfiles(snapshot)
}

export function updateWorkerProfiles(raw: unknown): WorkerProfilesConfig {
  const patch = sanitizeWorkerProfilePatch(raw)
  const primary = resolve(pluginDataDir())
  const dirs = profileDataDirs()
  // Validate every target from one strict read before any file is written.
  const loaded = dirs.map(dir => {
    const file = join(dir, 'profiles.json')
    const snapshot = readStrictProfileFile(file)
    const parsed = parseStrictWorkerProfiles(snapshot)
    return { dir, file, snapshot, parsed }
  })
  const primaryEntry = loaded.find(entry => entry.dir === primary) ?? loaded[0]
  if (!primaryEntry) throw new Error('No global Worker profile directory')
  const current = primaryEntry.parsed
  const defaultProfile = patch.defaultProfile ?? current.defaultProfile
  const roleOverrides = { ...current.roleOverrides }
  for (const [role, selection] of Object.entries(patch.roleOverrides ?? {})) {
    const key = role as WorkerRoleKey
    if (selection === null) delete roleOverrides[key]
    else if (selection) roleOverrides[key] = selection
  }
  const updatedAt = new Date().toISOString()
  const primaryRaw: RawProfileObject = {
    ...(primaryEntry.snapshot.raw ?? {}),
    defaultProfile,
    roleOverrides,
    autoNotifyOrchestrator: current.autoNotifyOrchestrator,
    delegationMode: current.delegationMode ?? 'default',
    updatedAt
  }
  const saved = parseStrictWorkerProfiles({ text: null, raw: primaryRaw })
  const plans: ProfileWritePlan[] = loaded.map(entry => ({
    file: entry.file,
    previousText: entry.snapshot.text,
    data: entry.dir === primaryEntry.dir
      ? primaryRaw
      : {
          ...(entry.snapshot.raw ?? {}),
          defaultProfile: saved.defaultProfile,
          roleOverrides: saved.roleOverrides,
          updatedAt: saved.updatedAt
        }
  }))
  writeProfileTransaction(plans)
  return saved
}

export function settingsHandlers(
  manager: () => Pick<HostPluginManager, 'list' | 'probe' | 'sync'>,
  call: CallTool,
  lookupUpdate: WorkerUpdateLookup = lookupWorkerUpdate
) {
  let syncing = false
  return {
    [channels.list]: () => manager().list(),
    [channels.grok]: () => manager().probe('grok-bot'),
    [channels.sync]: async (id: unknown) => {
      if (!isRegisteredHost(id)) throw new Error('Unknown host')
      if (syncing) throw new Error('Host plugin sync in progress')
      syncing = true
      try {
        return await manager().sync(id)
      } finally {
        syncing = false
      }
    },
    [channels.workers]: () => workers(call, undefined, lookupUpdate),
    [channels.install]: async (id: unknown) => {
      if (!isWorkerCli(id)) throw new Error('Invalid worker CLI')
      return workers(call, id, lookupUpdate)
    },
    [channels.profiles]: () => readWorkerProfiles(),
    [channels.updateProfiles]: (patch: unknown) => updateWorkerProfiles(patch)
  }
}
