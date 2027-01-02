import { describe, expect, it } from 'vitest'
import {
  buildLocalActivityFeed,
  buildLocalMilestones,
  buildLocalProgress,
  buildLocalTrend,
  isMilestoneTask,
  milestoneProgress,
  normalizeTaskParentIds,
  unassignedChildCandidates,
  validateParentAssignment
} from '../src/shared/local-milestones'
import { buildWorkspaceRepoDisplays, resolveLeadAccount } from '../src/shared/repo-display'
import type { LocalTaskRow } from '../src/shared/types'

function task(overrides: Partial<LocalTaskRow> & Pick<LocalTaskRow, 'id' | 'title'>): LocalTaskRow {
  const { id, title, ...rest } = overrides
  return {
    id,
    title,
    status: 'todo',
    priority: null,
    parentTaskId: null,
    fields: {},
    notes: '',
    stage: null,
    links: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...rest
  }
}

describe('local milestone aggregation', () => {
  it('merges explicit milestones with implicit parents that have children', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'M1', title: 'Explicit', fields: { milestone: true, targetDate: '2026-02-01' } }),
      task({ id: 'M2', title: 'Implicit' }),
      task({ id: 'C1', title: 'Child', parentTaskId: 'M2' }),
      task({ id: 'S1', title: 'Standalone' })
    ]
    const milestones = buildLocalMilestones(tasks)
    expect(milestones.map((item) => item.task.id)).toEqual(['M2', 'M1'])
    expect(isMilestoneTask(tasks[0], tasks)).toBe(true)
    expect(isMilestoneTask(tasks[3], tasks)).toBe(false)
  })

  it('does not infer childless MILE-N tasks as milestones after explicit cancellation', () => {
    const cancelled = task({ id: 'MILE-7', title: 'Cancelled', fields: { milestone: false } })
    const emptyFields = task({ id: 'MILE-8', title: 'Empty fields', fields: {} })
    const compacted = task({
      id: 'MILE-9',
      title: 'Compacted',
      fields: undefined as unknown as LocalTaskRow['fields']
    })
    const childWithCompactedFields = task({
      id: 'MILE-10',
      title: 'Child',
      parentTaskId: 'MILE-99',
      fields: undefined as unknown as LocalTaskRow['fields']
    })
    const withChild = task({ id: 'MILE-11', title: 'Parent', fields: { milestone: false } })
    const child = task({ id: 'C1', title: 'Child of MILE-11', parentTaskId: 'MILE-11' })
    const tasks = [cancelled, emptyFields, compacted, childWithCompactedFields, withChild, child]

    expect(isMilestoneTask(cancelled, tasks)).toBe(false)
    expect(isMilestoneTask(emptyFields, tasks)).toBe(false)
    expect(isMilestoneTask(compacted, tasks)).toBe(true)
    expect(isMilestoneTask(childWithCompactedFields, tasks)).toBe(false)
    expect(isMilestoneTask(withChild, tasks)).toBe(true)
    expect(buildLocalMilestones(tasks).map((item) => item.task.id).sort()).toEqual(['MILE-11', 'MILE-9'])
  })

  it('counts done children and excludes canceled children from total', () => {
    const milestone = task({ id: 'M1', title: 'Milestone', fields: { milestone: true } })
    const tasks: LocalTaskRow[] = [
      milestone,
      task({ id: 'C1', title: 'Done', parentTaskId: 'M1', status: 'done' }),
      task({ id: 'C2', title: 'Active', parentTaskId: 'M1', status: 'in_progress' }),
      task({ id: 'C3', title: 'Canceled', parentTaskId: 'M1', status: 'canceled' })
    ]
    const progress = milestoneProgress(milestone, tasks)
    expect(progress.completed).toBe(1)
    expect(progress.total).toBe(2)
    expect(progress.canceled).toBe(1)
    expect(progress.pct).toBe(0.5)
    expect(progress.done).toBe(false)

    const empty = milestoneProgress(task({ id: 'E', title: 'Empty', fields: { milestone: true } }), [task({ id: 'E', title: 'Empty' })])
    expect(empty.completed).toBe(0)
    expect(empty.total).toBe(0)
    expect(empty.pct).toBe(0)

    const allDone = task({ id: 'AD', title: 'All done', fields: { milestone: true } })
    const finished = milestoneProgress(allDone, [
      allDone,
      task({ id: 'D1', title: 'Done 1', parentTaskId: 'AD', status: 'done' }),
      task({ id: 'D2', title: 'Canceled', parentTaskId: 'AD', status: 'canceled' })
    ])
    expect(finished.completed).toBe(1)
    expect(finished.total).toBe(1)
    expect(finished.done).toBe(true)
  })

  it('sorts active milestones before fully completed and finished ones', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'DONE', title: 'Done', status: 'done', fields: { milestone: true } }),
      task({ id: 'FULL', title: 'Full', fields: { milestone: true } }),
      task({ id: 'FULL-C', title: 'Full child', parentTaskId: 'FULL', status: 'done' }),
      task({ id: 'ACTIVE', title: 'Active', fields: { milestone: true } }),
      task({ id: 'ACTIVE-C', title: 'Active child', parentTaskId: 'ACTIVE', status: 'todo' })
    ]
    expect(buildLocalMilestones(tasks).map((item) => item.task.id)).toEqual(['ACTIVE', 'FULL', 'DONE'])
  })

  it('normalizes mixed-case legacy parent links for milestone aggregation and progress', () => {
    const raw: LocalTaskRow[] = [
      task({ id: 'M1', title: 'Milestone', fields: { milestone: true } }),
      task({ id: 'C1', title: 'Done child', parentTaskId: 'm1', status: 'done' }),
      task({ id: 'C2', title: 'Canceled child', parentTaskId: 'M1', status: 'canceled' })
    ]
    const normalized = normalizeTaskParentIds(raw)
    expect(normalized.find((item) => item.id === 'C1')?.parentTaskId).toBe('M1')
    const progress = milestoneProgress(normalized[0], normalized)
    expect(progress.children.map((child) => child.id).sort()).toEqual(['C1', 'C2'])
    expect(progress.completed).toBe(1)
    expect(progress.total).toBe(1)
    expect(progress.canceled).toBe(1)
    expect(buildLocalMilestones(raw).map((item) => item.task.id)).toEqual(['M1'])
  })

  it('validates parent assignments and unassigned child candidates', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'M1', title: 'Milestone' }),
      task({ id: 'C1', title: 'Child', parentTaskId: 'M1' }),
      task({ id: 'U1', title: 'Unassigned' }),
      task({ id: 'S1', title: 'Standalone' })
    ]
    expect(validateParentAssignment(tasks, 'U1', 'U1')).toContain('own parent')
    expect(validateParentAssignment(tasks, 'M1', 'C1')).toContain('cycle')
    expect(validateParentAssignment(tasks, 'U1', 'M1')).toBeNull()
    expect(validateParentAssignment(tasks, 'M1', 'S1')).toContain('child tasks')
    expect(validateParentAssignment(tasks, 'S1', 'C1')).toContain('nested')
    expect(unassignedChildCandidates(tasks, 'M1').map((item) => item.id)).toEqual(['S1', 'U1'])
  })
})

