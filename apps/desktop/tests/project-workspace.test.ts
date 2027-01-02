import { createFallbackSnapshot } from '@rail/ui/utils/fallback-snapshot'
import { describe, expect, it, vi } from 'vitest'
import {
  loadLocalProjectData,
  loadProjectOverviewData,
  readLocalProjectData,
  readNativeTasks,
  resolveVisibleWorkstreamId,
  subscribeProjectData,
  subscribeSharedProjectData,
  type ProjectDataApi
} from '../src/shared/project-workspace'
import type { LocalProjectData, WorkstreamUpdate } from '../src/shared/types'
import { WorkstreamConnection } from '../src/shared/workstream-connection'

const root = '/workspace'

function localProject(): LocalProjectData {
  return {
    tasks: [{
      id: 'TASK-1',
      title: 'Local task',
      status: 'in_progress',
      priority: 'High',
      parentTaskId: null,
      fields: { milestone: true },
      notes: 'Notes',
      stage: null,
      links: [],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z'
    }],
    ledger: {
      progressEstimate: 40,
      current: 'Working locally',
      history: [{ ts: '2026-01-02T00:00:00.000Z', text: 'Started' }],
      updatedAt: '2026-01-02T00:00:00.000Z'
    },
    threads: [{
      id: 't1',
      threadId: 'main',
      author: 'orchestrator',
      text: 'Local update',
      taskIds: ['TASK-1'],
      createdAt: '2026-01-02T01:00:00.000Z'
    }],
    profile: { provider: 'codex', model: 'gpt-5', reasoningEffort: 'medium' }
  }
}

function createApi(overrides: Partial<ProjectDataApi> = {}) {
  const listeners = new Set<(event: WorkstreamUpdate) => void>()
  const watchProject = vi.fn(async (_root: string | null, _workstreamId?: string) => {})
  const callTool = vi.fn<ProjectDataApi['callTool']>().mockResolvedValue({ isError: false, structuredContent: {} })
  const api: ProjectDataApi = {
    getProjectBrief: vi.fn(async () => null) as unknown as ProjectDataApi['getProjectBrief'],
    getLocalProject: vi.fn(async () => localProject()),
    callTool,
    onUpdated: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
    watchProject,
    ...overrides
  }
  return { api, watchProject, callTool, listeners }
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await tick()
}

describe('local project workspace data', () => {
  it('reads full local tasks, ledger, threads and profile without app_get_snapshot', async () => {
    const { api, callTool } = createApi()
    const data = await loadProjectOverviewData(api, root, 'ws_default')
    expect(callTool).not.toHaveBeenCalled()
    expect(data.local.tasks[0]).toMatchObject({
      id: 'TASK-1',
      parentTaskId: null,
      fields: { milestone: true },
      notes: 'Notes'
    })
    expect(data.local.ledger.current).toBe('Working locally')
    expect(data.local.threads[0].text).toBe('Local update')
    expect(data.profile).toEqual({ provider: 'codex', model: 'gpt-5', reasoningEffort: 'medium' })
  })

  it('falls back to the trimmed snapshot when getLocalProject fails', async () => {
    const api = createApi({
      getLocalProject: vi.fn(async () => {
        throw new Error('unsupported')
      }),
      callTool: vi.fn(async () => ({
        isError: false,
        structuredContent: {
          tasks: [{ id: 'TASK-2', title: 'Snapshot task', status: 'todo' }],
          ledger: { progressEstimate: 10, current: 'snap', history: [], updatedAt: '' },
          threads: [],
          profiles: { defaultProfile: { provider: 'droid', model: 'm', reasoningEffort: 'low' } }
        }
      }))
    }).api
    const data = await loadLocalProjectData(api, root, 'ws_default')
    expect(data.local.tasks[0].id).toBe('TASK-2')
    expect(data.profile?.provider).toBe('droid')
  })

  it('sanitizes malformed local payloads safely', () => {
    const parsed = readLocalProjectData({
      tasks: [{ id: 'TASK-1', title: 'Only title', fields: { ok: true, bad: { nested: true } } }],
      ledger: { history: [{ ts: 'x', text: 2 }] },
      threads: [{ text: 'hello' }]
    })
    expect(parsed.tasks[0].fields).toEqual({ ok: true })
    expect(parsed.ledger.history).toEqual([])
    expect(parsed.threads[0].author).toBe('orchestrator')
  })

  it('normalizes mixed-case legacy parentTaskId references in local and snapshot task lists', () => {
    const tasks = [
      { id: 'TASK-1', title: 'Parent' },
      { id: 'TASK-2', title: 'Child', parentTaskId: 'task-1' },
      { id: 'TASK-3', title: 'Dangling', parentTaskId: 'missing-parent' }
    ]
    const parsed = readLocalProjectData({ tasks })
    expect(parsed.tasks.find((task) => task.id === 'TASK-2')?.parentTaskId).toBe('TASK-1')
    expect(parsed.tasks.find((task) => task.id === 'TASK-3')?.parentTaskId).toBe('missing-parent')

    const snapshotTasks = readNativeTasks({ tasks })
    expect(snapshotTasks.find((task) => task.id === 'TASK-2')?.parentTaskId).toBe('TASK-1')
  })

  it('rejects empty or hidden workstream ids', () => {
    const workspace = { workstreams: [{ id: 'ws_visible' }] } as unknown as Parameters<typeof resolveVisibleWorkstreamId>[0]
    expect(resolveVisibleWorkstreamId(workspace, 'ws_visible')).toBe('ws_visible')
    expect(resolveVisibleWorkstreamId(workspace, 'ws_hidden')).toBeUndefined()
    expect(resolveVisibleWorkstreamId(workspace, '')).toBeUndefined()
    expect(resolveVisibleWorkstreamId(workspace, undefined)).toBeUndefined()
  })
})

