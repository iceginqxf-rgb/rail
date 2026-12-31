import type { HostPluginStatus } from './host-plugins'
import type { DetectedCliInfo } from '@rail/core/types'

export const workerProviders = ['codex', 'droid', 'pi', 'claude'] as const
export type WorkerCliId = typeof workerProviders[number]
export type WorkerCli = Pick<DetectedCliInfo,
  'label' | 'path' | 'available' | 'version' | 'installCommand' | 'docsUrl' | 'installState'
> & { provider: WorkerCliId }

export function isWorkerCli(id: unknown): id is WorkerCliId {
  return workerProviders.some(provider => provider === id)
}

export function availableWorkerCount(clis: WorkerCli[] | null): number | null {
  return clis?.filter(cli => cli.available).length ?? null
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

export const channels = {
  list: 'rail:host-plugins:list',
  sync: 'rail:host-plugins:sync',
  grok: 'rail:host-plugins:grok-connector',
  workers: 'rail:worker-clis:list',
  install: 'rail:worker-clis:install'
} as const

// Shared with the Node contract tests. Only the fixed methods cross contextBridge.
export function settingsApi(invoke: <T>(channel: string, ...args: unknown[]) => Promise<T>): {
  hostPlugins: HostPluginsApi
  workerClis: WorkerClisApi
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
    }
  }
}
