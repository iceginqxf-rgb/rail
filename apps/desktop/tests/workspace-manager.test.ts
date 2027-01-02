import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkstreamStore, registerKnownProject } from '@rail/core/storage'
import { listLocalWorkspaceRepos, resolveTargetRepo } from '@rail/core/workstreams'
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

function initRealGitCheckout(dir: string, remote: string): void {
  fs.mkdirSync(dir, { recursive: true })
  execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'pipe' })
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com'], { stdio: 'pipe' })
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test User'], { stdio: 'pipe' })
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote], { stdio: 'pipe' })
  execFileSync('git', ['-C', dir, 'commit', '--allow-empty', '-q', '-m', 'Initial commit'], { stdio: 'pipe' })
}

function grantRepos(db: RailDatabase, login: string, repos: string[], enabled = true): void {
  db.upsertAccount({
    login,
    nodeId: `U_${login}`,
    source: 'pat',
    patToken: `token-${login}`,
    enabled
  })
  db.replaceAccountRepos(login, repos.map((nameWithOwner) => ({
    id: `R_${nameWithOwner.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    accountLogin: login,
    nameWithOwner,
    isPrivate: false,
    updatedAt: '2027-01-01T00:00:00.000Z'
  })))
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

function createStoredWorkspace(folder: string, name: string): WorkstreamStore {
  fs.mkdirSync(folder, { recursive: true })
  return new WorkstreamStore({
    workspaceRoot: folder,
    createIfMissing: false,
    followProjectHost: true
  })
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

  it('shows only adopted workstreams, offers the rest again, and removes without deleting data', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'selective')
    const store = createStoredWorkspace(folder, 'Alpha')
    const alpha = store.createWorkstream({ name: 'Alpha', activate: true })
    const beta = store.createWorkstream({ name: 'Beta', activate: false })
    const gamma = store.createWorkstream({ name: 'Gamma', activate: false })

    const adopted = manager.createWorkspaceOneStep({
      root: folder,
      adoptWorkstreamIds: [beta.stream.id]
    })
    expect(adopted.workspace.workstreams.map((stream) => stream.id)).toEqual([beta.stream.id])
    expect(adopted.workspace.activeWorkstreamId).toBe(beta.stream.id)

    const inspection = manager.inspectWorkspace(folder)
    const shown = Object.fromEntries(inspection.existingWorkstreams.map((stream) => [stream.id, stream.alreadyShown]))
    expect(shown).toEqual({
      [alpha.stream.id]: false,
      [beta.stream.id]: true,
      [gamma.stream.id]: false
    })

    manager.adoptWorkstreams(folder, [alpha.stream.id, gamma.stream.id])
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.workstreams.map((stream) => stream.id)).toEqual([
      alpha.stream.id,
      beta.stream.id,
      gamma.stream.id
    ])
    expect(workspace.activeWorkstreamId).toBe(alpha.stream.id)

    manager.removeWorkstream(folder, gamma.stream.id)
    workspace = manager.getWorkspace(folder)!
    expect(workspace.workstreams.map((stream) => stream.id)).toEqual([alpha.stream.id, beta.stream.id])
    expect(fs.existsSync(path.join(folder, '.workstream', 'streams', gamma.stream.id, 'state.json'))).toBe(true)
    const manifestAfterRemove = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect((manifestAfterRemove.streams as Array<{ id: string }>).map((stream) => stream.id)).toContain(gamma.stream.id)
    expect(manager.inspectWorkspace(folder).existingWorkstreams.find((stream) => stream.id === gamma.stream.id)?.alreadyShown).toBe(false)

    manager.adoptWorkstreams(folder, [gamma.stream.id])
    workspace = manager.getWorkspace(folder)!
    expect(new Set(workspace.workstreams.map((stream) => stream.id))).toEqual(new Set([
      alpha.stream.id,
      beta.stream.id,
      gamma.stream.id
    ]))
  })

  it('refuses host-active switches while the active workstream has running workers', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'busy')
    const store = createStoredWorkspace(folder, 'Alpha')
    const alpha = store.createWorkstream({ name: 'Alpha', activate: true })
    const beta = store.createWorkstream({ name: 'Beta', activate: false })
    manager.createWorkspaceOneStep({
      root: folder,
      adoptWorkstreamIds: [alpha.stream.id],
      activateWorkstreamId: alpha.stream.id
    })

    const runDir = path.join(folder, '.workstream', 'streams', alpha.stream.id, 'runs', 'run-1')
    fs.mkdirSync(runDir, { recursive: true })
    writeJson(path.join(runDir, 'meta.json'), {
      workerId: 'worker-1',
      taskId: 'task-1',
      status: 'running'
    })

    expect(() => manager.adoptWorkstreams(folder, [beta.stream.id])).toThrow(/running or pending workers/)
    expect(readJson(path.join(folder, '.workstream', 'workstreams.json')).activeWorkstreamId).toBe(alpha.stream.id)
    expect(manager.inspectWorkspace(folder).existingWorkstreams.find((stream) => stream.id === beta.stream.id)?.alreadyShown).toBe(false)

    expect(() => manager.createWorkspaceOneStep({
      root: folder,
      workstreamName: 'Blocked'
    })).toThrow(/running or pending workers/)
    const manifestAfterRefusal = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect(manifestAfterRefusal.activeWorkstreamId).toBe(alpha.stream.id)
    expect((manifestAfterRefusal.streams as Array<{ name: string }>).map((stream) => stream.name)).toEqual(['Alpha', 'Beta'])

    writeJson(path.join(runDir, 'meta.json'), {
      workerId: 'worker-1',
      taskId: 'task-1',
      status: 'done'
    })
    manager.adoptWorkstreams(folder, [beta.stream.id])
    expect(readJson(path.join(folder, '.workstream', 'workstreams.json')).activeWorkstreamId).toBe(beta.stream.id)
    const created = manager.createWorkspaceOneStep({ root: folder, workstreamName: 'After' })
    expect(created.workstream.name).toBe('After')
    expect(created.workspace.workstreams.map((stream) => stream.name)).toEqual(['Alpha', 'Beta', 'After'])
  })

  it('shows only explicitly claimed streams on first direct adoption of an unregistered or hidden workspace', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'direct-adopt')
    const store = createStoredWorkspace(folder, 'Alpha')
    const alpha = store.createWorkstream({ name: 'Alpha', activate: true })
    const beta = store.createWorkstream({ name: 'Beta', activate: false })
    const gamma = store.createWorkstream({ name: 'Gamma', activate: false })

    manager.adoptWorkstreams(folder, [beta.stream.id])
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.workstreams.map((stream) => stream.id)).toEqual([beta.stream.id])
    expect(workspace.activeWorkstreamId).toBe(beta.stream.id)
    const firstInspection = manager.inspectWorkspace(folder)
    expect(Object.fromEntries(firstInspection.existingWorkstreams.map((stream) => [stream.id, stream.alreadyShown]))).toEqual({
      [alpha.stream.id]: false,
      [beta.stream.id]: true,
      [gamma.stream.id]: false
    })

    manager.adoptWorkstreams(folder, [alpha.stream.id, gamma.stream.id])
    workspace = manager.getWorkspace(folder)!
    expect(new Set(workspace.workstreams.map((stream) => stream.id))).toEqual(new Set([
      alpha.stream.id,
      beta.stream.id,
      gamma.stream.id
    ]))

    // A hidden workspace previously showing every stream must not reveal the
    // other streams again when it is explicitly re-adopted.
    manager.removeWorkspace(folder)
    manager.adoptWorkstreams(folder, [gamma.stream.id])
    workspace = manager.getWorkspace(folder)!
    expect(workspace.workstreams.map((stream) => stream.id)).toEqual([gamma.stream.id])
    expect(workspace.activeWorkstreamId).toBe(gamma.stream.id)
  })

  it('refuses icon updates when state.json is corrupt without overwriting it', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'corrupt-state')
    const store = createStoredWorkspace(folder, 'Alpha')
    const stream = store.createWorkstream({ name: 'Alpha', activate: true })
    const stateFile = path.join(folder, '.workstream', 'streams', stream.stream.id, 'state.json')
    const corrupt = '{"initialized": true, "title": "Alpha", broken'
    fs.writeFileSync(stateFile, corrupt)
    const before = fs.readFileSync(stateFile)

    expect(() => manager.setWorkstreamIdentity(folder, stream.stream.id, {
      icon: 'discussion',
      color: 'rose'
    })).toThrow(/state\.json.*corrupt/i)
    expect(fs.readFileSync(stateFile)).toEqual(before)
    expect(fs.readFileSync(stateFile, 'utf8')).toBe(corrupt)
  })

  it('refuses one-step creation when flat state.json is corrupt and preserves its bytes', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'corrupt-flat-create')
    const dataDir = path.join(folder, '.workstream')
    fs.mkdirSync(dataDir, { recursive: true })
    const stateFile = path.join(dataDir, 'state.json')
    const corrupt = '{"initialized": true, "title": "Broken", "tasks": ['
    fs.writeFileSync(stateFile, corrupt)
    const before = fs.readFileSync(stateFile)

    expect(() => manager.createWorkspaceOneStep({
      root: folder,
      workstreamName: 'Should Not Overwrite'
    })).toThrow(/state\.json.*corrupt/i)
    expect(fs.readFileSync(stateFile)).toEqual(before)
    expect(fs.readFileSync(stateFile, 'utf8')).toBe(corrupt)
    expect(fs.existsSync(path.join(dataDir, 'workstreams.json'))).toBe(false)
    expect(manager.listWorkspaces().some((workspace) => workspace.root === folder)).toBe(false)
  })

  it('adopts multiple selected workstreams in one request and keeps unselected ones adoptable', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'multi-adopt')
    const store = createStoredWorkspace(folder, 'Alpha')
    const alpha = store.createWorkstream({ name: 'Alpha', activate: true })
    const beta = store.createWorkstream({ name: 'Beta', activate: false })
    const gamma = store.createWorkstream({ name: 'Gamma', activate: false })

    const adopted = manager.createWorkspaceOneStep({
      root: folder,
      adoptWorkstreamIds: [alpha.stream.id, beta.stream.id],
      activateWorkstreamId: beta.stream.id
    })
    expect(adopted.workspace.workstreams.map((stream) => stream.id)).toEqual([
      alpha.stream.id,
      beta.stream.id
    ])
    expect(adopted.workspace.activeWorkstreamId).toBe(beta.stream.id)
    const inspection = manager.inspectWorkspace(folder)
    expect(Object.fromEntries(inspection.existingWorkstreams.map((stream) => [stream.id, stream.alreadyShown]))).toEqual({
      [alpha.stream.id]: true,
      [beta.stream.id]: true,
      [gamma.stream.id]: false
    })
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
  it('adds/removes authorized remote repositories and removes a workspace from the list without deleting files', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/shared'])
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
    expect(() => manager.addWorkspaceRepo(folder, { path: extra }))
      .toThrow(/local repository folders is not supported/i)
    expect(manager.getWorkspace(folder)!.repos).toEqual([])

    manager.addWorkspaceRepo(folder, { github: { owner: 'org', repo: 'shared' } })
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0]).toMatchObject({ name: 'shared', github: { owner: 'org', repo: 'shared' } })
    expect(workspace.githubRepos).toEqual(['org/shared'])

    manager.addWorkspaceRepo(folder, { github: { owner: 'org', repo: 'shared' } })
    expect(manager.getWorkspace(folder)!.repos).toHaveLength(1)

    manager.removeWorkspaceRepo(folder, 'org/shared')
    expect(manager.getWorkspace(folder)!.repos).toEqual([])

    const manifestPath = path.join(folder, '.workstream', 'workstreams.json')
    expect(fs.existsSync(manifestPath)).toBe(true)
    const afterRemove = manager.removeWorkspace(folder)
    expect(afterRemove.some((item) => item.root === folder)).toBe(false)
    expect(manager.getWorkspace(folder)).toBeNull()
    expect(fs.existsSync(manifestPath)).toBe(true)
  })

  it('rejects external local path additions that would bypass remote repository authorization', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/allowed'])
    const folder = path.join(root, 'path-guard')
    fs.mkdirSync(folder, { recursive: true })
    manager.createWorkspaceOneStep({ root: folder, repoIds: [], workstreamName: 'Guarded' })
    const external = path.join(root, 'external-checkout')
    fs.mkdirSync(external, { recursive: true })
    execFileSync('git', ['-C', external, 'init', '-q', '-b', 'main'], { stdio: 'pipe' })
    execFileSync('git', ['-C', external, 'remote', 'add', 'origin', 'git@github.com:org/unlisted.git'], { stdio: 'pipe' })

    expect(() => manager.addWorkspaceRepo(folder, { path: external }))
      .toThrow(/local repository folders is not supported/i)
    expect(() => manager.addWorkspaceRepo(folder, {
      path: external,
      github: { owner: 'org', repo: 'unlisted', accountLogin: 'alice' }
    })).toThrow(/local repository folders is not supported/i)
    expect(() => manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'unlisted', accountLogin: 'alice' }
    })).toThrow(/authorized repository catalog/i)
    expect(manager.getWorkspace(folder)!.repos).toEqual([])
  })

  it('creates workspaces with remote repositories atomically and preserves manifest color and remote metadata', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org-a/web'])
    grantRepos(db, 'bob', ['org-b/api'])
    const folder = path.join(root, 'atomic-remote')
    fs.mkdirSync(folder, { recursive: true })
    const result = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Remote',
      remoteRepos: [
        {
          name: 'web',
          github: { owner: 'org-a', repo: 'web', accountLogin: 'alice', provider: 'github' }
        },
        {
          github: { owner: 'org-b', repo: 'api', accountLogin: 'bob', provider: 'github' }
        }
      ]
    })
    expect(result.workspace.repos.map((repo) => repo.id)).toEqual(['org-a-web', 'org-b-api'])
    expect(result.workspace.repos.map((repo) => repo.path)).toEqual([undefined, undefined])
    expect(result.workspace.repos[0].github).toMatchObject({
      owner: 'org-a',
      repo: 'web',
      accountLogin: 'alice',
      provider: 'github'
    })
    expect(result.workspace.githubRepos).toEqual(['org-a/web', 'org-b/api'])
    expect(manager.repoAccountLogins(folder)).toEqual({
      'org-a/web': 'alice',
      'org-b/api': 'bob'
    })
    expect(manager.repoAccountLogins()).toMatchObject({
      'org-a/web': 'alice',
      'org-b/api': 'bob'
    })

    const manifestPath = path.join(folder, '.workstream', 'workstreams.json')
    const manifestBefore = readJson(manifestPath)
    manifestBefore.color = 'teal'
    writeJson(manifestPath, manifestBefore)

    manager.renameWorkspace(folder, 'Renamed Workspace')
    const streamId = result.workstream.id
    manager.renameWorkstream(folder, streamId, 'Renamed Stream')
    manager.setWorkspaceIdentity(folder, { icon: 'terminal' })

    const manifestAfter = readJson(manifestPath)
    expect(manifestAfter.name).toBe('Renamed Workspace')
    expect(manifestAfter.color).toBe('teal')
    expect(manifestAfter.icon).toBe('terminal')
    const repos = manifestAfter.repos as Array<{
      path?: string
      github?: { owner: string; repo: string; accountLogin?: string; provider?: string }
    }>
    expect(repos[0].path).toBeUndefined()
    expect(repos[0].github).toMatchObject({
      owner: 'org-a',
      repo: 'web',
      accountLogin: 'alice',
      provider: 'github'
    })
    const streams = manifestAfter.streams as Array<{ id: string; name: string }>
    expect(streams.find((stream) => stream.id === streamId)?.name).toBe('Renamed Stream')
    const state = readJson(path.join(folder, '.workstream', 'streams', streamId, 'state.json'))
    expect(state.title).toBe('Renamed Stream')
  })

  it('distinguishes remote repositories by normalized owner/repo even when short names and paths collide', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org-a/api'])
    grantRepos(db, 'bob', ['org-b/api'])
    const folder = path.join(root, 'remote-repos')
    fs.mkdirSync(folder, { recursive: true })
    manager.createWorkspaceOneStep({ root: folder, repoIds: [], workstreamName: 'Remote' })

    manager.addWorkspaceRepo(folder, { github: { owner: 'org-a', repo: 'api' } })
    manager.addWorkspaceRepo(folder, { github: { owner: 'org-b', repo: 'api' } })
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.repos.map((repo) => repo.id)).toEqual(['org-a-api', 'org-b-api'])
    expect(workspace.repos.map((repo) => repo.path)).toEqual([undefined, undefined])
    expect(workspace.githubRepos).toEqual(['org-a/api', 'org-b/api'])

    manager.addWorkspaceRepo(folder, { github: { owner: 'ORG-A', repo: 'API' } })
    expect(manager.getWorkspace(folder)!.repos).toHaveLength(2)

    const localFolder = path.join(root, 'local-remote-ids')
    fs.mkdirSync(localFolder, { recursive: true })
    manager.createWorkspaceOneStep({ root: localFolder, repoIds: [], workstreamName: 'Local Remote' })
    const localA = path.join(localFolder, 'checkout-a')
    const localB = path.join(localFolder, 'checkout-b')
    for (const [dir, remote] of [
      [localA, 'git@github.com:org-a/api.git'],
      [localB, 'git@github.com:org-b/api.git']
    ] as const) {
      fs.mkdirSync(dir, { recursive: true })
      execFileSync('git', ['-C', dir, 'init', '-q', '-b', 'main'], { stdio: 'pipe' })
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote], { stdio: 'pipe' })
    }
    // Historical manifests may still contain multiple local checkouts with colliding short names.
    const legacyManifestPath = path.join(localFolder, '.workstream', 'workstreams.json')
    const legacyManifest = readJson(legacyManifestPath)
    legacyManifest.repos = [
      {
        id: 'org-a-api',
        name: 'api',
        path: 'checkout-a',
        github: { owner: 'org-a', repo: 'api', provider: 'github' }
      },
      {
        id: 'org-b-api',
        name: 'api',
        path: 'checkout-b',
        github: { owner: 'org-b', repo: 'api', provider: 'github' }
      }
    ]
    writeJson(legacyManifestPath, legacyManifest)
    workspace = manager.getWorkspace(localFolder)!
    expect(workspace.repos.map((repo) => repo.id)).toEqual(['org-a-api', 'org-b-api'])
    expect(workspace.repos.map((repo) => repo.path)).toEqual(['checkout-a', 'checkout-b'])
    expect(workspace.githubRepos).toEqual(['org-a/api', 'org-b/api'])
  })

  it('preserves main checkout path, switches accounts in place, and survives unlinking the remote', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/shared'])
    grantRepos(db, 'bob', ['org/shared'])

    const folder = path.join(root, 'main-checkout')
    initRealGitCheckout(folder, 'git@github.com:org/shared.git')
    const inspection = manager.inspectWorkspace(folder)
    expect(inspection.repos).toHaveLength(1)
    expect(inspection.repos[0]).toMatchObject({ path: '.', github: { owner: 'org', repo: 'shared' } })
    const created = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [inspection.repos[0].id],
      workstreamName: 'Main'
    })
    expect(created.workspace.repos[0].path).toBe('.')

    manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })
    let workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })
    expect(listLocalWorkspaceRepos(folder).map((repo) => repo.path)).toEqual(['.'])
    expect(resolveTargetRepo(folder, workspace.repos[0].id).capabilities.hasGitWorktree).toBe(true)

    manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'bob' }
    })
    workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'shared', accountLogin: 'bob' }
    })
    expect(resolveTargetRepo(folder, workspace.repos[0].id).capabilities.hasGitWorktree).toBe(true)

    manager.removeWorkspaceRepo(folder, workspace.repos[0].id)
    workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0].path).toBe('.')
    expect(workspace.repos[0].github).toBeUndefined()
    expect(workspace.githubRepos).toEqual([])
    expect(listLocalWorkspaceRepos(folder)).toHaveLength(1)
    expect(resolveTargetRepo(folder, workspace.repos[0].id).capabilities.hasGitWorktree).toBe(true)

    manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })
    workspace = manager.getWorkspace(folder)!
    expect(workspace.repos).toHaveLength(1)
    expect(workspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })
    expect(resolveTargetRepo(folder, workspace.repos[0].id).capabilities.hasGitWorktree).toBe(true)
    const manifest = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect((manifest.repos as Array<{ path?: string }>)[0].path).toBe('.')

    const bareFolder = path.join(root, 'bare-checkout')
    initRealGitCheckout(bareFolder, 'https://github.com/org/shared.git')
    manager.createWorkspaceOneStep({
      root: bareFolder,
      repoIds: [],
      workstreamName: 'Bare'
    })
    expect(manager.getWorkspace(bareFolder)!.repos).toEqual([])
    manager.addWorkspaceRepo(bareFolder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'bob' }
    })
    const bareWorkspace = manager.getWorkspace(bareFolder)!
    expect(bareWorkspace.repos).toHaveLength(1)
    expect(bareWorkspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'shared', accountLogin: 'bob' }
    })
    expect(resolveTargetRepo(bareFolder, bareWorkspace.repos[0].id).capabilities.hasGitWorktree).toBe(true)

    const createRemoteFolder = path.join(root, 'create-remote-checkout')
    initRealGitCheckout(createRemoteFolder, 'git@github.com:org/shared.git')
    const createdRemote = manager.createWorkspaceOneStep({
      root: createRemoteFolder,
      repoIds: [],
      workstreamName: 'Create Remote',
      remoteRepos: [{
        github: { owner: 'org', repo: 'shared', accountLogin: 'bob', provider: 'github' }
      }]
    })
    expect(createdRemote.workspace.repos).toHaveLength(1)
    expect(createdRemote.workspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'shared', accountLogin: 'bob' }
    })
    expect(resolveTargetRepo(
      createRemoteFolder,
      createdRemote.workspace.repos[0].id
    ).capabilities.hasGitWorktree).toBe(true)
  })

  it('preserves an existing main checkout when creating or adopting a workstream with no repos selected', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/shared'])
    const folder = path.join(root, 'preserve-main-checkout')
    initRealGitCheckout(folder, 'git@github.com:org/shared.git')
    const inspection = manager.inspectWorkspace(folder)
    const mainRepoId = inspection.repos[0].id
    manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [mainRepoId],
      workstreamName: 'Main'
    })
    manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })

    const created = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Second'
    })
    expect(created.workspace.repos).toHaveLength(1)
    expect(created.workspace.repos[0]).toMatchObject({ id: mainRepoId, path: '.' })
    expect(created.workspace.repos[0].github).toBeUndefined()
    expect(created.workspace.githubRepos).toEqual([])
    expect(resolveTargetRepo(folder, mainRepoId).capabilities.hasGitWorktree).toBe(true)

    manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })
    db.setAccountEnabled('alice', false)
    expect(manager.repoAccountLogins(folder)).toEqual({})
    db.setAccountEnabled('alice', true)
    const store = new WorkstreamStore({
      workspaceRoot: folder,
      createIfMissing: false,
      followProjectHost: true
    })
    const hidden = store.createWorkstream({ name: 'Adoptable', activate: false })
    expect(manager.inspectWorkspace(folder).existingWorkstreams.find((stream) => stream.id === hidden.stream.id)?.alreadyShown)
      .toBe(false)
    const adopted = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      adoptWorkstreamIds: [hidden.stream.id],
      activateWorkstreamId: hidden.stream.id
    })
    expect(adopted.workstream.id).toBe(hidden.stream.id)
    expect(adopted.workspace.repos).toHaveLength(1)
    expect(adopted.workspace.repos[0]).toMatchObject({ id: mainRepoId, path: '.' })
    expect(adopted.workspace.repos[0].github).toBeUndefined()
    expect(adopted.workspace.githubRepos).toEqual([])
    expect(resolveTargetRepo(folder, mainRepoId).capabilities.hasGitWorktree).toBe(true)
    expect((readJson(path.join(folder, '.workstream', 'workstreams.json')).repos as Array<{ path?: string }>)[0].path)
      .toBe('.')
  })

  it('does not auto-link unauthorized subdirectory GitHub remotes on new workspaces', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/allowed'])

    const folder = path.join(root, 'auto-detected-subdir')
    fs.mkdirSync(folder, { recursive: true })
    const unauthorizedChild = path.join(folder, 'private-child')
    initRealGitCheckout(unauthorizedChild, 'git@github.com:org/unlisted.git')
    const inspection = manager.inspectWorkspace(folder)
    expect(inspection.repoDetection).toBe('single')
    expect(inspection.repos[0]).toMatchObject({ path: 'private-child' })
    expect(inspection.repos[0].github).toBeUndefined()

    const unauthorized = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [inspection.repos[0].id],
      workstreamName: 'Private Child'
    })
    expect(unauthorized.workspace.repos).toHaveLength(1)
    expect(unauthorized.workspace.repos[0]).toMatchObject({
      path: 'private-child'
    })
    expect(unauthorized.workspace.repos[0].github).toBeUndefined()
    expect(unauthorized.workspace.githubRepos).toEqual([])
    expect(manager.repoAccountLogins(folder)).toEqual({})
    const manifest = readJson(path.join(folder, '.workstream', 'workstreams.json'))
    expect((manifest.repos as Array<{ github?: unknown }>)[0].github).toBeUndefined()

    // Auto-detection never links a subdirectory GitHub remote, even when the
    // repository is in an authorized catalog; explicit selection does.
    const authorizedFolder = path.join(root, 'authorized-subdir')
    fs.mkdirSync(authorizedFolder, { recursive: true })
    const allowedChild = path.join(authorizedFolder, 'allowed-child')
    initRealGitCheckout(allowedChild, 'git@github.com:org/allowed.git')
    const allowedInspection = manager.inspectWorkspace(authorizedFolder)
    expect(allowedInspection.repos[0].github).toBeUndefined()
    const authorized = manager.createWorkspaceOneStep({
      root: authorizedFolder,
      repoIds: [allowedInspection.repos[0].id],
      workstreamName: 'Allowed Child',
      remoteRepos: [{
        github: { owner: 'org', repo: 'allowed', accountLogin: 'alice', provider: 'github' }
      }]
    })
    expect(authorized.workspace.repos).toHaveLength(1)
    expect(authorized.workspace.repos[0]).toMatchObject({
      path: 'allowed-child',
      github: { owner: 'org', repo: 'allowed', accountLogin: 'alice' }
    })
    expect(authorized.workspace.githubRepos).toEqual(['org/allowed'])

    // The workspace's own main checkout keeps its local path and remote metadata.
    const mainFolder = path.join(root, 'main-auto-link')
    initRealGitCheckout(mainFolder, 'git@github.com:org/main.git')
    const mainInspection = manager.inspectWorkspace(mainFolder)
    const main = manager.createWorkspaceOneStep({
      root: mainFolder,
      repoIds: [mainInspection.repos[0].id],
      workstreamName: 'Main Auto'
    })
    expect(main.workspace.repos[0]).toMatchObject({
      path: '.',
      github: { owner: 'org', repo: 'main' }
    })
  })

  it('only accepts newly linked remote repositories from enabled authorized account catalogs', async () => {
    const { root, db, manager } = await setup()
    grantRepos(db, 'alice', ['org/allowed'])
    grantRepos(db, 'disabled', ['org/disabled'], false)

    const rejectedFolder = path.join(root, 'rejected-remote')
    fs.mkdirSync(rejectedFolder, { recursive: true })
    expect(() => manager.createWorkspaceOneStep({
      root: rejectedFolder,
      repoIds: [],
      workstreamName: 'Rejected',
      remoteRepos: [{ github: { owner: 'org', repo: 'unlisted', accountLogin: 'alice' } }]
    })).toThrow(/authorized repository catalog/i)
    expect(manager.getWorkspace(rejectedFolder)).toBeNull()
    expect(fs.existsSync(path.join(rejectedFolder, '.workstream', 'workstreams.json'))).toBe(false)

    const folder = path.join(root, 'authorized-remote')
    fs.mkdirSync(folder, { recursive: true })
    const created = manager.createWorkspaceOneStep({
      root: folder,
      repoIds: [],
      workstreamName: 'Authorized',
      remoteRepos: [{ github: { owner: 'Org', repo: 'Allowed', accountLogin: 'alice' } }]
    })
    expect(created.workspace.githubRepos).toEqual(['Org/Allowed'])

    expect(() => manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'disabled', accountLogin: 'disabled' }
    })).toThrow(/not authorized for account disabled/i)
    expect(() => manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'allowed', accountLogin: 'bob' }
    })).toThrow(/not authorized for account bob/i)
    expect(() => manager.addWorkspaceRepo(folder, {
      github: { owner: 'org', repo: 'unknown' }
    })).toThrow(/authorized repository catalog/i)

    // Historical manifest entries stay readable even after their authorized account is removed.
    db.removeAccount('alice')
    expect(manager.getWorkspace(folder)?.repos[0]).toMatchObject({
      name: 'Allowed',
      github: { owner: 'Org', repo: 'Allowed', accountLogin: 'alice' }
    })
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

  it('excludes empty and unrelated folders from relocation candidates', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'relocate-me')
    fs.mkdirSync(folder, { recursive: true })
    manager.createWorkspaceOneStep({ root: folder, repoIds: [], workstreamName: 'Move' })

    const emptyLookalike = path.join(root, 'home', 'dev', 'relocate-me')
    fs.mkdirSync(emptyLookalike, { recursive: true })
    const unrelated = path.join(root, 'unrelated')
    createStoredWorkspace(unrelated, 'Other').createWorkstream({ name: 'Elsewhere', activate: true })

    const moved = path.join(root, 'relocate-me-moved')
    fs.renameSync(folder, moved)
    const candidates = manager.relocationCandidates(folder)
    expect(candidates).toContain(moved)
    expect(candidates).not.toContain(emptyLookalike)
    expect(candidates).not.toContain(unrelated)
  })

  it('keeps the original registration and cache when relocation validation fails', async () => {
    const { root, manager } = await setup()
    const folder = path.join(root, 'relocate-guard')
    fs.mkdirSync(folder, { recursive: true })
    manager.createWorkspaceOneStep({ root: folder, repoIds: [], workstreamName: 'Guarded' })
    manager.setWorkspaceIdentity(folder, { icon: 'terminal', color: 'teal' })

    const emptyTarget = path.join(root, 'empty-target')
    fs.mkdirSync(emptyTarget, { recursive: true })
    const unrelatedTarget = path.join(root, 'unrelated-target')
    createStoredWorkspace(unrelatedTarget, 'Unrelated').createWorkstream({ name: 'Other', activate: true })

    const moved = path.join(root, 'relocate-guard-moved')
    fs.renameSync(folder, moved)
    expect(() => manager.relocateWorkspace(folder, emptyTarget)).toThrow(/not an initialized workspace|unreadable|no workstream/i)
    expect(() => manager.relocateWorkspace(folder, unrelatedTarget)).toThrow(/does not match this workspace|belongs to another workspace/i)

    const stillRegistered = manager.listWorkspaces().find((workspace) => workspace.root === folder)
    expect(stillRegistered).toMatchObject({ name: 'relocate-guard', missing: true, icon: 'terminal', color: 'teal' })
    expect(manager.listWorkspaces().some((workspace) => workspace.root === moved)).toBe(false)

    const result = manager.relocateWorkspace(folder, moved)
    expect(result.root).toBe(moved)
    expect(manager.getWorkspace(moved)?.workstreams[0].name).toBe('Guarded')
    expect(manager.getWorkspace(moved)).toMatchObject({ icon: 'terminal', color: 'teal' })
  })
})

describe('WorkspaceManager host registries and corruption isolation', () => {
  it('discovers top-level array registries from all four host layouts', async () => {
    const { root, db } = await setup()
    const home = path.join(root, 'host-home')
    fs.mkdirSync(home, { recursive: true })
    const hostDirs = [
      path.join(home, '.gemini', 'antigravity', 'plugin_data', 'harness-workstream'),
      path.join(home, '.gemini', 'config', 'plugin-data', 'harness-workstream'),
      path.join(home, '.config', 'harness-workstream', 'grok-bot'),
      path.join(home, '.claude', 'plugins', 'data', 'claude-plugin'),
      path.join(home, '.codex', 'plugins', 'data', 'agent-plugins', 'codex-plugin')
    ]
    const roots: string[] = []
    hostDirs.forEach((hostDir, index) => {
      const folder = path.join(root, `host-ws-${index}`)
      createStoredWorkspace(folder, `Host ${index}`).createWorkstream({ name: `Host ${index}`, activate: true })
      registerKnownProject(hostDir, { workspaceRoot: folder, title: `Host ${index}` })
      const registry = JSON.parse(fs.readFileSync(path.join(hostDir, 'projects.json'), 'utf8')) as unknown
      expect(Array.isArray(registry)).toBe(true)
      roots.push(folder)
    })

    const manager = new WorkspaceManager(db, { homeDir: home })
    const discovered = manager.listWorkspaces().map((workspace) => workspace.root)
    for (const expected of roots) expect(discovered).toContain(expected)
  })

  it('keeps listing healthy workspaces when one registered manifest is corrupt', async () => {
    const { root, manager, registryDir } = await setup()
    const corrupt = path.join(root, 'corrupt-workspace')
    fs.mkdirSync(path.join(corrupt, '.workstream'), { recursive: true })
    fs.writeFileSync(path.join(corrupt, '.workstream', 'workstreams.json'), '{ not valid json')
    const healthy = path.join(root, 'healthy-workspace')
    createStoredWorkspace(healthy, 'Healthy').createWorkstream({ name: 'Healthy', activate: true })
    writeJson(path.join(registryDir, 'projects.json'), [
      { workspaceRoot: corrupt, title: 'Corrupt' },
      { workspaceRoot: healthy, title: 'Healthy' }
    ])

    const listed = manager.listWorkspaces()
    expect(listed.some((workspace) => workspace.root === healthy)).toBe(true)
    expect(listed.some((workspace) => workspace.root === corrupt)).toBe(false)
  })
})
