import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { inspectDirectory, registryDirs } from '../src/main/local-projects'
import { WorkstreamBridge } from '../src/main/workstream-bridge'
import { sidebarProjects } from '../src/shared/project-navigation'

describe('local project discovery and recovery', () => {
  let dir: string
  let db: RailDatabase
  let bridge: WorkstreamBridge
  let registries: string[]

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'rail-local-')))
    vi.stubEnv('WORKSTREAM_DATA_DIR', join(dir, 'rail'))
    db = new RailDatabase(join(dir, 'rail.db'))
    await db.init()
    registries = [
      join(dir, '.claude/plugins/data/harness-workstream-inline'),
      join(dir, '.gemini/config/plugin-data/harness-workstream'),
      join(dir, '.config/harness-workstream/grok-bot'),
      join(dir, '.config/harness-workstream/codex')
    ]
    for (const path of registries) mkdirSync(path, { recursive: true })
    bridge = new WorkstreamBridge(db, () => {}, () => registryDirs(dir, {}))
  })

  afterEach(() => {
    bridge.dispose()
    db.close()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  function state(root: string, extra = {}) {
    mkdirSync(join(root, '.workstream'), { recursive: true })
    writeFileSync(join(root, '.workstream/state.json'), JSON.stringify({ workspaceRoot: root, initialized: true, ...extra }))
  }

  function checkout(name: string, repo: string) {
    const path = join(dir, name)
    execFileSync('git', ['init', '-q', '-b', 'main', path])
    execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'git@github.com:' + repo + '.git'])
    return path
  }

  it('uses the GitHub avatar endpoint offline without overwriting a known avatar', () => {
    db.upsertAccount({ login: 'example', source: 'gh' })
    expect(db.listAccounts()[0].avatarUrl).toBe('https://github.com/example.png?size=48')
    db.upsertAccount({ login: 'example', source: 'gh', avatarUrl: 'https://example.com/avatar' })
    db.upsertAccount({ login: 'example', source: 'gh' })
    expect(db.listAccounts()[0].avatarUrl).toBe('https://example.com/avatar')
  })

  it('reads four registries without creating layout, deduplicates aliases and respects local removal', () => {
    const network = vi.spyOn(globalThis, 'fetch')
    const shared = join(dir, 'shared')
    const alias = join(dir, 'alias')
    state(shared, { title: 'Shared' })
    symlinkSync(shared, alias, 'dir')
    registries.forEach((registry, i) => {
      const root = join(dir, String(i))
      state(root)
      writeFileSync(join(registry, 'projects.json'), JSON.stringify([
        { workspaceRoot: root }, { workspaceRoot: i ? shared : alias },
        null, { workspaceRoot: 'relative' }, { workspaceRoot: join(dir, 'empty') }
      ]))
    })
    const roots = bridge.listLocalProjects().map(p => p.workspaceRoot)
    expect(roots.sort()).toEqual(['0', '1', '2', '3', 'shared'].map(name => join(dir, name)))
    expect(db.listLocalWorkstreamProjects()).toEqual([])
    expect(existsSync(join(shared, '.workstream/tasks'))).toBe(false)
    bridge.removeLocalProject(shared)
    expect(bridge.listLocalProjects().length).toBe(4)
    writeFileSync(join(registries[0], 'projects.json'), '{')
    expect(bridge.listLocalProjects().length).toBe(3)
    expect(network).not.toHaveBeenCalled()
  })

  it('keeps native tasks and a linked board separate, suppressing unbound cached boards', async () => {
    const root = checkout('project', 'org/demo')
    await bridge.createPrivate(root, 'Private')
    expect(existsSync(join(root, '.workstream/state.json'))).toBe(true)
    db.setRepoLocalPath('Org/Demo', root)
    db.replaceAccountProjects('org', ['linked', 'elsewhere'].map(id => ({
      id, number: 1, title: id, url: '', shortDescription: '', closed: false, updatedAt: '',
      fields: [], statusFieldId: null, priorityFieldId: null
    })))
    db.setProjectDefaultRepo('linked', 'R', 'Org/Demo')
    const groups = () => sidebarProjects(bridge.listLocalProjects(), db.listProjects(), db.listRepoLocalPaths(), ['org'])
    expect(groups().local.map(p => p.name)).toEqual(['Private'])
    expect(groups().boards.map(p => p.id)).toEqual(['linked'])
    state(root, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectId: 'linked', projectNumber: 1
    } })
    expect(groups().local).toEqual([])
    expect(groups().hosts.size).toBe(0)
    db.setRepoLocalPath('org/demo', null)
    expect(groups().hosts.get('org')?.[0].workspaceRoot).toBe(root)
    await expect(bridge.createPrivate(root, 'Overwrite')).rejects.toThrow()
  })

  it('suggests moved private roots and changes the registry only on confirmation', async () => {
    const root = join(dir, 'old')
    const moved = join(dir, 'renamed')
    mkdirSync(root)
    await bridge.createPrivate(root, 'Demo')
    renameSync(root, moved)
    expect(await bridge.recoveries()).toEqual([{ path: root, name: 'Demo', candidates: [moved] }])
    expect(db.listLocalWorkstreamProjects()[0].workspaceRoot).toBe(root)
    await bridge.repair(root, moved)
    expect(bridge.listLocalProjects().map(p => p.workspaceRoot)).toEqual([moved])
    expect(await bridge.recoveries()).toEqual([])
    await expect(bridge.repair(root, moved)).rejects.toThrow()
  })

  it('validates main and rechecks origin when accepting a GitHub replacement', async () => {
    const root = join(dir, 'gone')
    const moved = checkout('renamed', 'Org/Demo')
    const wrong = checkout('demo', 'other/demo')
    db.setRepoLocalPath('org/demo', root)
    expect((await bridge.recoveries())[0].candidates).toEqual([moved])
    await expect(bridge.repair(root, wrong, 'org/demo')).rejects.toThrow()
    expect(db.getRepoLocalPath('org/demo')).toBe(root)
    execFileSync('git', ['-C', moved, 'symbolic-ref', 'HEAD', 'refs/heads/topic'])
    await expect(inspectDirectory(moved)).rejects.toThrow()
    execFileSync('git', ['-C', moved, 'symbolic-ref', 'HEAD', 'refs/heads/main'])
    await bridge.repair(root, moved, 'org/demo')
    expect(db.getRepoLocalPath('org/demo')).toBe(moved)
  })
})
