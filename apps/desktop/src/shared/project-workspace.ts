import type { WorkstreamBrief } from '@rail/core/brief'
import { normalizeTaskParentIds } from './local-milestones'
import type { WorkerProfileLike } from './project-views'
import { acquireSharedWatch, releaseSharedWatch } from './watch-registry'
import type {
  LocalLedgerRecord,
  LocalProjectData,
  LocalTaskRow,
  LocalThreadPost,
  LocalWorkerProfile,
  RailWorkspace,
  WorkstreamUpdate
} from './types'

export interface ProjectDataToolResult {
  isError?: boolean
  structuredContent?: unknown
}

export interface ProjectDataApi {
  getProjectBrief(root: string, workstreamId?: string): Promise<WorkstreamBrief>
  getLocalProject?(root: string, workstreamId?: string): Promise<LocalProjectData>
  callTool(
    root: string,
    name: string,
    args: Record<string, unknown>,
    workstreamId?: string
  ): Promise<ProjectDataToolResult>
  onUpdated(callback: (event: WorkstreamUpdate) => void): () => void
  watchProject(root: string | null, workstreamId?: string): Promise<void>
}

export type NativeTaskRow = LocalTaskRow

export interface ProjectOverviewData {
  brief: WorkstreamBrief | null
  profile: WorkerProfileLike | null
  local: LocalProjectData
}

export interface ProjectActivityData {
  brief: WorkstreamBrief | null
  tasks: LocalTaskRow[]
  local: LocalProjectData
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function cleanFields(value: unknown): LocalTaskRow['fields'] {
  const record = asRecord(value)
  if (!record) return {}
  const out: LocalTaskRow['fields'] = {}
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
      out[key] = raw
    } else if (Array.isArray(raw) && raw.every((item) => typeof item === 'string')) {
      out[key] = raw as string[]
    }
  }
  return out
}

export function readLocalTaskRow(value: unknown): LocalTaskRow | null {
  const item = asRecord(value)
  if (!item || typeof item.id !== 'string' || typeof item.title !== 'string') return null
  const links = Array.isArray(item.links) ? item.links : []
  return {
    id: item.id,
    title: item.title,
    status: typeof item.status === 'string' ? item.status : 'todo',
    priority: typeof item.priority === 'string' ? item.priority : null,
    parentTaskId: typeof item.parentTaskId === 'string' && item.parentTaskId ? item.parentTaskId : null,
    fields: cleanFields(item.fields),
    notes: typeof item.notes === 'string' ? item.notes : '',
    stage: typeof item.stage === 'string' ? item.stage : null,
    links: links as LocalTaskRow['links'],
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : ''
  }
}

export function emptyLocalProjectData(): LocalProjectData {
  return {
    tasks: [],
    ledger: { progressEstimate: 0, current: '', history: [], updatedAt: '' },
    threads: [],
    profile: null
  }
}

function readLocalProfile(value: unknown): LocalWorkerProfile | null {
  const record = asRecord(value)
  if (!record) return null
  return {
    provider: typeof record.provider === 'string' ? record.provider : null,
    model: typeof record.model === 'string' ? record.model : null,
    reasoningEffort: typeof record.reasoningEffort === 'string' ? record.reasoningEffort : null
  }
}

function readLocalLedger(value: unknown): LocalLedgerRecord {
  const record = asRecord(value)
  if (!record) return emptyLocalProjectData().ledger
  const history = Array.isArray(record.history)
    ? record.history
        .map((entry) => {
          const item = asRecord(entry)
          if (!item || typeof item.ts !== 'string' || typeof item.text !== 'string') return null
          return { ts: item.ts, text: item.text }
        })
        .filter((entry): entry is { ts: string; text: string } => entry !== null)
    : []
  return {
    progressEstimate:
      typeof record.progressEstimate === 'number' && Number.isFinite(record.progressEstimate)
        ? record.progressEstimate
        : 0,
    current: typeof record.current === 'string' ? record.current : '',
    history,
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : ''
  }
}

