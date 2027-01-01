import type { HostPluginStatus } from './host-plugins'
import type {
  DetectedCliInfo, WorkerProfileSelection, WorkerProfilesConfig
} from '@rail/core/types'

export const workerProviders = ['codex', 'droid', 'pi', 'claude'] as const
export type WorkerCliId = typeof workerProviders[number]
export type WorkerModelOption = NonNullable<DetectedCliInfo['modelOptions']>[number]
export type WorkerCli = Pick<DetectedCliInfo,
  'label' | 'available' | 'version' | 'installCommand' | 'docsUrl' | 'installState'
  | 'suggestedModels' | 'modelOptions'
> & { provider: WorkerCliId; updateAvailable?: boolean }

export type WorkerCliState = 'installable' | 'updatable' | 'latest' | 'repair'

export const unifiedStateLabelKeys = {
  installable: 'settings.state.installable',
  updatable: 'settings.state.updatable',
  latest: 'settings.state.latest',
  repair: 'settings.state.repair'
} as const

export function workerCliState(
  cli: Pick<WorkerCli, 'available' | 'installState' | 'updateAvailable'>
): WorkerCliState {
  if (cli.installState === 'error') return 'repair'
  if (!cli.available) return 'installable'
  return cli.updateAvailable ? 'updatable' : 'latest'
}

export function isWorkerCli(id: unknown): id is WorkerCliId {
  return workerProviders.some(provider => provider === id)
}

export function availableWorkerCount(clis: WorkerCli[] | null): number | null {
  return clis?.filter(cli => cli.available).length ?? null
}

export type WorkerRoleKey = 'research' | 'implementation' | 'review' | 'verification'
export const workerRoleKeys: WorkerRoleKey[] = [
  'research', 'implementation', 'review', 'verification'
]

export interface GlobalWorkerProfilePatch {
  defaultProfile?: WorkerProfileSelection
  roleOverrides?: Partial<Record<WorkerRoleKey, WorkerProfileSelection | null>>
}

export interface HostPluginsApi {
  listStatuses(): Promise<HostPluginStatus[]>
  syncHost(id: HostPluginStatus['id']): Promise<HostPluginStatus>
  getGrokBotConnector(): Promise<HostPluginStatus>
}

export interface WorkerClisApi {
  list(): Promise<WorkerCli[]>
  install(provider: WorkerCliId): Promise<WorkerCli[]>
}

export interface WorkerProfilesApi {
  get(): Promise<WorkerProfilesConfig>
  update(patch: GlobalWorkerProfilePatch): Promise<WorkerProfilesConfig>
}

export type GhWebLoginOutcome = 'pending' | 'succeeded' | 'failed' | 'cancelled'

export interface GhWebLoginStartResult {
  started: boolean
  sessionId?: string
  error?: string
}

export interface GhWebLoginStatus {
  status: GhWebLoginOutcome
  exitCode?: number
  error?: string
}

export const channels = {
  list: 'rail:host-plugins:list',
  sync: 'rail:host-plugins:sync',
  grok: 'rail:host-plugins:grok-connector',
  workers: 'rail:worker-clis:list',
  install: 'rail:worker-clis:install',
  profiles: 'rail:worker-profiles:get',
  updateProfiles: 'rail:worker-profiles:update'
} as const

// Shared with the Node contract tests. Only the fixed methods cross contextBridge.
export function settingsApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>): {
  hostPlugins: HostPluginsApi
  workerClis: WorkerClisApi
  workerProfiles: WorkerProfilesApi
} {
  return {
    hostPlugins: {
      listStatuses: () => invoke(channels.list),
      syncHost: id => invoke(channels.sync, id),
      getGrokBotConnector: () => invoke(channels.grok)
    },
    workerClis: {
      list: () => invoke(channels.workers),
      install: provider => invoke(channels.install, provider)
    },
    workerProfiles: {
      get: () => invoke(channels.profiles),
      update: patch => invoke(channels.updateProfiles, patch)
    }
  }
}