describe('local progress, trend, activity and repo display', () => {
  it('computes pure local progress and an empty trend without snapshot data', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'T1', title: 'Todo', status: 'todo', priority: 'High', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }),
      task({ id: 'T2', title: 'Doing', status: 'in_progress', priority: 'Medium', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-03T00:00:00.000Z' }),
      task({ id: 'T3', title: 'Done', status: 'done', priority: 'High', createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z' }),
      task({ id: 'T4', title: 'Canceled', status: 'canceled', priority: null, createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z' })
    ]
    const progress = buildLocalProgress(tasks)
    expect(progress.total).toBe(4)
    expect(progress.started).toBe(1)
    expect(progress.completed).toBe(2)
    expect(progress.statusRows.find((row) => row.key === 'done')?.count).toBe(1)
    expect(progress.priorityRows[0]).toMatchObject({ key: 'High', count: 2 })
    const trend = buildLocalTrend(tasks)
    expect(trend.length).toBeGreaterThan(1)
    expect(trend[trend.length - 1].scopePct).toBe(1)
    expect(trend[trend.length - 1].completedPct).toBe(0.5)
    expect(buildLocalTrend([])).toEqual([])
  })

  it('aggregates threads, ledger history and task updates into a sorted activity feed', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'T1', title: 'Finished', status: 'done', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-05T00:00:00.000Z' }),
      task({ id: 'T2', title: 'Touched', status: 'in_progress', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z' })
    ]
    const feed = buildLocalActivityFeed({
      tasks,
      ledger: {
        progressEstimate: 50,
        current: 'Current ledger note',
        history: [{ ts: '2026-01-03T00:00:00.000Z', text: 'Earlier ledger' }],
        updatedAt: '2026-01-06T00:00:00.000Z'
      },
      threads: [{
        id: 'thread-1',
        threadId: 'main',
        author: 'orchestrator',
        text: 'Thread update',
        taskIds: ['T2'],
        createdAt: '2026-01-07T00:00:00.000Z'
      }]
    }, 5)
    expect(feed.map((item) => item.kind)).toEqual([
      'thread',
      'ledger',
      'task_completed',
      'task_updated',
      'ledger'
    ])
    expect(feed[0].text).toBe('Thread update')
    expect(feed.find((item) => item.kind === 'task_completed')?.taskId).toBe('T1')
  })

  it('records canceled tasks as task_canceled instead of task_completed', () => {
    const tasks: LocalTaskRow[] = [
      task({ id: 'T1', title: 'Canceled item', status: 'canceled', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' })
    ]
    const feed = buildLocalActivityFeed({ tasks }, 5)
    expect(feed.find((item) => item.kind === 'task_canceled')).toMatchObject({ taskId: 'T1', status: 'canceled' })
    expect(feed.some((item) => item.kind === 'task_completed')).toBe(false)
  })

  it('builds repo account labels with GitHub avatar fallback to local user', () => {
    const accounts = [{ login: 'alice', nodeId: '1', avatarUrl: 'https://example.test/a.png', source: 'gh', enabled: true }]
    const displays = buildWorkspaceRepoDisplays([
      { id: 'r1', name: 'rail', github: { owner: 'alice', repo: 'rail', accountLogin: 'alice' } },
      { id: 'r2', name: 'local-only', path: 'local-only' }
    ], accounts as never)
    expect(displays[0]).toMatchObject({ login: 'alice', avatarUrl: 'https://example.test/a.png', fullName: 'alice/rail', isGitHub: true })
    expect(displays[1]).toMatchObject({ login: null, fullName: null, isGitHub: false })
    expect(resolveLeadAccount([], accounts as never)).toEqual({ login: 'alice', avatarUrl: 'https://example.test/a.png' })
    expect(resolveLeadAccount([], [])).toBeNull()
  })
})
