import { describe, expect, it, vi } from 'vitest'
import type { WorkstreamBrief } from '@rail/core/brief'
import { buildActivityProgress, statusEntriesFromBrief } from '../src/shared/project-views'
import {
  loadProjectActivityData,
  loadProjectOverviewData,
  readNativeTasks,
  subscribeProjectData,
  type ProjectActivityData,
  type ProjectDataApi
} from '../src/shared/project-workspace'
import type { WorkstreamUpdate } from '../src/shared/types'

function briefWith(counts: Record<string, number>, doneLabel = 'Done'): WorkstreamBrief {
  return {
    state: { initialized: true, taskSource: 'native' },
    board: {
      columns: [
        { key: 'todo', label: 'Todo', writable: true },
        { key: 'done', label: doneLabel, writable: true }
      ],
      countsByStatus: counts,
      totalTasks: Object.values(counts).reduce((sum, count) => sum + count, 0),
      activeTasksTotal: counts.todo ?? 0,
      doneTasksTotal: counts.done ?? 0
    }
  } as unknown as WorkstreamBrief
}

function snapshot(status: string, title: string) {
  return {
    state: {
      githubProject: {
        projectId: 'P',
        statusColumns: [{ id: 'OPT_QA', name: 'QA' }]
      }
    },
    tasks: [{ id: 'TASK-1', title, status, updatedAt: '2026-01-02T00:00:00Z' }]
  }
}

describe('M5.4 workspace-linked project views', () => {
  it('updates Activity progress when tasks change while the view stays open', async () => {
    let brief = briefWith({ todo: 1, done: 0 })
    let snapshotValue = snapshot('gh:P:OPT_QA', 'Waiting')
    let listener: ((event: WorkstreamUpdate) => void) | undefined
    const watched: Array<[string | null, string | undefined]> = []
    const calls: Array<{ root: string; name: string; boardId?: string }> = []
    const api: ProjectDataApi = {
      getProjectBrief: async () => brief,
      callTool: async (root, name, _args, boardId) => {
        calls.push({ root, name, boardId })
        return { structuredContent: snapshotValue }
      },
      onUpdated: (callback) => {
        listener = callback
        return () => {
          if (listener === callback) listener = undefined
        }
      },
      watchProject: async (root, boardId) => {
        watched.push([root, boardId])
      }
    }
    const states: ProjectActivityData[] = []
    const cleanup = subscribeProjectData({
      api,
      root: '/repo',
      boardId: 'P',
      load: () => loadProjectActivityData(api, '/repo', 'P'),
      onData: (data) => states.push(data)
    })
    await vi.waitFor(() => expect(states).toHaveLength(1))
    expect(watched).toEqual([['/repo', 'P']])
    expect(calls).toEqual([{ root: '/repo', name: 'app_get_snapshot', boardId: 'P' }])
    expect(states[0].tasks).toEqual([
      { id: 'TASK-1', title: 'Waiting', status: 'QA', updatedAt: '2026-01-02T00:00:00Z' }
    ])
    const before = buildActivityProgress(statusEntriesFromBrief(states[0].brief?.board))
    expect(before.total).toBe(1)
    expect(before.completed).toBe(0)

    brief = briefWith({ todo: 0, done: 1 })
    snapshotValue = snapshot('done', 'Finished')
    listener?.({
      scope: 'project',
      workspaceRoot: '/repo',
      boardId: 'P',
      changedAt: '2026-01-03T00:00:00Z'
    })
    await vi.waitFor(() => expect(states).toHaveLength(2))
    const after = buildActivityProgress(statusEntriesFromBrief(states[1].brief?.board))
    expect(after.total).toBe(1)
    expect(after.completed).toBe(1)
    expect(after.completedPercent).toBe(100)
    expect(states[1].tasks[0]).toMatchObject({ title: 'Finished', status: 'done' })

    listener?.({
      scope: 'project',
      workspaceRoot: '/other',
      boardId: 'P',
      changedAt: '2026-01-03T00:00:01Z'
    })
    listener?.({
      scope: 'project',
      workspaceRoot: '/repo',
      boardId: 'OTHER',
      changedAt: '2026-01-03T00:00:02Z'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(states).toHaveLength(2)

    cleanup()
    expect(listener).toBeUndefined()
    expect(watched.at(-1)).toEqual([null, undefined])
  })

  it('reads GitHub snapshot tasks and profile data with the requested board id', async () => {
    const api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'> = {
      getProjectBrief: async () => briefWith({ todo: 1, done: 0 }),
      callTool: async () => ({
        structuredContent: {
          ...snapshot('gh:P:OPT_QA', 'Task one'),
          profiles: { defaultProfile: { provider: 'codex', model: 'gpt-5', reasoningEffort: 'high' } }
        }
      })
    }
    const overview = await loadProjectOverviewData(api, '/repo', 'P')
    expect(overview.profile).toEqual({
      provider: 'codex',
      model: 'gpt-5',
      reasoningEffort: 'high'
    })
    expect(readNativeTasks(snapshot('gh:P:OPT_QA', 'Task one'))).toEqual([
      { id: 'TASK-1', title: 'Task one', status: 'QA', updatedAt: '2026-01-02T00:00:00Z' }
    ])
  })

  it('reads the real host auto-sync preference from the full snapshot', async () => {
    const api: Pick<ProjectDataApi, 'getProjectBrief' | 'callTool'> = {
      getProjectBrief: async () => briefWith({ todo: 1, done: 0 }),
      callTool: async () => ({
        structuredContent: {
          ...snapshot('gh:P:OPT_QA', 'Task one'),
          state: {
            githubProject: {
              enabled: true,
              autoSyncOnTaskUpdate: false,
              syncing: true,
              projectId: 'P'
            }
          }
        }
      })
    }
    const overview = await loadProjectOverviewData(api, '/repo', 'P')
    expect(overview.autoSyncOnTaskUpdate).toBe(false)
  })
})
