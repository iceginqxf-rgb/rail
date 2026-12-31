import type { UiHostBridge, UiToolResult } from '@rail/ui/bridge/types'
import type { WorkstreamApi } from './types'

type SnapshotApi = Pick<WorkstreamApi, 'watchProject' | 'onUpdated' | 'callTool'>

/** The renderer has one active project. Keep the IPC lifecycle independent of the DOM. */
export class WorkstreamConnection {
  private static watching?: WorkstreamConnection
  private readonly listeners = new Set<(result: UiToolResult) => void>()
  private unsubscribe?: () => void
  private connection?: Promise<void>
  private revision = 0

  constructor(protected readonly workspaceRoot: string, private readonly api: SnapshotApi) {}

  onToolResult: UiHostBridge['onToolResult'] = (listener) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size) this.dispose()
    }
  }

  async connect(): Promise<void> {
    if (this.connection) return this.connection
    WorkstreamConnection.watching?.dispose()
    let starting = true
    let changed = false
    const unsubscribe = this.api.onUpdated(event => {
      if (event.scope !== 'project' || event.workspaceRoot !== this.workspaceRoot) return
      // A push during startup must not invalidate the snapshot that settles connect().
      if (starting) changed = true
      else void this.refresh().catch(error => console.error(error))
    })
    WorkstreamConnection.watching = this
    this.unsubscribe = unsubscribe
    const start = async () => {
      await this.api.watchProject(this.workspaceRoot)
      if (this.unsubscribe !== unsubscribe) return
      await this.refresh()
      starting = false
      if (changed && this.unsubscribe === unsubscribe) void this.refresh().catch(error => console.error(error))
    }
    this.connection = start().catch(error => {
      if (this.unsubscribe === unsubscribe) this.dispose()
      throw error
    })
    return this.connection
  }

  private async refresh(): Promise<void> {
    const revision = ++this.revision
    const result = await this.callTool({ name: 'app_get_snapshot', arguments: {} })
    if (revision !== this.revision) return
    const snapshot = result.structuredContent
    if (result.isError || !snapshot?.state || !Array.isArray(snapshot.tasks) || !Array.isArray(snapshot.workers)) {
      throw new Error(result.text || 'Invalid Workstream snapshot')
    }
    this.listeners.forEach(listener => listener(result))
  }

  dispose(): void {
    if (!this.unsubscribe) return
    this.revision++
    this.unsubscribe()
    this.unsubscribe = undefined
    this.connection = undefined
    WorkstreamConnection.watching = undefined
    void this.api.watchProject(null).catch(error => console.error(error))
  }

  callTool: UiHostBridge['callTool'] = ({ name, arguments: args }) =>
    this.api.callTool(this.workspaceRoot, name, args)
}