function readLocalThreads(value: unknown): LocalThreadPost[] {
  if (!Array.isArray(value)) return []
  const out: LocalThreadPost[] = []
  for (const entry of value) {
    const item = asRecord(entry)
    if (!item || typeof item.text !== 'string') continue
    out.push({
      id: typeof item.id === 'string' ? item.id : '',
      threadId: typeof item.threadId === 'string' ? item.threadId : '',
      author: typeof item.author === 'string' ? item.author : 'orchestrator',
      text: item.text,
      taskIds: Array.isArray(item.taskIds)
        ? item.taskIds.filter((id): id is string => typeof id === 'string')
        : [],
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : ''
    })
  }
  return out
}

export function readLocalProjectData(value: unknown): LocalProjectData {
  const record = asRecord(value)
  if (!record) return emptyLocalProjectData()
  return {
    tasks: normalizeTaskParentIds(
      Array.isArray(record.tasks)
        ? record.tasks.map(readLocalTaskRow).filter((task): task is LocalTaskRow => task !== null)
        : []
    ),
    ledger: readLocalLedger(record.ledger),
    threads: readLocalThreads(record.threads),
    profile: readLocalProfile(record.profile)
  }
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
    const row = readLocalTaskRow(item)
    if (row) rows.push(row)
  }
  return normalizeTaskParentIds(rows)
}

function readLocalFromSnapshot(structured: unknown): LocalProjectData {
  if (!structured || typeof structured !== 'object') return emptyLocalProjectData()
  const record = structured as Record<string, unknown>
  return {
    tasks: readNativeTasks(structured),
    ledger: readLocalLedger(record.ledger),
    threads: readLocalThreads(record.threads),
    profile: readLocalProfile(asRecord(record.profiles)?.defaultProfile)
  }
}

async function loadLocalData(
  api: Pick<ProjectDataApi, 'callTool'> & Partial<Pick<ProjectDataApi, 'getLocalProject'>>,
  root: string,
  workstreamId?: string
): Promise<LocalProjectData> {
  if (typeof api.getLocalProject === 'function') {
    try {
      return readLocalProjectData(await api.getLocalProject(root, workstreamId))
    } catch {
      // Fall through to the trimmed snapshot below for older bridges.
    }
  }
  const snapshot = await api.callTool(root, 'app_get_snapshot', {}, workstreamId).catch(() => null)
  return snapshot && !snapshot.isError
    ? readLocalFromSnapshot(snapshot.structuredContent)
    : emptyLocalProjectData()
}

export async function loadLocalProjectData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'> &
    Partial<Pick<ProjectDataApi, 'getLocalProject'>>,
  root: string,
  workstreamId?: string
): Promise<ProjectOverviewData> {
  const [brief, local] = await Promise.all([
    api.getProjectBrief(root, workstreamId).catch(() => null),
    loadLocalData(api, root, workstreamId)
  ])
  return {
    brief,
    profile: local.profile,
    local
  }
}

export async function loadProjectOverviewData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'> &
    Partial<Pick<ProjectDataApi, 'getLocalProject'>>,
  root: string,
  workstreamId?: string
): Promise<ProjectOverviewData> {
  return loadLocalProjectData(api, root, workstreamId)
}

export async function loadProjectActivityData(
  api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'> &
    Partial<Pick<ProjectDataApi, 'getLocalProject'>>,
  root: string,
  workstreamId?: string
): Promise<ProjectActivityData> {
  const overview = await loadLocalProjectData(api, root, workstreamId)
  return {
    brief: overview.brief,
    tasks: overview.local.tasks,
    local: overview.local
  }
}

export function resolveVisibleWorkstreamId(
  workspace: Pick<RailWorkspace, 'workstreams'>,
  workstreamId: string | null | undefined
): string | undefined {
  if (!workstreamId || !Array.isArray(workspace.workstreams)) return undefined
  return workspace.workstreams.some((stream) => stream.id === workstreamId)
    ? workstreamId
    : undefined
}

function acquireProjectWatch(api: ProjectDataApi, root: string, workstreamId?: string): Promise<void> {
  return acquireSharedWatch(api, root, workstreamId)
}

