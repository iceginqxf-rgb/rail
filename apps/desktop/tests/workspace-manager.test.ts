import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkstreamStore } from '@rail/core/storage'
import { RailDatabase } from '../src/main/db'
import { WorkspaceManager } from '../src/main/workspace-manager'

interface Fixture {
  root: string
  db: RailDatabase
  manager: WorkspaceManager
  registryDir: string
}

const fixtures: Fixture[] = []

function makeGitRepo(dir: string): void {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true })
}

async function setup(): Promise<Fixture> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-workspace-manager-')))
  const registryDir = path.join(root, 'registry')
  const homeDir = path.join(root, 'home')
  fs.mkdirSync(registryDir, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  const db = new RailDatabase(path.join(root, 'rail.db'))
  await db.init()
  const manager = new WorkspaceManager(db, { homeDir, registryDirs: [registryDir] })
  const fixture = { root, db, manager, registryDir }
  fixtures.push(fixture)
  return fixture
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    try {
      fixture.db.close()
    } catch {
      // ignore double-close after a failed test
    }
    fs.rmSync(fixture.root, { recursive: true, force: true })
  }
})

describe('WorkspaceManager one-step workspace and workstream flow', () => {
  it('inspects multi-repo folders, creates with selected repos, and persists description/state', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'main')
    fs.mkdirSync(folder, { recursive: true })
    makeGitRepo(path.join(folder, 'alpha'))
    makeGitRepo(path.join(folder, 'beta'))

    const inspection = manager.inspectWorkspace(folder)
    expect(inspection.initialized).toBe(false)
    expect(inspection.repoDetection).toBe('multi')
    expect(inspection.repoCount).toBe(2)
    expect(inspection.repos.map((item) => item.name)).toEqual(['alpha', 'beta'])
    expect(inspection.existingWorkstreams).toEqual([])
    expect(inspection.isShown).toBe(false)

    const alpha = inspection.repos.find((item) => item.name === 'alpha')!
    const result = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [alpha.id],
      workstreamName: 'Core',
      workstreamDescription: 'Main delivery line'
    })

    expect(result.workspace.root).toBe(folder)
    expect(result.workstream.name).toBe('Core')
    expect(result.workstream.description).toBe('Main delivery line')
    expect(result.workspace.repos).toHaveLength(1)
    expect(result.workspace.repos[0].name).toBe('alpha')
    expect(result.workspaces.some((workspace) => workspace.root === folder)).toBe(true)

    const manifest = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect((manifest.repos as Array<{ id: string }>).map((item) => item.id)).toEqual([alpha.id])
    const streams = manifest.streams as Array<{ id: string; name: string; description?: string }>
    expect(streams).toHaveLength(1)
    expect(streams[0]).toMatchObject({ name: 'Core', description: 'Main delivery line' })
    const state = readJson(path.join(folder, '.workstream', 'streams', streams[0].id, 'state.json'))
    expect(state.title).toBe('Core')
    expect(state.description).toBe('Main delivery line')
  })

  it('rejects duplicate workstream names and only offers unshown streams for adoption', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'main')
    fs.mkdirSync(folder, { recursive: true })
    makeGitRepo(path.join(folder, 'alpha'))
    makeGitRepo(path.join(folder, 'beta'))

    const first = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Core'
    })
    expect(first.workspace.repos).toEqual([])

    expect(() => manager.createWorkspaceOneStep({
      root: folder,
      workstreamName: ' core '
    })).toThrow(/already exists/)

    const second = manager.createWorkspaceOneStep({
      root: folder,
      workstreamName: 'Launch'
    })
    expect(second.workstream.name).toBe('Launch')
    expect(second.workstream.id).not.toBe(first.workstream.id)
    expect(second.workspace.workstreams.map((stream) => stream.name)).toEqual(['Core', 'Launch'])
    expect(second.workspace.activeWorkstreamId).toBe(second.workstream.id)

    const shownInspection = manager.inspectWorkspace(folder)
    expect(shownInspection.isShown).toBe(true)
    expect(shownInspection.existingWorkstreams.every((stream) => stream.alreadyShown)).toBe(true)

    // An unregistered existing multi-stream workspace offers its stream for one-click adoption.
    const existingFolder = path.join(root, 'existing')
    fs.mkdirSync(existingFolder, { recursive: true })
    makeGitRepo(path.join(existingFolder, 'solo'))
    const store = new WorkstreamStore({
      workspaceRoot: existingFolder,
      createIfMissing: false,
      followProjectHost: true
    })
    const created = store.createWorkstream({ name: 'Legacy', description: 'Older work', activate: true })

    const unshown = manager.inspectWorkspace(existingFolder)
    expect(unshown.isShown).toBe(false)
    expect(unshown.existingWorkstreams).toEqual([
      expect.objectContaining({ id: created.stream.id, name: 'Legacy', alreadyShown: false })
    ])

    const adopted = manager.createWorkspaceOneStep({
      root: existingFolder,
      adoptWorkstreamIds: [created.stream.id],
      activateWorkstreamId: created.stream.id
    })
    expect(adopted.workstream.id).toBe(created.stream.id)
    expect(adopted.workstream.name).toBe('Legacy')
    expect(adopted.workspace.workstreams).toHaveLength(1)
    expect(manager.inspectWorkspace(existingFolder).existingWorkstreams[0].alreadyShown).toBe(true)
  })

  it('persists workspace/workstream icons and colors to manifest, state.json, and desktop cache', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'studio')
    fs.mkdirSync(folder, { recursive: true })
    const result = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Studio'
    })
    const streamId = result.workstream.id

    manager.setWorkspaceIdentity(folder, { icon: 'terminal', color: 'teal' })
    let manifest = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect(manifest.icon).toBe('terminal')
    expect(manifest.color).toBe('teal')
    let listed = manager.listWorkspaces().find((workspace) => workspace.root === folder)!
    expect(listed).toMatchObject({ icon: 'terminal', color: 'teal' })

    manager.setWorkspaceIdentity(folder, { color: 'forest' })
    manifest = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect(manifest.icon).toBe('terminal')
    expect(manifest.color).toBe('forest')

    manager.setWorkstreamIdentity(folder, streamId, { icon: 'discussion', color: 'rose' })
    const state = readJson(path.join(folder, '.workstream', 'streams', streamId, 'state.json'))
    expect(state.icon).toBe('discussion')
    expect(state.color).toBe('rose')
    listed = manager.listWorkspaces().find((workspace) => workspace.root === folder)!
    expect(listed.workstreams.find((stream) => stream.id === streamId)).toMatchObject({
      icon: 'discussion',
      color: 'rose'
    })

    // The desktop cache keeps the last identity when the directory disappears.
    fs.renameSync(folder, `${folder}-moved`)
    const missing = manager.listWorkspaces().find((workspace) => workspace.root === folder)!
    expect(missing.missing).toBe(true)
    expect(missing).toMatchObject({ icon: 'terminal', color: 'forest' })
    expect(missing.workstreams.find((stream) => stream.id === streamId)).toMatchObject({
      icon: 'discussion',
      color: 'rose'
    })
  })
})

