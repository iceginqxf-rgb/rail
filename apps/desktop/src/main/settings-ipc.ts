import {
  existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isRegisteredHost, listRegisteredHosts } from '@rail/core/host-types'
import { createProjectTools } from '@rail/core/app-tools'
import { pluginDataDir } from '@rail/core/data-dir'
import { readGlobalProfiles, updateGlobalProfiles, WorkstreamStore } from '@rail/core/storage'
import type {
  DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProfilesConfig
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
  const dirs = listRegisteredHosts().map(host => {
    if (host.workspaceMode === 'picker') return join(home, '.config', 'harness-workstream', host.id)
    if (host.id === 'claude-code') return join(claudeConfig, 'plugins', 'data', 'harness-workstream')
    return join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream')
  })
  return [...new Set(dirs.map(dir => resolve(dir)))]
}

export function profileDataDirs(): string[] {
  return [...new Set([resolve(pluginDataDir()), ...hostDefaultProfileDataDirs()])]
}

function readStrictProfileObject(file: string): RawProfileObject | null {
  if (!existsSync(file)) return null
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('Failed to read global Worker profiles')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Invalid global Worker profiles')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid global Worker profiles')
  }
  return parsed as RawProfileObject
}

function writeProfileObject(file: string, data: RawProfileObject): void {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  try {
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

export function readWorkerProfiles(): WorkerProfilesConfig {
  const primary = resolve(pluginDataDir())
  // Read once strictly so a corrupt/unreadable file rejects instead of looking empty.
  readStrictProfileObject(join(primary, 'profiles.json'))
  return readGlobalProfiles(primary)
}

export function updateWorkerProfiles(raw: unknown): WorkerProfilesConfig {
  const patch = sanitizeWorkerProfilePatch(raw)
  const primary = resolve(pluginDataDir())
  const dirs = profileDataDirs()
  const existing = new Map<string, RawProfileObject | null>()
  for (const dir of dirs) {
    existing.set(dir, readStrictProfileObject(join(dir, 'profiles.json')))
  }
  const saved = updateGlobalProfiles(primary, patch)
  for (const dir of dirs) {
    if (dir === primary) continue
    const previous = existing.get(dir)
    writeProfileObject(join(dir, 'profiles.json'), {
      ...(previous ?? {}),
      defaultProfile: saved.defaultProfile,
      roleOverrides: saved.roleOverrides,
      updatedAt: saved.updatedAt
    })
  }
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