function releaseProjectWatch(api: ProjectDataApi, root: string, workstreamId?: string): void {
  // Coalesce an unmount/remount switch: only release if nobody re-subscribed.
  releaseSharedWatch(api, root, workstreamId, { deferred: true })
}

function subscribeProjectDataInternal<T>(input: {
  api: ProjectDataApi
  root: string
  workstreamId?: string
  load: () => Promise<T>
  onData: (data: T) => void
  onError?: (error: unknown) => void
  onWatchError?: () => void
}): { stop: () => void; refresh: () => void } {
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
  void acquireProjectWatch(api, root, workstreamId)
    .then(() => {
      if (!disposed) void run()
    })
    .catch(() => {
      if (disposed) return
      onWatchError?.()
      void run()
    })
  return {
    refresh: () => {
      if (!disposed) void run()
    },
    stop: () => {
      if (disposed) return
      disposed = true
      request++
      unsubscribe()
      releaseProjectWatch(api, root, workstreamId)
    }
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
  return subscribeProjectDataInternal(input).stop
}

interface SharedProjectListener {
  onData: (data: ProjectOverviewData) => void
  onError?: (error: unknown) => void
  onWatchError?: () => void
}

interface SharedProjectEntry {
  listeners: Set<SharedProjectListener>
  data: ProjectOverviewData | null
  error: unknown
  stop: () => void
  refresh: () => void
}

const sharedProjectRegistries = new WeakMap<ProjectDataApi, Map<string, SharedProjectEntry>>()
const activeSharedProjectEntries = new Set<SharedProjectEntry>()

function sharedProjectMap(api: ProjectDataApi): Map<string, SharedProjectEntry> {
  let map = sharedProjectRegistries.get(api)
  if (!map) {
    map = new Map()
    sharedProjectRegistries.set(api, map)
  }
  return map
}

/**
 * One underlying local project subscription shared by the overview main pane
 * and the properties sidebar. A new subscriber reuses the loaded snapshot or
 * joins the in-flight read instead of triggering its own brief/local read.
 */
export function subscribeSharedProjectData(input: {
  api: ProjectDataApi
  root: string
  workstreamId?: string
  /** Kept for compatibility; project events refresh in place instead of recreating the subscription. */
  revision?: number
  onData: (data: ProjectOverviewData) => void
  onError?: (error: unknown) => void
  onWatchError?: () => void
}): () => void {
  const { api, root, workstreamId, onData, onError, onWatchError } = input
  const map = sharedProjectMap(api)
  const key = `${root}\u0000${workstreamId ?? ''}`
  let entry = map.get(key)
  if (!entry) {
    const listeners = new Set<SharedProjectListener>()
    const created: SharedProjectEntry = {
      listeners,
      data: null,
      error: null,
      stop: () => {},
      refresh: () => {}
    }
    const subscription = subscribeProjectDataInternal({
      api,
      root,
      workstreamId,
      load: () => loadLocalProjectData(api, root, workstreamId),
      onData: (data) => {
        created.data = data
        created.error = null
        for (const listener of [...created.listeners]) listener.onData(data)
      },
      onError: (error) => {
        created.error = error
        for (const listener of [...created.listeners]) listener.onError?.(error)
      },
      onWatchError: () => {
        for (const listener of [...created.listeners]) listener.onWatchError?.()
      }
    })
    created.stop = subscription.stop
    created.refresh = subscription.refresh
    activeSharedProjectEntries.add(created)
    map.set(key, created)
    entry = created
  }
  const listener: SharedProjectListener = { onData, onError, onWatchError }
  entry.listeners.add(listener)
  if (entry.data) listener.onData(entry.data)
  else if (entry.error) listener.onError?.(entry.error)
  const current = entry
  return () => {
    if (!current.listeners.delete(listener)) return
    if (current.listeners.size > 0) return
    const registry = sharedProjectRegistries.get(api)
    if (registry?.get(key) === current) registry.delete(key)
    activeSharedProjectEntries.delete(current)
    current.stop()
  }
}

export function refreshSharedProjectData(): void {
  for (const entry of [...activeSharedProjectEntries]) {
    if (entry.listeners.size > 0) entry.refresh()
  }
}