describe('WorkspaceManager properties repositories and workspace list', () => {
  it('adds/removes extra repositories and removes a workspace from the list without deleting files', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'local')
    fs.mkdirSync(folder, { recursive: true })
    const created = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Local'
    })
    expect(created.workspace.repos).toEqual([])

    const extra = path.join(folder, 'extra')
    fs.mkdirSync(extra, { recursive: true })
    makeGitRepo(extra)

    manager.addWorkspaceRepo(folder, { path: extra })
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0]).toMatchObject({ name: 'extra', path: 'extra' })

    manager.addWorkspaceRepo(folder, { path: extra })
    expect(manager.getWorkspace(folder)!.repos).toHaveLength(1)

    manager.addWorkspaceRepo(folder, { github: { owner: 'org', repo: 'shared' } })
    workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(2)
    expect(workspace.githubRepos).toEqual(['org/shared'])

    manager.removeWorkspaceRepo(folder, 'extra')
    workspace = manager.getWorkspace(folder)!
    expect(workspace.repos.map((item) => item.id)).toEqual(['shared'])
    manager.removeWorkspaceRepo(folder, 'org/shared')
    expect(manager.getWorkspace(folder)!.repos).toEqual([])

    const manifestPath = path.join(folder, '.workstream', 'workstreams.json')
    expect(fs.existsSync(manifestPath)).toBe(true)
    const afterRemove = manager.removeWorkspace(folder)
    expect(afterRemove.some((item) => item.root === folder)).toBe(false)
    expect(manager.getWorkspace(folder)).toBeNull()
    expect(fs.existsSync(manifestPath)).toBe(true)
  })

  it('surfaces a registered missing directory as a lightweight missing workspace', async () => {
    const { root, manager, registryDir } = await setup()
    const missingRoot = path.join(root, 'gone')
    writeJson(path.join(registryDir, 'projects.json'), {
      projects: [{ workspaceRoot: missingRoot, title: 'Lost Workspace' }]
    })
    const listed = manager.listWorkspaces()
    const missing = listed.find((workspace) => workspace.root === missingRoot)
    expect(missing).toMatchObject({
      name: 'Lost Workspace',
      missing: true,
      workstreams: [],
      repos: []
    })
  })

  it('finds one-click relocation candidates and moves registration to the new directory', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'relocate-me')
    fs.mkdirSync(folder, { recursive: true })
    manager.createWorkspaceOneStep({ root: folder, repoIds: [], workstreamName: 'Move' })
    const moved = path.join(root, 'relocate-me-new')
    fs.renameSync(folder, moved)

    const candidates = manager.relocationCandidates(folder)
    expect(candidates).toContain(moved)
    const result = manager.relocateWorkspace(folder, moved)
    expect(result.root).toBe(moved)
    expect(result.workspaces.some((workspace) => workspace.root === moved)).toBe(true)
    expect(result.workspaces.some((workspace) => workspace.root === folder)).toBe(false)
    expect(manager.getWorkspace(moved)?.workstreams[0].name).toBe('Move')
  })
})
