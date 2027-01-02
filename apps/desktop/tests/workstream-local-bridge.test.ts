import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkstreamStore } from '@rail/core/storage'
import { RailDatabase } from '../src/main/db'
import { WorkstreamBridge } from '../src/main/workstream-bridge'
import { WorkspaceManager } from '../src/main/workspace-manager'

const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0)) {
    try {
      fn()
    } catch {
      // Ignore cleanup failures after a failed test.
    }
  }
})

async function setupWorkspace() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-local-bridge-')))
  const root = path.join(base, 'project')
  fs.mkdirSync(root, { recursive: true })
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main'], { stdio: 'pipe' })
  const seed = new WorkstreamStore({
    workspaceRoot: root,
    pluginDataDir: path.join(base, 'plugin-data')
  })
  seed.initializeProject('Local Project')
  seed.postThreadUpdate({ text: 'Local thread update' })
  const registryDir = path.join(base, 'registry')
  const homeDir = path.join(base, 'home')
  fs.mkdirSync(registryDir, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  const db = new RailDatabase(path.join(base, 'rail.db'))
  await db.init()
  const manager = new WorkspaceManager(db, { homeDir, registryDirs: [registryDir] })
  const bridge = new WorkstreamBridge(db, () => {}, manager)
  cleanup.push(() => {
    bridge.dispose()
    db.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  return { root, bridge }
}

describe('WorkstreamBridge local data and milestone writes', () => {
  it('creates milestones and tasks, updates them, and links or unlinks parents with guards', async () => {
    const { root, bridge } = await setupWorkspace()

    const milestone = bridge.createLocalMilestone({
      workspaceRoot: root,
      title: 'Milestone Alpha',
      notes: 'Milestone notes',
      targetDate: '2026-02-01',
      priority: 'High'
    })
    expect(milestone).toMatchObject({
      title: 'Milestone Alpha',
      status: 'backlog',
      priority: 'High',
      notes: 'Milestone notes',
      parentTaskId: null
    })
    expect(milestone.fields).toMatchObject({ milestone: true, targetDate: '2026-02-01' })

    const child = bridge.createLocalTask({
      workspaceRoot: root,
      title: 'First child',
      parentTaskId: milestone.id
    })
    expect(child.status).toBe('todo')
    expect(child.parentTaskId).toBe(milestone.id)

    const standalone = bridge.createLocalTask({
      workspaceRoot: root,
      title: 'Standalone'
    })

    const updated = bridge.updateLocalTask({
      workspaceRoot: root,
      taskId: standalone.id,
      title: 'Renamed standalone',
      status: 'in_progress',
      priority: 'Low',
      notes: 'Updated notes',
      targetDate: '2026-03-01',
      milestone: true
    })
    expect(updated).toMatchObject({
      title: 'Renamed standalone',
      status: 'in_progress',
      priority: 'Low',
      notes: 'Updated notes'
    })
    expect(updated.fields).toMatchObject({ milestone: true, targetDate: '2026-03-01' })

    expect(() => bridge.setTaskParent({
      workspaceRoot: root,
      taskId: standalone.id,
      parentTaskId: milestone.id
    })).toThrow(/Milestones cannot be nested/)

    const notMilestone = bridge.updateLocalTask({
      workspaceRoot: root,
      taskId: standalone.id,
      milestone: false
    })
    expect(notMilestone.fields.milestone).toBeUndefined()

    const attached = bridge.setTaskParent({
      workspaceRoot: root,
      taskId: standalone.id,
      parentTaskId: milestone.id
    })
    expect(attached.parentTaskId).toBe(milestone.id)

    expect(() => bridge.updateLocalTask({
      workspaceRoot: root,
      taskId: child.id,
      milestone: true
    })).toThrow(/Milestones cannot be nested/)

    expect(() => bridge.createLocalTask({
      workspaceRoot: root,
      title: 'Nested child',
      parentTaskId: standalone.id
    })).toThrow(/Milestones cannot be nested/)

    expect(() => bridge.setTaskParent({
      workspaceRoot: root,
      taskId: milestone.id,
      parentTaskId: child.id
    })).toThrow(/cycle|nested/)

    const unbound = bridge.setTaskParent({
      workspaceRoot: root,
      taskId: standalone.id,
      parentTaskId: null
    })
    expect(unbound.parentTaskId).toBeNull()

    const cleared = bridge.updateLocalTask({
      workspaceRoot: root,
      taskId: standalone.id,
      targetDate: null,
      milestone: false
    })
    expect(cleared.fields.targetDate).toBeUndefined()
    expect(cleared.fields.milestone).toBeUndefined()

    const local = bridge.getLocalProject(root)
    expect(local.tasks.map((task) => task.title).sort()).toEqual([
      'First child',
      'Milestone Alpha',
      'Renamed standalone'
    ])
    expect(local.tasks.every((task) => typeof task.notes === 'string' && task.fields)).toBe(true)
    expect(local.threads.map((post) => post.text)).toContain('Local thread update')
    expect(local.ledger).toMatchObject({ current: expect.any(String), history: expect.any(Array) })
  })

  it('validates local write inputs', async () => {
    const { root, bridge } = await setupWorkspace()
    expect(() => bridge.createLocalMilestone({ workspaceRoot: root, title: '   ' })).toThrow(/title is required/)
    expect(() => bridge.createLocalTask({ workspaceRoot: root, title: 'Bad status', status: 'bogus' as never })).toThrow(/Invalid task status/)
    const task = bridge.createLocalTask({ workspaceRoot: root, title: 'Task' })
    expect(() => bridge.setTaskParent({ workspaceRoot: root, taskId: task.id, parentTaskId: 'MISSING' })).toThrow(/not found/)
  })
})
