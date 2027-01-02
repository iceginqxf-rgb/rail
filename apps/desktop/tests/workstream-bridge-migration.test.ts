import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_STREAM_ID, readWorkspaceManifest } from '@rail/core/workstreams'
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

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

async function setupLegacyWorkspace() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-bridge-migration-')))
  const root = path.join(base, 'legacy')
  const dataDir = path.join(root, '.workstream')
  fs.mkdirSync(root, { recursive: true })
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main'], { stdio: 'pipe' })
  execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'git@github.com:acme/legacy.git'], { stdio: 'pipe' })
  writeJson(path.join(dataDir, 'state.json'), {
    active: true,
    initialized: true,
    title: 'Legacy Project',
    workspaceRoot: root,
    workstreamDir: dataDir,
    taskSource: 'github_project',
    githubProject: {
      enabled: true,
      owner: 'acme',
      repo: 'legacy',
      projectId: 'PVT_1',
      projectNumber: 1
    },
    rail: { enabled: true, projectId: 'PVT_OLD' },
    createdAt: '2023-12-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z'
  })
  const taskDir = path.join(dataDir, 'tasks', 'TASK-1')
  writeJson(path.join(taskDir, 'task.json'), {
    id: 'TASK-1',
    taskSource: 'github_project',
    title: 'Keep linked task',
    notes: '',
    status: 'todo',
    stage: null,
    fields: {},
    links: [
      { pr_url: 'https://github.com/acme/legacy/pull/9', repo: 'acme/legacy' },
      { document: { path: 'tasks/TASK-1/plan.md', label: 'plan.md' } }
    ],
    githubIssue: {
      owner: 'acme',
      repo: 'legacy',
      number: 42,
      url: 'https://github.com/acme/legacy/issues/42',
      nodeId: 'I_node',
      projectItemId: 'PVTI_1',
      lastSyncedAt: '2024-01-01T00:00:00.000Z'
    },
    createdAt: '2024-01-02T00:00:00.000Z',
    updatedAt: '2024-01-02T00:00:00.000Z'
  })
  fs.writeFileSync(path.join(taskDir, 'plan.md'), '# TASK-1: Keep linked task\n\nPlan body.\n')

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
  return { base, root, dataDir, db, manager, bridge }
}

describe('WorkstreamBridge legacy layout migration', () => {
  it('migrates legacy tasks completely and refreshes cached tools for the same connection', async () => {
    const { root, dataDir, manager, bridge } = await setupLegacyWorkspace()

    const before = await bridge.callTool(root, 'app_get_snapshot', {})
    expect(before.isError).not.toBe(true)
    const beforeSnapshot = before.structuredContent as {
      state: { taskSource: string }
      tasks: Array<{ id: string; title: string }>
    }
    expect(beforeSnapshot.state.taskSource).toBe('github_project')
    expect(beforeSnapshot.tasks.map((task) => task.title)).toEqual(['Keep linked task'])

    manager.adoptWorkstreams(root, [DEFAULT_STREAM_ID])

    const manifest = readWorkspaceManifest(root)
    expect(manifest).not.toBeNull()
    expect(manifest?.activeWorkstreamId).toBe(DEFAULT_STREAM_ID)
    const backupRoot = path.join(dataDir, 'backups')
    const backups = fs.readdirSync(backupRoot).filter((name) => name.startsWith('pre-v2-single-mode-'))
    expect(backups.length).toBeGreaterThan(0)
    expect(fs.existsSync(path.join(backupRoot, backups[0], 'state.json'))).toBe(true)
    expect(fs.existsSync(path.join(backupRoot, backups[0], 'tasks', 'TASK-1', 'task.json'))).toBe(true)

    const streamState = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'streams', DEFAULT_STREAM_ID, 'state.json'),
      'utf8'
    )) as Record<string, unknown>
    expect(streamState.taskSource).toBe('native')
    expect(streamState.githubProject).toBeUndefined()
    expect(streamState.rail).toBeUndefined()

    const migratedTask = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'streams', DEFAULT_STREAM_ID, 'tasks', 'TASK-1', 'task.json'),
      'utf8'
    )) as {
      taskSource: string
      githubIssue?: { owner: string; repo: string; number: number; url: string }
      links: Array<Record<string, unknown>>
    }
    expect(migratedTask.taskSource).toBe('native')
    expect(migratedTask.githubIssue).toMatchObject({
      owner: 'acme',
      repo: 'legacy',
      number: 42,
      url: 'https://github.com/acme/legacy/issues/42'
    })
    expect(migratedTask.links.some((link) => link.pr_url === 'https://github.com/acme/legacy/pull/9')).toBe(true)

    const after = await bridge.callTool(root, 'app_get_snapshot', {})
    expect(after.isError).not.toBe(true)
    const afterSnapshot = after.structuredContent as {
      state: { taskSource: string; workstreamDir: string }
      tasks: Array<{ id: string; title: string; githubIssue?: { number: number } | null }>
    }
    expect(afterSnapshot.state.taskSource).toBe('native')
    expect(afterSnapshot.tasks).toHaveLength(1)
    expect(afterSnapshot.tasks[0]).toMatchObject({
      id: 'TASK-1',
      title: 'Keep linked task',
      githubIssue: { number: 42 }
    })
    expect(bridge.getProjectBrief(root)).toMatchObject({
      state: { initialized: true, taskSource: 'native' },
      board: { totalTasks: 1 }
    })
  })
})
