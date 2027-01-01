import type { WorkstreamBrief } from '@rail/core/brief'
import type { WorkerProfileLike } from './project-views'
import type { WorkstreamUpdate } from './types'

export interface ProjectDataToolResult {
  isError?: boolean
  structuredContent?: unknown
}

export interface ProjectDataApi {
  getProjectBrief(root: string, boardId?: string): Promise<WorkstreamBrief>
  callTool(
    root: string,
    name: string,
    args: Record<string, unknown>,
    boardId?: string
  ): Promise<ProjectDataToolResult>
  onUpdated(callback: (event: WorkstreamUpdate) => void): () => void
  watchProject(root: string | null, boardId?: string): Promise<void>
}

export interface NativeTaskRow {
  id: string
  title: string
  status: string
  updatedAt: string
}

export interface ProjectOverviewData {
  brief: WorkstreamBrief | null
  profile: WorkerProfileLike | null
  autoSyncOnTaskUpdate: boolean | null
}

function readAutoSyncOnTaskUpdate(structured: unknown): boolean | null {
  if (!structured || typeof structured !== 'object') return null
  const state = (structured as { state?: unknown }).state
  if (!state || typeof state !== 'object') return null
  const githubProject = (state as { githubProject?: unknown }).githubProject
  if (!githubProject || typeof githubProject !== 'object') return null
  const value = (githubProject as { autoSyncOnTaskUpdate?: unknown }).autoSyncOnTaskUpdate
  return typeof value === 'boolean' ? value : null
}

export interface ProjectActivityData {
  brief: WorkstreamBrief | null
  tasks: NativeTaskRow[]
}

export function readDefaultProfile(structured: unknown): WorkerProfileLike | null {
  if (!structured || typeof structured !== 'object') return null
  const profiles = (structured as { profiles?: unknown }).profiles
  if (!profiles || typeof profiles !== 'object') return null
  const profile = (profiles as { defaultProfile?: unknown }).defaultProfile
  if (!profile || typeof profile !== 'object') return null
  const value = profile as Record<string, unknown>
  return {
    provider: typeof value.provider === 'string' ? value.provider : null,
    model: typeof value.model === 'string' ? value.model : null,
    reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : null
  }
}

export function readNativeTasks(structured: unknown): NativeTaskRow[] {
  if (!structured || typeof structured !== 'object') return []
  const tasks = (structured as { tasks?: unknown }).tasks
  if (!Array.isArray(tasks)) return []
  const optionLabels = new Map<string, string>()
  const state = (structured as { state?: unknown }).state
  const githubProject =
    state && typeof state === 'object'
      ? (state as { githubProject?: unknown }).githubProject
      : null
  if (githubProject && typeof githubProject === 'object') {
    const config = githubProject as Record<string, unknown>
    if (Array.isArray(config.statusColumns)) {
      for (const column of config.statusColumns) {
        if (!column || typeof column !== 'object') continue
        const id = (column as { id?: unknown }).id
        const name = (column as { name?: unknown }).name
        if (typeof id === 'string' && typeof name === 'string' && id && name) {
          optionLabels.set(id, name)
        }
      }
    }
    if (config.statusOptions && typeof config.statusOptions === 'object') {
      for (const [name, id] of Object.entries(config.statusOptions as Record<string, unknown>)) {
        if (typeof id === 'string' && id && name) optionLabels.set(id, name)
      }
    }
  }
  const rows: NativeTaskRow[] = []
  for (const item of tasks) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (typeof value.id !== 'string' || typeof value.title !== 'string') continue
    const rawStatus = typeof value.status === 'string' ? value.status : 'todo'
    let status = rawStatus
    if (rawStatus.toLowerCase().startsWith('gh:')) {
      const separator = rawStatus.indexOf(':', 3)
      if (separator >= 0) {
        try {
          const optionId = decodeURIComponent(rawStatus.slice(separator + 1))
          status = optionLabels.get(optionId) ?? rawStatus
        } catch {
          status = rawStatus
        }
      }
    }
    rows.push({
      id: value.id,
      title: value.title,
      status,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : ''
    })
  }
  return rows
}

export async function loadProjectOverviewData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'>,
  root: string,
  boardId?: string
): Promise<ProjectOverviewData> {
  const [brief, snapshot] = await Promise.all([
    api.getProjectBrief(root, boardId).catch(() => null),
    api.callTool(root, 'app_get_snapshot', {}, boardId).catch(() => null)
  ])
  return {
    brief,
    profile: snapshot && !snapshot.isError ? readDefaultProfile(snapshot.structuredContent) : null,
    autoSyncOnTaskUpdate:
      snapshot && !snapshot.isError
        ? readAutoSyncOnTaskUpdate(snapshot.structuredContent)
        : null
  }
}

export async function loadProjectActivityData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'>,
  root: string,
  boardId?: string
): Promise<ProjectActivityData> {
  const [brief, snapshot] = await Promise.all([
    api.getProjectBrief(root, boardId).catch(() => null),
    api.callTool(root, 'app_get_snapshot', {}, boardId).catch(() => null)
  ])
  return {
    brief,
    tasks: snapshot && !snapshot.isError ? readNativeTasks(snapshot.structuredContent) : []
  }
}

export function subscribeProjectData<T>(input: {
  api: ProjectDataApi
  root: string
  boardId?: string
  load: () => Promise<T>
  onData: (data: T) => void
  onError?: (error: unknown) => void
  onWatchError?: () => void
}): () => void {
  const { api, root, boardId, load, onData, onError, onWatchError } = input
  let disposed = false
  let request = 0
  const run = async (): Promise<void> => {
    const id = ++request
    try {
      const data = await load()
      if (!disposed && id === request) onData(data)
    } catch (error) {
      if (!disposed && id === request) onError?.(error)
    }
  }
  const unsubscribe = api.onUpdated((event) => {
    if (event.scope === 'project' && event.workspaceRoot === root && event.boardId === boardId) {
      void run()
    }
  })
  void api
    .watchProject(root, boardId)
    .then(() => {
      if (!disposed) void run()
    })
    .catch(() => {
      if (disposed) return
      onWatchError?.()
      void run()
    })
  return () => {
    disposed = true
    request++
    unsubscribe()
    void api.watchProject(null).catch(() => {})
  }
}
