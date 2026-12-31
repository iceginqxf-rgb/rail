import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isRegisteredHost } from '@rail/core/host-types'
import { createProjectTools } from '@rail/core/app-tools'
import { WorkstreamStore } from '@rail/core/storage'
import type { DetectedCliInfo } from '@rail/core/types'
import { channels, isWorkerCli, workerProviders, type WorkerCli, type WorkerCliId } from '../shared/settings-api'
import type { HostPluginManager } from './host-plugins'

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

async function workers(call: CallTool, provider?: WorkerCliId): Promise<WorkerCli[]> {
  const install = provider !== undefined
  const result = await call(install ? 'app_install_cli' : 'app_detect_clis', install ? { provider } : {})
  const data = result.structuredContent as { clis?: DetectedCliInfo[]; started?: boolean } | undefined
  if (result.isError || !Array.isArray(data?.clis) || (install && !data.started)) {
    throw new Error('Worker CLI action failed')
  }
  const clis = data.clis
  return workerProviders.flatMap(provider => {
    const cli = clis.find(item => item.provider === provider && !item.native)
    if (!cli) return []
    // No authentication details, installer logs or model lists in settings.
    const { label, path, available, version, installCommand, docsUrl, installState } = cli
    return [{ provider, label, path, available, version, installCommand, docsUrl, installState }]
  })
}

export function settingsHandlers(manager: () => Pick<HostPluginManager, 'list' | 'probe' | 'sync'>, call: CallTool) {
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
    [channels.workers]: () => workers(call),
    [channels.install]: async (id: unknown) => {
      if (!isWorkerCli(id)) throw new Error('Invalid worker CLI')
      return workers(call, id)
    }
  }
}
