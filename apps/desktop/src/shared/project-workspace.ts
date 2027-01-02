import type { WorkstreamBrief } from '@rail/core/brief'
import type { WorkerProfileLike } from './project-views'
import type { WorkstreamUpdate } from './types'

export interface ProjectDataToolResult {
  isError?: boolean
  structuredContent?: unknown
}

export interface ProjectDataApi {
  getProjectBrief(root: string, workstreamId?: string): Promise<WorkstreamBrief>
  callTool(
    root: string,
    name: string,
    args: Record<string, unknown>,
    workstreamId?: string
  ): Promise<ProjectDataToolResult>
  onUpdated(callback: (event: WorkstreamUpdate) => void): () => void
  watchProject(root: string | null, workstreamId?: string): Promise<void>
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
  const rows: NativeTaskRow[] = []
  for (const item of tasks) {
    if (!item || typeof item !== 'object') continue
    const value = item as Record<string, unknown>
    if (typeof value.id !== 'string' || typeof value.title !== 'string') continue
    rows.push({
      id: value.id,
      title: value.title,
      status: typeof value.status === 'string' ? value.status : 'todo',
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : ''
    })
  }
  return rows
}

export async function loadProjectOverviewData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'>,
  root: string,
  workstreamId?: string
): Promise<ProjectOverviewData> {
  const [brief, snapshot] = await Promise.all([
    api.getProjectBrief(root, workstreamId).catch(() => null),
    api.callTool(root, 'app_get_snapshot', {}, workstreamId).catch(() => null)
  ])
  return {
    brief,
    profile: snapshot && !snapshot.isError ? readDefaultProfile(snapshot.structuredContent) : null
  }
}

export async function loadProjectActivityData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'>,
  root: string,
  workstreamId?: string
): Promise<ProjectActivityData> {
  const [brief, snapshot] = await Promise.all([
    api.getProjectBrief(root, workstreamId).catch(() => null),
    api.callTool(root, 'app_get_snapshot', {}, workstreamId).catch(() => null)
  ])
  return {
    brief,
    tasks: snapshot && !snapshot.isError ? readNativeTasks(snapshot.structuredContent) : []
  }
}

export function subscribeProjectData<T>(input: {
  api: ProjectDataApi
  root: string
  workstreamId?: string
  load: () => Promise<T>
  onData: (data: T) => void
  onError?: (error: unknown) => void
  onWatchError?: () => void
}): () => void {
  const { api, root, workstreamId, load, onData, onError, onWatchError } = input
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
    if (event.scope === 'project' && event.workspaceRoot === root && event.workstreamId === workstreamId) {
      void run()
    }
  })
  void api
    .watchProject(root, workstreamId)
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