describe('shared project data subscription', () => {
  it('shares one local read and watcher between overview and sidebar subscribers', async () => {
    const { api, watchProject } = createApi()
    const first: unknown[] = []
    const second: unknown[] = []
    const un1 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 1,
      onData: (data) => first.push(data)
    })
    const un2 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 1,
      onData: (data) => second.push(data)
    })
    await settle()
    expect(api.getProjectBrief).toHaveBeenCalledTimes(1)
    expect(api.getLocalProject).toHaveBeenCalledTimes(1)
    expect(watchProject).toHaveBeenCalledTimes(1)
    expect(watchProject).toHaveBeenCalledWith(root, 'ws_a')
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(1)
    un1()
    await tick()
    expect(watchProject).toHaveBeenCalledTimes(1)
    un2()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })

  it('keeps one shared entry across revision bumps without rebuilding the watcher', async () => {
    const { api, watchProject } = createApi()
    const un1 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 1,
      onData: () => {}
    })
    const un2 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 2,
      onData: () => {}
    })
    await settle()
    expect(api.getLocalProject).toHaveBeenCalledTimes(1)
    expect(api.getProjectBrief).toHaveBeenCalledTimes(1)
    expect(watchProject).toHaveBeenCalledTimes(1)
    un1()
    await tick()
    expect(watchProject).toHaveBeenCalledTimes(1)
    un2()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })

  it('switches ws_a -> ws_b without a trailing null and reads once per shared workstream', async () => {
    const { api, watchProject } = createApi()
    const unA1 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 1,
      onData: () => {}
    })
    const unA2 = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      revision: 1,
      onData: () => {}
    })
    await settle()
    expect(api.getLocalProject).toHaveBeenCalledTimes(1)
    expect(api.getProjectBrief).toHaveBeenCalledTimes(1)
    unA1()
    unA2()
    const unB = subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_b',
      revision: 1,
      onData: () => {}
    })
    await settle()
    expect(watchProject.mock.calls.some((call) => call[0] === null)).toBe(false)
    expect(watchProject).toHaveBeenLastCalledWith(root, 'ws_b')
    expect(api.getLocalProject).toHaveBeenCalledTimes(2)
    expect(api.getProjectBrief).toHaveBeenCalledTimes(2)
    unB()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })
})

describe('shared project watcher lifecycle', () => {
  it('shares one watch across subscribers and only releases after the last unmount', async () => {
    const { api, watchProject } = createApi()
    const un1 = subscribeProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      load: async () => 1,
      onData: () => {}
    })
    const un2 = subscribeProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      load: async () => 2,
      onData: () => {}
    })
    expect(watchProject).toHaveBeenCalledTimes(1)
    expect(watchProject).toHaveBeenCalledWith(root, 'ws_a')
    un1()
    await tick()
    expect(watchProject).toHaveBeenCalledTimes(1)
    un2()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })

  it('coalesces unmount/remount so a stale cleanup does not stop the new subscription', async () => {
    const { api, watchProject } = createApi()
    const un1 = subscribeProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      load: async () => 1,
      onData: () => {}
    })
    un1()
    const un2 = subscribeProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      load: async () => 2,
      onData: () => {}
    })
    await tick()
    expect(watchProject.mock.calls.some((call) => call[0] === null)).toBe(false)
    expect(watchProject).toHaveBeenLastCalledWith(root, 'ws_a')
    un2()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })

  it('keeps a shared watch alive when the Tasks connection unmounts beside local overview subscribers', async () => {
    const fallback = createFallbackSnapshot()
    fallback.state.workspaceRoot = root
    const { api, watchProject, callTool } = createApi()
    callTool.mockResolvedValue({ isError: false, structuredContent: fallback })
    const connection = new WorkstreamConnection(root, api as unknown as never, 'ws_a')
    const off = connection.onToolResult(() => {})
    await connection.connect()
    expect(watchProject).toHaveBeenCalledTimes(1)
    const unsubscribe = subscribeProjectData({
      api,
      root,
      workstreamId: 'ws_a',
      load: async () => 1,
      onData: () => {}
    })
    expect(watchProject).toHaveBeenCalledTimes(1)
    off()
    await tick()
    expect(watchProject.mock.calls.some((call) => call[0] === null)).toBe(false)
    unsubscribe()
    await tick()
    expect(watchProject).toHaveBeenLastCalledWith(null)
  })
})
