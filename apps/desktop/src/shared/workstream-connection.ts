import type { UiHostBridge, UiToolResult } from '@rail/ui/bridge/types'
import type { WorkstreamApi } from './types'
import { acquireSharedWatch, releaseSharedWatch } from './watch-registry'

type SnapshotApi = Pick<WorkstreamApi, 'watchProject' | 'onUpdated' | 'callTool'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isProfile(value: unknown): boolean {
  return isRecord(value) && typeof value.provider === 'string' && typeof value.model === 'string' &&
    typeof value.reasoningEffort === 'string'
}

function isRecordList(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isRecord)
}

// Validate the structures the sidebar dereferences before publishing an IPC snapshot.
function usableSnapshot(data: unknown): boolean {
  if (!isRecord(data)) return false
  const { state, profiles, ledger } = data
  if (!isRecord(state) || typeof state.workspaceRoot !== 'string' || !isRecord(state.githubProject)) return false
  if (!isRecord(profiles) || !isProfile(profiles.defaultProfile) || !isRecord(profiles.roleOverrides) ||
      !Object.values(profiles.roleOverrides).every(isProfile)) return false
  if (!isRecord(ledger) || !isRecordList(ledger.history) || !isRecord(data.handoffs)) return false
  if (!Array.isArray(data.waitingTaskIds) || !data.waitingTaskIds.every(id => typeof id === 'string')) return false
  return isRecordList(data.tasks) && isRecordList(data.workers) && isRecordList(data.pendingQuestions) &&
    data.pendingQuestions.every(set => isRecordList(set.questions) &&
      set.questions.every(question => Array.isArray(question.options))) &&
    isRecordList(data.attentionItems) && isRecordList(data.threads) && isRecordList(data.sharedFiles) &&
    isRecordList(data.detectedClis) && (data.knownProjects === undefined || isRecordList(data.knownProjects))
}

/** The renderer has one active project. Keep the IPC lifecycle independent of the DOM. */
export class WorkstreamConnection {
  private static watching?: WorkstreamConnection
  private readonly listeners = new Set<(result: UiToolResult) => void>()
  private unsubscribe?: () => void
  private connection?: Promise<void>
  private revision = 0

  constructor(
    protected readonly workspaceRoot: string,
    private readonly api: SnapshotApi,
    protected readonly workstreamId?: string
  ) {}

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
      if (event.scope !== 'project' || event.workspaceRoot !== this.workspaceRoot || event.workstreamId !== this.workstreamId) return
      // A push during startup must not invalidate the snapshot that settles connect().
      if (starting) changed = true
      else void this.refresh().catch(error => console.error(error))
    })
    WorkstreamConnection.watching = this
    this.unsubscribe = unsubscribe
    const start = async () => {
      await acquireSharedWatch(this.api, this.workspaceRoot, this.workstreamId || undefined)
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
    if (result.isError) throw new Error(result.text || 'Invalid Workstream snapshot')
    this.listeners.forEach(listener => listener(result))
  }

  dispose(): void {
    if (!this.unsubscribe) return
    this.revision++
    this.unsubscribe()
    this.unsubscribe = undefined
    this.connection = undefined
    WorkstreamConnection.watching = undefined
    releaseSharedWatch(this.api, this.workspaceRoot, this.workstreamId || undefined)
  }

  callTool: UiHostBridge['callTool'] = async ({ name, arguments: args }) => {
    const result = await this.api.callTool(this.workspaceRoot, name, args, this.workstreamId)
    // Explicit refreshes and initialization also return snapshots directly to the sidebar.
    if (!result.isError && (name === 'app_get_snapshot' || name === 'app_init_workstream') &&
        !usableSnapshot(result.structuredContent)) {
      return { isError: true, text: 'Invalid Workstream snapshot' }
    }
    return result
  }
}
