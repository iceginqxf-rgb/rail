import { GitHubProjectSync } from '@rail/core/github/github-sync'
import * as storage from '@rail/core/storage'
import { WorkstreamStore } from '@rail/core/storage'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GH_EXEC_ENV } from '../src/main/gh-auth'
import { RailDatabase } from '../src/main/db'
import { hasLocalBinding, inspectDirectory, recoveryCandidates, registryDirs } from '../src/main/local-projects'
import { migrateStoredProjectIcon } from '../src/main/project-icons'
import { WorkstreamBridge, WorkstreamWatcher } from '../src/main/workstream-bridge'
import { currentHostEntry, hostEntry, initialBoardChoice, retainedWorkspace, sidebarProjects } from '../src/shared/project-navigation'

vi.mock('@rail/core/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@rail/core/storage')>()
  return { ...actual, relocateKnownProject: vi.fn() }
})

describe('local project discovery and recovery', () => {
  const desktopPath = GH_EXEC_ENV.PATH
  let dir: string
  let db: RailDatabase
  let bridge: WorkstreamBridge
  let registries: string[]

  beforeEach(async () => {
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'rail-local-')))
    vi.stubEnv('WORKSTREAM_DATA_DIR', join(dir, 'rail'))
    const actualStorage = await vi.importActual<typeof import('@rail/core/storage')>('@rail/core/storage')
    vi.mocked(storage.relocateKnownProject).mockImplementation(actualStorage.relocateKnownProject)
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
    GH_EXEC_ENV.PATH = desktopPath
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
    expect(groups().boards).toEqual([])
    state(root, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectId: 'linked', projectNumber: 1
    } })
    expect(groups().local.map(p => p.name)).toEqual(['Private'])
    expect(groups().boards.map(p => p.id)).toEqual(['linked'])
    const board = groups().boards[0]
    expect(hasLocalBinding(board, db.listRepoLocalPaths())).toBe(true)
    for (const changes of [{ id: 'other' }, { number: 2 }, { accountLogin: 'wrong' }]) {
      expect(hasLocalBinding({ ...board, ...changes }, db.listRepoLocalPaths())).toBe(false)
    }
    expect(groups().hosts.size).toBe(0)
    db.setRepoLocalPath('org/demo', null)
    expect(groups().hosts.get('org')?.[0].workspaceRoot).toBe(root)
    await bridge.createPrivate(root, 'Private')
    expect(groups().hosts.get('org')).toHaveLength(1)
    expect(groups().local).toHaveLength(1)
  })

  it('isolates shared workspace tasks, inbox writes and brief reads across both switch directions', async () => {
    const root = checkout('both', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.initializeProject('Project title')
    const local = store.createTask({ title: 'Private task' })
    const binding = { enabled: true, owner: 'org', repo: 'demo', projectId: 'PVT_BOARD',
      projectNumber: 3, statusFieldId: 'S', statusColumns: [{ name: 'Todo', id: 'T' }], autoSyncOnTaskUpdate: false }
    store.saveState({ taskSource: 'github_project', githubProject: binding })
    const remote = store.createTask({ title: 'GitHub task' })
    for (const task of [local, remote]) {
      mkdirSync(join(store.sharedDir, task.id), { recursive: true })
      writeFileSync(join(store.sharedDir, task.id, 'notes.txt'), task.title)
    }
    const attention = (taskId: string) => store.addAttentionItem({ taskId, note: 'Check', target: 'plan' })
    const a = attention(local.id)
    const b = attention(remote.id)
    const question = store.queueQuestions({ taskId: remote.id, questions: [
      { header: 'Test', question: 'Ready?', options: ['Yes', 'No'], context: '' }
    ] })
    expect(await inspectDirectory(root)).toMatchObject({
      name: 'Project title', binding: { id: 'PVT_BOARD', number: 3, repo: 'org/demo' }
    })
    for (const enabled of [true, false, true]) {
      store.saveState({ taskSource: enabled ? 'github_project' : 'native',
        githubProject: { ...binding, enabled, owner: enabled ? 'org' : undefined, repo: enabled ? 'demo' : undefined,
          previousRepo: 'org/demo' } })
      const groups = sidebarProjects(bridge.listLocalProjects(), [], {}, ['org'])
      expect(groups.local.map(w => w.workspaceRoot)).toEqual([root])
      const host = groups.hosts.get('org')![0]
      expect(host.workspaceRoot).toBe(root)
      const key = hostEntry(host.hostBoard!)
      for (const [id, task] of [[undefined, local], [key, remote]] as const) {
        const snap = await bridge.callTool(root, 'app_get_snapshot', {}, id)
        expect(snap.structuredContent).toMatchObject({ tasks: [{ id: task.id }], state: { taskSource: task.taskSource } })
        const file = join(store.sharedDir, task.id, 'notes.txt')
        expect(snap.structuredContent).toMatchObject({ sharedFiles: [{ absolutePath: file }] })
        expect(bridge.resolveLocalPath(root, file, id)).toBe(file)
        const other = id ? undefined : key
        expect(() => bridge.resolveLocalPath(root, file, other)).toThrow()
        expect((await bridge.callTool(root, 'app_read_file', { path: file }, other)).isError).toBe(true)
        expect(bridge.getProjectBrief(root, id).activeTasks.map(t => t.id)).toEqual([task.id])
        expect((await bridge.callTool(root, 'app_dismiss_attention', { id: id ? a.id : b.id }, id)).isError).toBe(true)
      }
      expect(store.getState().taskSource).toBe(enabled ? 'github_project' : 'native')
    }
    const key = hostEntry(bridge.listLocalProjects()[0].hostBoard!)
    const args = { questionSetId: question.id, answers: [{ header: 'Test', question: 'Ready?', answer: 'Yes' }] }
    expect((await bridge.callTool(root, 'app_answer_question', args)).isError).toBe(true)
    expect((await bridge.callTool(root, 'app_answer_question', args, key)).isError).toBeFalsy()
    expect((await bridge.callTool(root, 'app_dismiss_attention', { id: a.id })).isError).toBeFalsy()
    expect((await bridge.callTool(root, 'app_dismiss_attention', { id: b.id }, key)).isError).toBeFalsy()
    expect(bridge.getGlobalInbox().totalPending).toBe(0)
  })

  it('reopens the same GitHub tasks and subscription after a host unbinds an open desktop board', async () => {
    const root = checkout('open', 'team/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.bindGitHubProject({ enabled: true, owner: 'team', repo: 'demo', projectOwner: 'alice',
      projectId: 'P1', projectNumber: 7, autoSyncOnTaskUpdate: false }, 'Demo')
    const task = store.createTask({ title: 'GitHub task' })
    db.setRepoLocalPath('team/demo', root)
    db.replaceAccountProjects('alice', [{ id: 'P1', number: 7, title: 'Demo', url: '', shortDescription: '',
      closed: false, updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null }])
    db.setProjectDefaultRepo('P1', 'R', 'team/demo')
    const project = db.listProjects()[0]
    const before = bridge.listLocalProjects()
    bridge.watchProject(root, project.id)
    await new GitHubProjectSync(store).unbindProject()
    const after = bridge.listLocalProjects()
    const next = retainedWorkspace(project, db.listRepoLocalPaths(), before, after)
    expect(next).toMatchObject({ selectedProjectId: null, localRoot: root, localBoardId: hostEntry(after[0].hostBoard!) })
    bridge.watchProject(null)
    bridge.watchProject(root, next!.localBoardId)
    const snap = await bridge.callTool(root, 'app_get_snapshot', {}, next!.localBoardId)
    expect(snap.structuredContent).toMatchObject({ tasks: [{ id: task.id }] })
    expect(store.getTaskSource()).toBe('native')
  })

  it('retains an empty private source after binding and rejects writes against the opposite entry', () => {
    const root = checkout('empty-private', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.initializeProject('Empty')
    store.bindGitHubProject({ enabled: true, owner: 'org', repo: 'demo', projectNumber: 8, autoSyncOnTaskUpdate: false })
    const remote = store.createTask({ title: 'GitHub' })
    const groups = sidebarProjects(bridge.listLocalProjects(), [], {}, ['org'])
    expect(groups.local).toHaveLength(1)
    expect(groups.hosts.get('org')).toHaveLength(1)
    const scoped = new WorkstreamStore({ workspaceRoot: root, sourceView: 'native' })
    expect(() => scoped.createTask({ taskSource: 'github_project', title: 'Wrong' })).toThrow()
    expect(() => scoped.updateTask(remote.id, { title: 'Wrong' })).toThrow()
    const task = scoped.createTask({ title: 'Private' })
    expect(scoped.listTasks().tasks.map(t => t.id)).toEqual([task.id])
    expect(store.listTasks().tasks.map(t => t.title)).toEqual(['GitHub'])
    bridge.removeLocalProject(root)
    const hidden = sidebarProjects(bridge.listLocalProjects(), [], {}, ['org'])
    expect(hidden.local).toEqual([])
    expect(hidden.hosts.get('org')).toHaveLength(1)
  })

  it('watches task files only for the selected source even after switching', async () => {
    const root = checkout('watched', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.initializeProject('Watch')
    const local = store.createTask({ title: 'Local' })
    store.saveState({ taskSource: 'github_project' })
    const remote = store.createTask({ title: 'Remote' })
    const events = vi.fn()
    const watcher = new WorkstreamWatcher(events, 20)
    try {
      for (const [id, hidden, shown] of [[undefined, remote, local], ['board', local, remote]] as const) {
        watcher.watchProject(root, id)
        await new Promise(resolve => setTimeout(resolve, 100))
        events.mockClear()
        writeFileSync(store.taskPlanPath(hidden.id), 'hidden')
        await new Promise(resolve => setTimeout(resolve, 150))
        expect(events).not.toHaveBeenCalled()
        writeFileSync(store.taskPlanPath(shown.id), 'shown')
        await vi.waitFor(() => expect(events).toHaveBeenCalled(), { timeout: 3000 })
        expect(events.mock.calls[0][0].boardId).toBe(id)
      }
    } finally { watcher.dispose() }
  })

  it.each(['original', 'original-cached', 'cache', 'ambiguous', 'conflict', 'unverified'])(
    'rechecks a moved historical number during scanning and confirmation (%s)', async mode => {
      const lost = checkout('before', 'team/demo')
      const moved = join(dir, 'after')
      const history = { enabled: false, previousRepo: 'team/demo', projectNumber: 7 }
      state(lost, { taskSource: 'native', githubProject: history })
      db.setRepoLocalPath('team/demo', lost)
      bridge.listLocalProjects()
      renameSync(lost, moved)
      if (mode === 'cache' || mode === 'unverified') state(moved, { taskSource: 'native', githubProject: history })
      if (mode === 'conflict') state(moved, { workspaceRoot: lost, taskSource: 'native',
        githubProject: { ...history, projectId: 'P2', projectOwner: 'team' } })
      if (mode !== 'unverified' && mode !== 'original') {
        db.replaceAccountProjects('alice', ['alice', 'team'].map((owner, i) => ({
          id: 'P' + (i + 1), title: owner, number: 7, url: 'https://github.com/users/' + owner + '/projects/7',
          closed: false, fields: [], shortDescription: '', updatedAt: '', statusFieldId: null, priorityFieldId: null
        })))
        db.setProjectDefaultRepo('P1', 'R', 'team/demo')
        if (mode === 'ambiguous') db.setProjectDefaultRepo('P2', 'R', 'team/demo')
      }
      if (mode.startsWith('original') || mode === 'cache') {
        expect((await bridge.recoveries())[0].candidates).toEqual([moved])
        await bridge.repair(lost, moved)
        expect(db.getRepoLocalPath('team/demo')).toBe(moved)
        expect(await bridge.recoveries()).toEqual([])
        expect(bridge.listLocalProjects()[0].hostBoard).toMatchObject({ number: 7, repo: 'team/demo' })
        expect(JSON.parse(readFileSync(join(moved, '.workstream/state.json'), 'utf8')))
          .toMatchObject({ workspaceRoot: moved, taskSource: 'native', githubProject: history })
      } else {
        expect(await bridge.recoveries()).toMatchObject([{ candidates: [], bindingConflict: true }])
        await expect(bridge.repair(lost, moved)).rejects.toThrow('Rebind required')
        expect(db.getRepoLocalPath('team/demo')).toBe(lost)
      }
    })

  function cacheBoard(number: number, repo: string) {
    const id = 'P' + number
    db.replaceAccountProjects('org', [{ id, number, title: 'Demo ' + number, url: '', closed: false,
      shortDescription: '', updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null }], 'upsert')
    db.setProjectDefaultRepo(id, 'R' + number, repo)
  }

  it('offers a registered legacy checkout in place before any host state exists', async () => {
    const root = checkout('legacy', 'org/demo')
    cacheBoard(7, 'org/demo')
    db.setRepoLocalPath('org/demo', root)
    const file = join(root, '.workstream/state.json')
    expect(bridge.listLocalProjects()[0].board).toBeUndefined()
    expect(await bridge.recoveries()).toMatchObject([{ path: root, repo: 'org/demo', candidates: [root] }])
    expect(existsSync(file)).toBe(false)
    execFileSync('git', ['-C', root, 'remote', 'set-url', 'origin', 'git@github.com:org/other.git'])
    await expect(bridge.repair(root, root, 'org/demo')).rejects.toThrow()
    expect(existsSync(file)).toBe(false)
    execFileSync('git', ['-C', root, 'remote', 'set-url', 'origin', 'git@github.com:org/demo.git'])
    await bridge.repair(root, root, 'org/demo')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ taskSource: 'github_project',
      githubProject: { enabled: true, projectId: 'P7', projectNumber: 7, owner: 'org', repo: 'demo' } })
    expect(bridge.listLocalProjects()[0].board?.id).toBe('P7')
    expect(await bridge.recoveries()).toEqual([])
    await expect(bridge.repair(root, root, 'org/demo')).rejects.toThrow()
  })

  it('keeps separate recovery identities for two repositories registered at the same path', async () => {
    const path = checkout('shared-root', 'org/a')
    for (const [repo, number] of [['a', 7], ['b', 8]] as const) {
      cacheBoard(number, 'org/' + repo)
      db.setRepoLocalPath('org/' + repo, path)
      state(path, { title: repo, taskSource: 'github_project', githubProject: { enabled: true,
        owner: 'org', repo, projectOwner: 'org', projectId: 'P' + number, projectNumber: number,
        autoSyncOnTaskUpdate: repo === 'b' } })
      bridge.listLocalProjects()
    }
    rmSync(path, { recursive: true })
    const a = checkout('clone-a', 'org/a')
    const b = checkout('clone-b', 'org/b')
    expect(await bridge.recoveries()).toEqual(expect.arrayContaining([
      expect.objectContaining({ repo: 'org/a', candidates: [a] }),
      expect.objectContaining({ repo: 'org/b', candidates: [b] })
    ]))
    await bridge.repair(path, a, 'org/a')
    expect(new WorkstreamStore({ workspaceRoot: a }).getState().githubProject)
      .toMatchObject({ projectId: 'P7', repo: 'a', autoSyncOnTaskUpdate: false })
    await bridge.repair(path, b, 'org/b')
    expect(new WorkstreamStore({ workspaceRoot: b }).getState().githubProject)
      .toMatchObject({ projectId: 'P8', repo: 'b', autoSyncOnTaskUpdate: true })
    expect(await bridge.recoveries()).toEqual([])
  })

  it.each(['P7', undefined])('requires explicit rebinding for a foreign cache repository (id %s)', async projectId => {
    const path = checkout('old-root', 'org/a')
    cacheBoard(7, 'org/a')
    db.setRepoLocalPath('org/a', path)
    state(path, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'a', projectId, projectNumber: 7 } })
    bridge.listLocalProjects()
    rmSync(path, { recursive: true })
    db.setProjectDefaultRepo('P7', 'R8', 'org/b')
    const root = checkout('new-root', 'org/a')
    expect(await bridge.recoveries()).toMatchObject([{ repo: 'org/a', bindingConflict: true, candidates: [] }])
    await expect(bridge.repair(path, root, 'org/a')).rejects.toThrow('Rebind required')
    expect(existsSync(join(root, '.workstream'))).toBe(false)
    expect(db.getRepoLocalPath('org/a')).toBe(path)
  })

  it('keeps the cached repository when a registered checkout loses state but still has .git', async () => {
    const path = checkout('lost', 'org/demo')
    const moved = checkout('other', 'org/demo')
    writeFileSync(join(registries[0], 'projects.json'), JSON.stringify([{ workspaceRoot: path }]))
    db.setRepoLocalPath('org/demo', path)
    db.replaceAccountProjects('org', [{ id: 'P1', number: 1, title: 'Demo', url: '', closed: false,
      shortDescription: '', updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null }])
    db.setProjectDefaultRepo('P1', 'R', 'org/demo')
    state(moved, { workspaceRoot: path, githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectId: 'P2', projectNumber: 2
    } })
    bridge.listLocalProjects()
    expect(await bridge.recoveries()).toMatchObject([{ path, repo: 'org/demo', candidates: [path], bindingConflict: true }])
    await expect(bridge.repair(path, moved)).rejects.toThrow('Rebind required')
    expect(db.getRepoLocalPath('org/demo')).toBe(path)
  })

  it('recovers a GitHub workspace without a git origin using its saved binding', async () => {
    const path = join(dir, 'plain')
    const moved = join(dir, 'moved')
    state(path, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectNumber: 7
    } })
    db.setRepoLocalPath('org/demo', path)
    expect(await bridge.recoveries()).toEqual([])
    renameSync(path, moved)
    expect((await bridge.recoveries())[0].candidates).toContain(moved)
    await bridge.repair(path, moved, 'org/demo')
    expect(await bridge.recoveries()).toEqual([])
    expect(db.getRepoLocalPath('org/demo')).toBe(moved)
  })

  it.each(['dev', 'Projects', 'workspace', 'code', 'github', 'Documents'])(
    'recovers a moved checkout under %s with no registry entry', async folder => {
      const moved = checkout(join(folder, 'renamed'), 'org/example')
      const missing = { path: join(dir, 'gone', 'before'), name: 'Example', repo: 'org/example' }
      expect(await recoveryCandidates(missing, [], dir)).toEqual([moved])
    }
  )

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

  it('keeps auto-sync off across an embedded settings disconnect and reconnect', async () => {
    const root = checkout('reconnect', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.bindGitHubProject({ enabled: true, owner: 'org', repo: 'demo',
      projectId: 'P', projectNumber: 7, autoSyncOnTaskUpdate: false })
    db.upsertAccount({ login: 'alice', source: 'gh' })
    vi.spyOn(GitHubProjectSync.prototype as unknown as { runGh(): Promise<string> }, 'runGh')
      .mockResolvedValue(JSON.stringify({ data: { user: { projectV2: {
        id: 'P', title: 'Demo', statusField: { id: 'S', options: [] },
        items: { nodes: [], pageInfo: { hasNextPage: false } }
      } } } }))
    const key = hostEntry(bridge.listLocalProjects()[0].hostBoard!)
    expect((await bridge.callTool(root, 'app_unbind_github_project', {}, key)).isError).toBeFalsy()
    const result = await bridge.callTool(root, 'app_bind_github_project', { projectNumber: 7 })
    expect(result.structuredContent).toMatchObject({ githubProject: { projectId: 'P', autoSyncOnTaskUpdate: false } })
    expect(store.getState().githubProject).toMatchObject({ enabled: true, autoSyncOnTaskUpdate: false })
  })

  it('binds through the private entry using the actual workspace and imports the linked board once', async () => {
    db.upsertAccount({ login: 'alice', source: 'gh' })
    const root = checkout('switch', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.initializeProject('Both')
    const local = store.createTask({ title: 'Private' })
    const before = readFileSync(store.taskJsonPath(local.id), 'utf8')
    store.bindGitHubProject({ enabled: true, owner: 'org', repo: 'demo', projectId: 'old', projectNumber: 1,
      autoSyncOnTaskUpdate: false })
    const old = store.createTask({ title: 'Old', importedIssue: { owner: 'org', repo: 'demo', number: 7,
      projectItemId: 'OLD_ITEM', url: 'https://github.com/org/demo/issues/7' } })
    await bridge.createPrivate(root, 'Both')
    const binding = store.getState().githubProject
    expect(binding.enabled).toBe(true)
    store.saveState({ taskSource: 'native', githubProject: { ...binding, enabled: false } })
    const commands: string[] = []
    const gh = GitHubProjectSync.prototype as unknown as { runGh(args: string[]): Promise<string> }
    vi.spyOn(gh, 'runGh').mockImplementation(async args => {
      const query = args.join(' ')
      commands.push(query)
      if (query.includes('repository(owner:')) {
        return JSON.stringify({ data: { repository: { projectsV2: { nodes: [{ number: 2, title: 'New' }] } } } })
      }
      if (query.includes('items(first:') && commands.length > 1) {
        expect(store.readTask(old.id)?.githubIssue?.projectItemId).toBeUndefined()
      }
      const projectV2 = {
        id: 'new', title: 'New', statusField: { id: 'S', options: [{ id: 'T', name: 'Todo' }] },
        items: { pageInfo: { hasNextPage: false }, nodes: [7, 8].map(number => ({
          id: 'NEW_' + number, statusValue: { optionId: 'T', name: 'Todo' },
          content: { __typename: 'Issue', id: 'I_' + number, number, title: 'Issue ' + number,
            url: 'https://github.com/org/demo/issues/' + number, repository: { nameWithOwner: 'org/demo' } }
        })) }
      }
      return JSON.stringify({ data: { user: { projectV2 } } })
    })
    expect((await bridge.callTool(root, 'app_list_github_projects', {})).structuredContent)
      .toMatchObject({ owner: 'org', repo: 'demo', projects: [{ number: 2 }] })
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatch(/^api graphql .*repository\(owner: .*owner=org .*name=demo/)
    const result = await bridge.callTool(root, 'app_bind_github_project', { projectNumber: 2 })
    expect(result.structuredContent).toMatchObject({ sync: { pulledCreated: 1, errors: [] } })
    expect(commands.filter(c => c.includes('items(first:'))).toHaveLength(1)
    expect(commands.some(c => c.startsWith('project list'))).toBe(false)
    expect(readFileSync(store.taskJsonPath(local.id), 'utf8')).toBe(before)
    expect(store.listTasks().tasks.map(t => t.githubIssue?.projectItemId).sort()).toEqual(['NEW_7', 'NEW_8'])
    expect(bridge.getProjectBrief(root).activeTasks.map(t => t.title)).toEqual(['Private'])
    const key = hostEntry(bridge.listLocalProjects()[0].hostBoard!)
    expect(bridge.getProjectBrief(root, key).board.totalTasks).toBe(2)
    commands.length = 0
    const refresh = () => bridge.callTool(root, 'app_refresh_github_tasks', {}, key)
    expect((await Promise.all([refresh(), refresh()])).every(r => !r.isError)).toBe(true)
    expect(commands).toHaveLength(1)
    expect(commands[0]).toContain('items(first:')
    expect(readFileSync(store.taskJsonPath(local.id), 'utf8')).toBe(before)
  })

  it.each(['previousRepo', 'origin', 'repository'])(
    'never treats the %s owner as the owner of a historical project number', async source => {
      const lost = checkout('lost-number', 'team/demo')
      state(lost, { taskSource: 'native', githubProject: {
        enabled: false, projectNumber: 7,
        ...source === 'previousRepo' ? { previousRepo: 'team/demo' } :
          source === 'repository' ? { owner: 'team', repo: 'demo' } : {}
      } })
      db.setRepoLocalPath('team/demo', lost)
      const boards = ['alice', 'team'].map((owner, i) => ({
        id: 'P' + (i + 1), title: owner, number: 7, url: 'https://github.com/users/' + owner + '/projects/7',
        closed: false, fields: [], shortDescription: '', updatedAt: '', statusFieldId: null, priorityFieldId: null
      }))
      const { binding } = await inspectDirectory(lost)
      expect(binding?.number).toBe(7)
      expect(binding?.owner).toBeUndefined()
      expect(bridge.listLocalProjects()[0].hostBoard).toMatchObject({ owner: undefined, repo: 'team/demo' })
      expect(initialBoardChoice(boards, binding)).toBeNull()
      db.replaceAccountProjects('alice', boards)
      db.setProjectDefaultRepo('P1', 'R', 'team/demo')
      expect(initialBoardChoice([boards[1]], binding, db.listProjects())).toBeNull()
      expect(initialBoardChoice([...boards].reverse(), binding, db.listProjects())).toBe('P1')
      rmSync(lost, { recursive: true })
      const moved = checkout('moved-number', 'team/demo')
      const bind = (projectOwner: string, projectId: string) => state(moved, { taskSource: 'github_project',
        githubProject: { enabled: true, owner: 'team', repo: 'demo', projectOwner, projectId, projectNumber: 7 } })
      bind('team', 'P2')
      expect(await bridge.recoveries()).toMatchObject([{ candidates: [], bindingConflict: true }])
      await expect(bridge.repair(lost, moved)).rejects.toThrow('Rebind required')
      expect(db.getRepoLocalPath('team/demo')).toBe(lost)
      bind('alice', 'P1')
      expect((await bridge.recoveries())[0].candidates).toEqual([moved])
      db.setProjectDefaultRepo('P2', 'R', 'team/demo')
      expect(initialBoardChoice(boards, binding, db.listProjects())).toBeNull()
      expect(await bridge.recoveries()).toMatchObject([{ candidates: [], bindingConflict: true }])
      await expect(bridge.repair(lost, moved)).rejects.toThrow('Rebind required')
      expect(db.getRepoLocalPath('team/demo')).toBe(lost)
    })

  it('uses the unique cached board when only historical GitHub tasks identified the repository', async () => {
    const lost = checkout('lost-history', 'org/demo')
    state(lost, { taskSource: 'native' })
    const tasks = join(lost, '.workstream/tasks/TASK-1')
    mkdirSync(tasks, { recursive: true })
    writeFileSync(join(tasks, 'task.json'), JSON.stringify({
      taskSource: 'github_project', githubIssue: { owner: 'org', repo: 'demo', number: 1 }
    }))
    db.replaceAccountProjects('org', [{ id: 'P1', number: 1, title: 'Original', url: '', closed: false,
      shortDescription: '', updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null }])
    db.setProjectDefaultRepo('P1', 'R', 'org/demo')
    db.setRepoLocalPath('org/demo', lost)
    expect(bridge.listLocalProjects()[0].hostBoard).toMatchObject({ id: '', number: 0, repo: 'org/demo' })
    const saved = db.getSetting('workspaceIdentity:' + lost, '')
    rmSync(lost, { recursive: true })
    const moved = checkout('moved-history', 'org/demo')
    const bind = (n: number) => state(moved, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectId: 'P' + n, projectNumber: n
    } })
    bind(2)
    const file = join(moved, '.workstream/state.json')
    const before = readFileSync(file, 'utf8')
    expect(await bridge.recoveries()).toMatchObject([{ bindingConflict: true, candidates: [] }])
    await expect(bridge.repair(lost, moved)).rejects.toThrow('Rebind required')
    expect(db.getRepoLocalPath('org/demo')).toBe(lost)
    expect(db.getSetting('workspaceIdentity:' + lost, '')).toBe(saved)
    expect(readFileSync(file, 'utf8')).toBe(before)
    bind(1)
    expect((await bridge.recoveries())[0].candidates).toEqual([moved])
    await bridge.repair(lost, moved)
    expect(db.getRepoLocalPath('org/demo')).toBe(moved)
  })

  it('keeps an unbound project ID and owner without a repository or origin', async () => {
    const root = join(dir, 'legacy')
    state(root, { taskSource: 'native', githubProject: { enabled: false, projectId: 'P1', projectOwner: 'team' } })
    const { binding } = await inspectDirectory(root)
    expect(binding).toEqual({ id: 'P1', number: 0, owner: 'team', repo: '' })
    const other = { id: 'P2', number: 1, title: 'Other', url: 'https://github.com/orgs/team/projects/1' }
    expect(initialBoardChoice([other], binding)).toBeNull()
    expect(initialBoardChoice([{ ...other, id: 'P1' }], binding)).toBe('P1')
  })

  it.each([{ projectId: 'P2' }, { projectNumber: 2 }, { projectOwner: 'other' }])(
    'rejects a same-repository board conflict during discovery and confirmation: %o', async change => {
      const path = checkout('lost', 'org/demo')
      const board = { enabled: true, owner: 'org', repo: 'demo', projectId: 'P1', projectNumber: 1 }
      state(path, { taskSource: 'github_project', githubProject: board })
      const registry = join(registries[0], 'projects.json')
      const original = JSON.stringify([{ workspaceRoot: path }])
      writeFileSync(registry, original)
      db.setRepoLocalPath('org/demo', path)
      bridge.listLocalProjects()
      const identity = () => db.getSetting('workspaceIdentity:' + path, '')
      const saved = identity()
      expect(JSON.parse(saved).board.id).toBe('P1')
      rmSync(path, { recursive: true })
      const moved = checkout('clone', 'org/demo')
      state(moved, { taskSource: 'github_project', githubProject: board })
      expect((await bridge.recoveries())[0].candidates).toContain(moved)
      state(moved, { taskSource: 'github_project', githubProject: { ...board, ...change } })
      const file = join(moved, '.workstream/state.json')
      const before = readFileSync(file, 'utf8')
      await expect(bridge.repair(path, moved, 'org/demo')).rejects.toThrow('Rebind required')
      expect(await bridge.recoveries()).toMatchObject([{ path, bindingConflict: true, candidates: [] }])
      expect(identity()).toBe(saved)
      expect(db.getRepoLocalPath('org/demo')).toBe(path)
      expect(readFileSync(registry, 'utf8')).toBe(original)
      expect(readFileSync(file, 'utf8')).toBe(before)
    })

  it('persists private notes and adds a private entry without changing the active GitHub source', async () => {
    const root = checkout('both-active', 'org/demo')
    const fresh = join(dir, 'private')
    mkdirSync(fresh)
    expect((await inspectDirectory(fresh)).initialized).toBe(false)
    await bridge.createPrivate(fresh, 'Private', '  Notes  ')
    expect(await inspectDirectory(fresh)).toMatchObject({ initialized: true, description: 'Notes' })
    const store = new WorkstreamStore({ workspaceRoot: root, pluginDataDir: registries[0] })
    store.bindGitHubProject({ enabled: true, owner: 'org', repo: 'demo', projectId: 'P',
      projectNumber: 1, autoSyncOnTaskUpdate: true }, 'Host')
    const githubProject = store.getState().githubProject
    expect(await inspectDirectory(root)).toMatchObject({ initialized: true, name: 'Host' })
    await bridge.createPrivate(root, 'Local', 'Shared checkout')
    expect(store.getState()).toMatchObject({ title: 'Host', taskSource: 'github_project',
      hasNativeSource: true, description: 'Shared checkout' })
    expect(store.getState().githubProject).toEqual(githubProject)
    const groups = sidebarProjects(bridge.listLocalProjects(), [], {}, ['org'])
    expect(groups.local.map(p => p.workspaceRoot)).toContain(root)
    expect(groups.hosts.get('org')?.[0].workspaceRoot).toBe(root)
  })

  function numberedHost(repo?: string) {
    db.upsertAccount({ login: 'alice', source: 'gh' })
    const root = join(dir, 'numbered')
    state(root, { taskSource: 'github_project',
      githubProject: { enabled: true, owner: 'org', repo, projectNumber: 7 } })
    writeFileSync(join(registries[0], 'projects.json'), JSON.stringify([{ workspaceRoot: root }]))
    const key = hostEntry(bridge.listLocalProjects()[0].hostBoard!)
    const gh = GitHubProjectSync.prototype as unknown as { runGh(args: string[]): Promise<string> }
    return { root, key, run: vi.spyOn(gh, 'runGh'),
      refresh: () => bridge.callTool(root, 'app_refresh_github_tasks', {}, key) }
  }

  it('requires a choice between usable logins before a first host read and remembers it', async () => {
    const { root, key, run, refresh } = numberedHost('demo')
    db.upsertAccount({ login: 'bob', source: 'gh' })
    expect(await refresh()).toMatchObject({ isError: true, text: expect.stringContaining('Select') })
    expect(run).not.toHaveBeenCalled()
    bridge.dispose()
    const choose = vi.fn(() => 'bob')
    bridge = new WorkstreamBridge(db, () => {}, () => registries, choose)
    run.mockResolvedValue(JSON.stringify({ data: { repository: { projectsV2: { nodes: [] } } } }))
    for (let i = 0; i < 2; i++) await bridge.callTool(root, 'app_list_github_projects', {}, key)
    expect(choose).toHaveBeenCalledExactlyOnceWith('org', ['alice', 'bob'])
    expect(run).toHaveBeenCalledTimes(2)
    db.setAccountEnabled('bob', false)
    expect((await refresh()).isError).toBe(true)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('never requests credentials for the owner if no personal account is available', async () => {
    const { run, refresh } = numberedHost('demo')
    db.setAccountEnabled('alice', false)
    expect((await refresh()).isError).toBe(true)
    expect(run).not.toHaveBeenCalled()
  })

  it('replaces stale host subscriptions after a switch and after removing the binding', async () => {
    const { root, key } = numberedHost('demo')
    let current: string | undefined = key
    for (const number of [8, null]) {
      state(root, number ? { taskSource: 'github_project', githubProject: {
        enabled: true, owner: 'org', repo: 'demo', projectNumber: number
      } } : { taskSource: 'native' })
      const next = currentHostEntry(bridge.listLocalProjects(), root)
      expect(next).toBe(number ? hostEntry({ id: '', number, repo: 'org/demo', owner: 'org' }) : undefined)
      expect((await bridge.callTool(root, 'app_get_snapshot', {}, current)).isError).toBe(true)
      bridge.watchProject(root, next)
      expect((await bridge.callTool(root, 'app_get_snapshot', {}, next)).isError).toBeFalsy()
      current = next
    }
  })

  it.each([
    { cached: true, source: 'gh' }, { cached: false, source: 'gh' }, { cached: false, source: 'pat' }
  ] as const)('queries the organization with minimal PATH and no default login (cached: $cached, $source)', async ({ cached, source }) => {
    const root = join(dir, 'organization')
    state(root, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'team', repo: 'demo', projectOwner: 'team', projectNumber: 7
    } })
    writeFileSync(join(registries[0], 'projects.json'), JSON.stringify([{ workspaceRoot: root }]))
    db.upsertAccount({ login: 'alice', source, patToken: source === 'pat' ? 'fixture' : undefined })
    db.upsertAccount({ login: 'bob', source: 'gh', enabled: false })
    db.upsertAccount({ login: 'paused', source: 'gh' })
    db.setAccountPausedUntil('paused', Date.now() + 60_000)
    if (cached) {
      db.replaceAccountProjects('alice', [{ id: 'P', number: 7, title: 'Organization',
        url: 'https://github.com/orgs/team/projects/7', closed: false, shortDescription: '', updatedAt: '',
        fields: [], statusFieldId: null, priorityFieldId: null }])
      db.setProjectDefaultRepo('P', 'R', 'team/demo')
    }
    const log = join(dir, 'calls')
    vi.stubEnv('RAIL_TEST_CALLS', log)
    vi.stubEnv('PATH', join(dir, 'empty'))
    GH_EXEC_ENV.PATH = dir
    // This fake CLI only records login selection and query ownership, never credential values.
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
if [ "$1" = auth ]; then
  case "$4" in
    alice) echo alice >> "$RAIL_TEST_CALLS"; [ -f "$RAIL_TEST_CALLS.ready" ] || exit 1; echo fixture ;;
    *) echo wrong-login >> "$RAIL_TEST_CALLS"; echo default-fixture ;;
  esac
  exit 0
fi
[ "$GH_TOKEN" = fixture ] && [ "$RAIL_GH_SHIM_BYPASS" = 1 ] || exit 1
case "$*" in *owner=team*) echo team-query >> "$RAIL_TEST_CALLS" ;; *) exit 1 ;; esac
case "$*" in
  *"repository(owner:"*) echo '{"data":{"repository":{"projectsV2":{"nodes":[]}}}}' ;;
  *"user(login:"*) echo '{"data":{"user":null}}' ;;
  *) echo '{"data":{"organization":{"projectV2":{"id":"P","statusField":{"id":"S","options":[]},"items":{"nodes":[],"pageInfo":{"hasNextPage":false}}}}}}' ;;
esac
`, { mode: 0o755 })
    const key = hostEntry(bridge.listLocalProjects()[0].hostBoard!)
    const refresh = () => bridge.callTool(root, 'app_refresh_github_tasks', {}, key)
    const calls = () => readFileSync(log, 'utf8').trim().split('\n')
    if (source === 'gh') {
      expect((await refresh()).isError).toBe(true)
      expect(calls()).toEqual(['alice', 'alice'])
      writeFileSync(log + '.ready', '')
      writeFileSync(log, '')
    }
    if (!cached) expect(db.listProjects()).toEqual([])
    expect(await refresh()).toEqual({ structuredContent: {} })
    db.setAccountPausedUntil('paused', null)
    if (!cached) {
      expect(bridge.listLocalProjects()[0].hostBoard?.accountLogin).toBe('alice')
      expect(db.listProjects()).toEqual([])
    }
    expect((await bridge.callTool(root, 'app_list_github_projects', {}, key)).isError).toBeFalsy()
    expect(calls()).toEqual(Array(5).fill(source === 'gh' ? ['alice', 'team-query'] : ['team-query']).flat())
    db.setAccountEnabled('alice', false)
    const before = calls()
    expect((await bridge.callTool(root, 'app_trigger_github_sync', {}, key)).isError).toBe(true)
    expect(calls()).toEqual(before)
  })

  it.each(['disabled', 'paused'])('blocks a %s host account before any GitHub call, even from an open tab', async mode => {
    const { root, key, run, refresh } = numberedHost('demo')
    const workspaces = bridge.listLocalProjects()
    expect(sidebarProjects(workspaces, [], {}, []).hosts.has('org')).toBe(true)
    db.upsertAccount({ login: 'Org', source: 'gh' })
    if (mode === 'disabled') db.setAccountEnabled('Org', false)
    else db.setAccountPausedUntil('Org', Date.now() + 60_000)
    const accounts = db.listAccounts()
    const groups = sidebarProjects(workspaces, [], {}, accounts.filter(a => a.enabled).map(a => a.login),
      accounts.filter(a => !a.enabled).map(a => a.login))
    expect(groups.hosts.size).toBe(mode === 'disabled' ? 0 : 1)
    expect(await refresh()).toMatchObject({ isError: true })
    for (const name of ['app_trigger_github_sync', 'app_list_github_projects', 'app_bind_github_project']) {
      expect(await bridge.callTool(root, name, { projectNumber: 7 }, key)).toMatchObject({ isError: true })
    }
    expect(run).not.toHaveBeenCalled()
    db.setAccountEnabled('Org', true)
    db.setAccountPausedUntil('Org', null)
    run.mockResolvedValue(JSON.stringify({ data: { user: null, organization: null } }))
    await refresh()
    expect(run).toHaveBeenCalled()
  })

  it.each(['user', 'organization'])('resolves a numbered %s board without a desktop cache and imports its cards', async kind => {
    const { root, key, run, refresh } = numberedHost(kind === 'user' ? 'demo' : undefined)
    const requests: string[] = []
    run.mockImplementation(async args => {
      expect(args).toEqual(expect.arrayContaining(['owner=org', 'number=7']))
      const query = args.join(' ')
      expect(query).toContain('projectV2(number: $number)')
      if (kind === 'organization' && query.includes('user(login:')) return JSON.stringify({ data: { user: null } })
      requests.push(query)
      const projectV2 = query.includes('items(first:') ? {
        id: 'P', title: 'Host', statusField: { id: 'S', options: [{ id: 'T', name: 'Todo' }] },
        items: { pageInfo: { hasNextPage: false }, nodes: [{
          id: 'I', statusValue: { optionId: 'T', name: 'Todo' }, content: {
            __typename: 'Issue', id: 'ISSUE', number: 8, title: 'Remote issue',
            url: 'https://github.com/org/demo/issues/8', repository: { nameWithOwner: 'org/demo' }
          }
        }] }
      } : { id: 'P' }
      return JSON.stringify({ data: { [kind]: { projectV2 } } })
    })
    expect(db.listProjects()).toEqual([])
    expect(await refresh()).toEqual({ structuredContent: {} })
    expect(requests).toHaveLength(2)
    expect(requests[0]).toContain('WorkstreamResolveProject')
    expect(requests[1]).toContain('items(first:')
    expect((await inspectDirectory(root)).initialized).toBe(true)
    expect(hostEntry(bridge.listLocalProjects()[0].hostBoard!)).toBe(key)
    expect(bridge.getProjectBrief(root, key).activeTasks[0].title).toBe('Remote issue')
    expect((await bridge.callTool(root, 'app_get_snapshot', {}, key)).structuredContent)
      .toMatchObject({ tasks: [{ title: 'Remote issue' }] })
    expect(new WorkstreamStore({ workspaceRoot: root }).getState().githubProject.projectId).toBe('P')
    await refresh()
    expect(requests).toHaveLength(2)
  })

  it('discards the resolved ID and catalog if the host changes the number during a read', async () => {
    const { root, run, refresh } = numberedHost('demo')
    const store = new WorkstreamStore({ workspaceRoot: root })
    run.mockResolvedValueOnce(JSON.stringify({ data: { user: { projectV2: { id: 'P7' } } } }))
      .mockImplementationOnce(async () => {
        store.saveState({ githubProject: { ...store.getState().githubProject, projectNumber: 8 } })
        return JSON.stringify({ data: { user: { projectV2: {
          id: 'P7', statusField: { id: 'S7', options: [] },
          items: { pageInfo: { hasNextPage: false }, nodes: [] }
        } } } })
      })
    expect(await refresh()).toMatchObject({ isError: true, text: expect.stringContaining('binding changed') })
    const current = store.getState().githubProject
    expect(current.projectNumber).toBe(8)
    expect(current.projectId).toBeUndefined()
    expect(current.statusFieldId).toBeUndefined()
  })

  it('reports failed project resolution and allows immediate retry without publishing an ID', async () => {
    const { root, run, refresh } = numberedHost()
    run.mockResolvedValue(JSON.stringify({ data: { user: null, organization: null } }))
    expect(await refresh()).toMatchObject({ isError: true, text: expect.stringContaining('#7 not found') })
    run.mockResolvedValue(JSON.stringify({ data: { user: { projectV2: {} } } }))
    expect(await refresh()).toMatchObject({ isError: true, text: expect.stringContaining('Cannot resolve') })
    expect(run).toHaveBeenCalledTimes(3)
    expect(new WorkstreamStore({ workspaceRoot: root }).getState().githubProject.projectId).toBeUndefined()
  })

  it.each(['ssh://git@ssh.github.com:443/Org/Demo.git', 'git@work-account:ORG/Demo.git'])(
    'recognizes the SSH origin %s for selection and recovery without a cached board', async origin => {
      vi.stubEnv('HOME', dir)
      mkdirSync(join(dir, '.ssh'))
      writeFileSync(join(dir, '.ssh/config'), 'Host personal\n  HostName github.com\nHost work-account\n  HostName ssh.github.com\n')
      const lost = checkout('lost-ssh', 'org/demo')
      state(lost, { taskSource: 'github_project', githubProject: {
        enabled: true, owner: 'Org', repo: 'Demo', projectNumber: 7, autoSyncOnTaskUpdate: false
      } })
      db.setRepoLocalPath('Org/Demo', lost)
      bridge.listLocalProjects()
      rmSync(lost, { recursive: true })
      const moved = checkout(join('dev', 'new-ssh'), 'org/demo')
      execFileSync('git', ['-C', moved, 'remote', 'set-url', 'origin', origin])
      expect((await inspectDirectory(moved)).repo).toBe('org/demo')
      expect((await bridge.recoveries())[0].candidates).toContain(moved)
      await bridge.repair(lost, moved, 'ORG/Demo')
      expect(new WorkstreamStore({ workspaceRoot: moved }).getState().githubProject)
        .toMatchObject({ projectNumber: 7, autoSyncOnTaskUpdate: false })
    })

  it('requires a matching board identity for the first checkout when a repo has multiple boards', async () => {
    vi.stubEnv('HOME', dir)
    const root = checkout(join('dev', 'demo'), 'org/demo')
    db.replaceAccountProjects('org', [7, 8].map(number => ({
      id: 'P' + number, number, title: 'Board ' + number, url: '', closed: false, shortDescription: '',
      updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null
    })))
    for (const id of ['P7', 'P8']) db.setProjectDefaultRepo(id, 'R', 'org/demo')
    expect(await bridge.recoveries()).toEqual([])
    await expect(bridge.repair('', root, 'org/demo')).rejects.toThrow()
    expect(db.getRepoLocalPath('org/demo')).toBeNull()
    state(root, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectId: 'P8', projectNumber: 8
    } })
    const [entry] = await bridge.recoveries()
    expect(entry.candidates).toEqual([root])
    await bridge.repair(entry.path, root, entry.repo)
    expect(bridge.listLocalProjects().find(w => w.workspaceRoot === root)?.board?.id).toBe('P8')
  })

  it.each(['known', 'dev', 'clone'])('offers and confirms the first checkout for an upgraded board (%s)', async kind => {
    vi.stubEnv('HOME', dir)
    db.replaceAccountProjects('alice', [{ id: 'P7', number: 7, title: 'Demo', closed: false,
      url: 'https://github.com/orgs/team/projects/7', shortDescription: '', updatedAt: '',
      fields: [], statusFieldId: null, priorityFieldId: null }])
    db.setProjectDefaultRepo('P7', 'R', 'Team/Demo')
    const root = checkout(join(kind === 'known' ? 'outside' : 'dev', 'demo'), 'team/demo')
    const wrong = checkout(join('dev', 'other'), 'team/demo')
    const bind = (path: string, id: string) => state(path, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'team', repo: 'demo', projectOwner: 'team', projectId: id, projectNumber: 7
    } })
    bind(wrong, 'P8')
    if (kind !== 'clone') bind(root, 'P7')
    if (kind === 'known') writeFileSync(join(registries[0], 'projects.json'), JSON.stringify([{ workspaceRoot: root }]))
    bridge.listLocalProjects()
    const entries = await bridge.recoveries()
    expect(entries).toMatchObject([{ repo: 'team/demo', candidates: [root] }])
    const { path, repo } = entries[0]
    await expect(bridge.repair(path, wrong, repo)).rejects.toThrow()
    expect(db.getRepoLocalPath('team/demo')).toBeNull()
    await bridge.repair(path, root, repo)
    expect(db.getRepoLocalPath('team/demo')).toBe(root)
    expect(bridge.listLocalProjects().find(w => w.workspaceRoot === root)?.board?.id).toBe('P7')
    expect(await bridge.recoveries()).toEqual([])
    await expect(bridge.repair(path, root, repo)).rejects.toThrow()
  })

  it('restores a fresh clone, carries forward the exact board and moves all old registrations', async () => {
    const path = checkout('lost', 'org/demo')
    const store = new WorkstreamStore({ workspaceRoot: path, pluginDataDir: registries[0] })
    store.initializeProject('Original name')
    store.bindGitHubProject({ enabled: true, owner: 'org', repo: 'demo', projectId: 'current',
      projectNumber: 2, autoSyncOnTaskUpdate: false })
    db.replaceAccountProjects('org', ['stale', 'current'].map((id, i) => ({
      id, number: i + 1, title: id, url: '', shortDescription: '', closed: false, updatedAt: '',
      fields: [], statusFieldId: null, priorityFieldId: null
    })))
    for (const id of ['stale', 'current']) db.setProjectDefaultRepo(id, 'R', 'org/demo')
    db.setRepoLocalPath('org/demo', path)
    bridge.listLocalProjects()
    rmSync(path, { recursive: true })
    const moved = checkout('clone', 'org/demo')
    const recoveries = await bridge.recoveries()
    expect(recoveries).toHaveLength(1)
    expect(recoveries[0].candidates).toContain(moved)
    await bridge.repair(path, moved, 'org/demo')
    const groups = sidebarProjects(bridge.listLocalProjects(), db.listProjects(), db.listRepoLocalPaths(), ['org'])
    expect(groups.boards.map(p => p.id)).toEqual(['current'])
    expect(groups.local.map(p => p.workspaceRoot)).toEqual([moved])
    expect(bridge.getProjectBrief(moved, 'current').state).toMatchObject({
      title: 'Original name', taskSource: 'github_project', githubProject: { projectNumber: 2 }
    })
    expect(new WorkstreamStore({ workspaceRoot: moved, createIfMissing: false }).getState()).toMatchObject({
      workspaceRoot: moved, initialized: true, githubProject: { enabled: true, projectId: 'current', autoSyncOnTaskUpdate: false }
    })
    expect((await bridge.callTool(moved, 'app_get_snapshot', {}, 'current')).isError).toBeFalsy()
    expect(JSON.parse(readFileSync(join(registries[0], 'projects.json'), 'utf8')))
      .toEqual([expect.objectContaining({ workspaceRoot: moved })])
    expect(await bridge.recoveries()).toEqual([])
  })

  it.each([['P1'], ['P1', 'P2']].map(ids => ({ ids })))(
    'requires an unambiguous cache match when lost before discovery ($ids)', async ({ ids }) => {
      const lost = join(dir, 'gone')
      const moved = checkout('replacement', 'org/demo')
      db.setRepoLocalPath('org/demo', lost)
      db.replaceAccountProjects('org', ids.map((id, i) => ({
        id, number: i + 1, title: id, url: '', closed: false, shortDescription: '', updatedAt: '',
        fields: [], statusFieldId: null, priorityFieldId: null
      })))
      for (const id of ids) db.setProjectDefaultRepo(id, 'R', 'org/demo')
      const registry = join(registries[0], 'projects.json')
      const original = JSON.stringify([{ workspaceRoot: lost }])
      writeFileSync(registry, original)
      bridge.listLocalProjects()
      expect(db.getSetting('workspaceIdentity:' + lost, '')).toBe('')
      const bind = (number: number) => state(moved, { taskSource: 'github_project', githubProject: {
        enabled: true, owner: 'org', repo: 'demo', projectId: 'P' + number, projectNumber: number
      } })
      bind(1)
      if (ids.length === 1) expect((await bridge.recoveries())[0].candidates).toEqual([moved])
      bind(2)
      const before = readFileSync(join(moved, '.workstream/state.json'), 'utf8')
      expect(await bridge.recoveries()).toMatchObject([{ bindingConflict: true, candidates: [] }])
      await expect(bridge.repair(lost, moved, 'org/demo')).rejects.toThrow('Rebind required')
      expect(db.getRepoLocalPath('org/demo')).toBe(lost)
      expect(readFileSync(registry, 'utf8')).toBe(original)
      expect(readFileSync(join(moved, '.workstream/state.json'), 'utf8')).toBe(before)
      if (ids.length === 1) {
        bind(1)
        await bridge.repair(lost, moved, 'org/demo')
        expect(db.getRepoLocalPath('org/demo')).toBe(moved)
        expect(await bridge.recoveries()).toEqual([])
      }
    })

  it('validates main and rechecks origin when accepting a GitHub replacement', async () => {
    const root = join(dir, 'gone')
    const moved = checkout('renamed', 'Org/Demo')
    const wrong = checkout('demo', 'other/demo')
    db.setRepoLocalPath('org/demo', root)
    expect(await bridge.recoveries()).toMatchObject([{ bindingConflict: true, candidates: [] }])
    await expect(bridge.repair(root, wrong, 'org/demo')).rejects.toThrow()
    expect(db.getRepoLocalPath('org/demo')).toBe(root)
    execFileSync('git', ['-C', moved, 'symbolic-ref', 'HEAD', 'refs/heads/topic'])
    await expect(inspectDirectory(moved)).rejects.toThrow()
    execFileSync('git', ['-C', moved, 'symbolic-ref', 'HEAD', 'refs/heads/main'])
    await expect(bridge.repair(root, moved, 'org/demo')).rejects.toThrow('Rebind required')
    expect(db.getRepoLocalPath('org/demo')).toBe(root)
    expect(existsSync(join(moved, '.workstream/state.json'))).toBe(false)
    db.replaceAccountProjects('org', [{ id: 'P', number: 1, title: 'Original board', url: '', closed: false,
      shortDescription: '', updatedAt: '', fields: [], statusFieldId: null, priorityFieldId: null }])
    db.setProjectDefaultRepo('P', 'R', 'org/demo')
    await bridge.repair(root, moved, 'org/demo')
    expect(bridge.getProjectBrief(moved, 'P').state.taskSource).toBe('github_project')
    expect(await bridge.recoveries()).toEqual([])
    expect(db.getRepoLocalPath('org/demo')).toBe(moved)
  })

  it('relocates an open private project through an automatic candidate and a manual directory', async () => {
    const old = join(dir, 'private-open')
    mkdirSync(old)
    await bridge.createPrivate(old, 'Demo')
    const store = new WorkstreamStore({ workspaceRoot: old })
    const task = store.createTask({ title: 'Keep private task' })
    const registry = join(registries[0], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))

    const candidate = join(dir, 'private-candidate')
    cpSync(old, candidate, { recursive: true })

    const candidates = await recoveryCandidates(
      { path: old, name: 'Demo' },
      [old, candidate],
      dir
    )
    expect(candidates).toContain(candidate)

    await bridge.relocate({ currentPath: old, replacement: candidate, title: 'Demo' })
    expect((await inspectDirectory(candidate)).initialized).toBe(true)
    expect(JSON.parse(readFileSync(join(candidate, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: candidate, title: 'Demo' })
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)).toEqual([candidate])
    expect(bridge.listLocalProjects().map(project => project.workspaceRoot)).toContain(candidate)
    expect(bridge.listLocalProjects().some(project => project.workspaceRoot === old)).toBe(false)
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual([
      expect.objectContaining({ workspaceRoot: candidate })
    ])

    const manual = join(dir, 'private-manual')
    mkdirSync(manual)
    await bridge.relocate({ currentPath: candidate, replacement: manual, title: 'Demo' })
    expect(JSON.parse(readFileSync(join(manual, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: manual })
    expect(new WorkstreamStore({ workspaceRoot: manual }).listTasks().tasks.map(t => t.title))
      .toContain('Keep private task')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)).toEqual([manual])
    expect(bridge.listLocalProjects().some(project => project.workspaceRoot === candidate)).toBe(false)
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual([
      expect.objectContaining({ workspaceRoot: manual })
    ])
    expect(new WorkstreamStore({ workspaceRoot: manual }).readTask(task.id)?.title)
      .toBe('Keep private task')
  })

  it('git-excludes copied .workstream data in the relocated checkout', async () => {
    const old = checkout('git-private-source', 'org/private')
    await bridge.createPrivate(old, 'Git Private')
    new WorkstreamStore({ workspaceRoot: old }).createTask({ title: 'Private task' })
    const target = checkout('git-private-target', 'org/private')
    await bridge.relocate({ currentPath: old, replacement: target, title: 'Git Private' })
    expect(readFileSync(join(target, '.git/info/exclude'), 'utf8'))
      .toMatch(/^\.workstream\/$/m)
    expect(execFileSync('git', ['-C', target, 'status', '--porcelain'], { encoding: 'utf8' }))
      .toBe('')
    expect(existsSync(join(target, '.workstream/state.json'))).toBe(true)
  })

  it('migrates stored project icon keys across database reopen', async () => {
    const dbPath = join(dir, 'project-icons.db')
    const oldPath = join(dir, 'icon-old')
    const newPath = join(dir, 'icon-new')
    const first = new RailDatabase(dbPath)
    await first.init()
    first.setSetting('projectIcons', JSON.stringify({ [oldPath]: 'rocket', PVT_keep: 'star' }))
    migrateStoredProjectIcon(first, oldPath, newPath)
    first.close()

    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(JSON.parse(reopened.getSetting('projectIcons', '{}'))).toEqual({
      [newPath]: 'rocket',
      PVT_keep: 'star'
    })
    reopened.close()
  })

  it('scopes automatic relocation candidates to the repository and board identity', async () => {
    const good = checkout('good-board', 'org/demo')
    state(good, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectOwner: 'org', projectId: 'P1', projectNumber: 1
    } })
    const otherBoard = checkout('other-board', 'org/demo')
    state(otherBoard, { taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'org', repo: 'demo', projectOwner: 'org', projectId: 'P2', projectNumber: 2
    } })
    checkout('same-name-other-repo', 'other/demo')
    const missing = { path: join(dir, 'demo'), name: 'Demo', repo: 'org/demo' }
    const conflicts: string[] = []
    const candidates = await recoveryCandidates(
      missing,
      [],
      dir,
      { id: 'P1', number: 1, owner: 'org', repo: 'org/demo' },
      () => { conflicts.push('conflict') }
    )
    expect(candidates).toContain(good)
    expect(candidates).not.toContain(otherBoard)
    expect(candidates.some(path => path.includes('same-name-other-repo'))).toBe(false)
    expect(conflicts).toContain('conflict')
  })

  it('rejects a private relocation into a directory owned by another project', async () => {
    const old = join(dir, 'private-source')
    const other = join(dir, 'private-other')
    mkdirSync(old)
    mkdirSync(other)
    await bridge.createPrivate(old, 'Source')
    await bridge.createPrivate(other, 'Other')
    const otherState = join(other, '.workstream/state.json')
    const before = readFileSync(otherState, 'utf8')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: other,
      title: 'Source'
    })).rejects.toThrow('Target belongs to another project')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot).sort())
      .toEqual([old, other].sort())
    expect(readFileSync(otherState, 'utf8')).toBe(before)

    const sameTitle = join(dir, 'private-same-title')
    mkdirSync(sameTitle)
    await bridge.createPrivate(sameTitle, 'Source')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: sameTitle,
      title: 'Source'
    })).rejects.toThrow('Target belongs to another project')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot).sort())
      .toEqual([old, other, sameTitle].sort())
  })

  it('rejects same-name different-repository and same-repo different-board relocation without writes', async () => {
    const old = checkout('demo', 'org/demo')
    const board = {
      enabled: true,
      owner: 'org',
      repo: 'demo',
      projectId: 'P1',
      projectNumber: 1,
      projectOwner: 'org'
    }
    state(old, { title: 'Demo', taskSource: 'github_project', githubProject: board })
    db.setRepoLocalPath('org/demo', old)
    bridge.listLocalProjects()
    const registry = join(registries[0], 'projects.json')
    const originalRegistry = JSON.stringify([{ workspaceRoot: old, title: 'Demo' }])
    writeFileSync(registry, originalRegistry)
    const expectedBoard = { id: 'P1', number: 1, owner: 'org', repo: 'org/demo' }

    const otherRepo = checkout('other-demo', 'other/demo')
    const otherTargetState = join(otherRepo, '.workstream/state.json')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: otherRepo,
      repo: 'org/demo',
      title: 'Demo',
      board: expectedBoard
    })).rejects.toThrow('Repository mismatch')
    expect(db.getRepoLocalPath('org/demo')).toBe(old)
    expect(readFileSync(registry, 'utf8')).toBe(originalRegistry)
    expect(existsSync(otherTargetState)).toBe(false)

    const otherBoard = checkout('demo-board-2', 'org/demo')
    state(otherBoard, {
      title: 'Demo',
      taskSource: 'github_project',
      githubProject: { ...board, projectId: 'P2', projectNumber: 2 }
    })
    const otherBoardState = join(otherBoard, '.workstream/state.json')
    const beforeBoard = readFileSync(otherBoardState, 'utf8')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: otherBoard,
      repo: 'org/demo',
      title: 'Demo',
      board: expectedBoard
    })).rejects.toThrow('Board mismatch')
    expect(db.getRepoLocalPath('org/demo')).toBe(old)
    expect(readFileSync(registry, 'utf8')).toBe(originalRegistry)
    expect(readFileSync(otherBoardState, 'utf8')).toBe(beforeBoard)

    const goodTarget = checkout('demo-relocated', 'org/demo')
    state(goodTarget, { title: 'Demo', taskSource: 'github_project', githubProject: board })
    await bridge.relocate({
      currentPath: old,
      replacement: goodTarget,
      repo: 'org/demo',
      title: 'Demo',
      board: expectedBoard
    })
    expect(db.getRepoLocalPath('org/demo')).toBe(goodTarget)
    expect((await inspectDirectory(goodTarget)).binding).toMatchObject({
      id: 'P1',
      number: 1,
      repo: 'org/demo'
    })
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual([
      expect.objectContaining({ workspaceRoot: goodTarget })
    ])
    expect(bridge.listLocalProjects().some(project => project.workspaceRoot === old)).toBe(false)
  })

  it('rejects and skips a same-title host-only project during relocation and scanning', async () => {
    const old = join(dir, 'host-source')
    mkdirSync(old)
    await bridge.createPrivate(old, 'Source')
    const hostTarget = join(dir, 'host-only-target')
    mkdirSync(hostTarget)
    state(hostTarget, { title: 'Source', taskSource: 'native' })
    const hostState = readFileSync(join(hostTarget, '.workstream/state.json'), 'utf8')
    const registry = join(registries[0], 'projects.json')
    const hostRegistry = JSON.stringify([{ workspaceRoot: hostTarget, title: 'Source' }])
    writeFileSync(registry, hostRegistry)
    expect(bridge.registeredWorkspaceRoots()).toContain(hostTarget)

    await expect(bridge.relocate({
      currentPath: old,
      replacement: hostTarget,
      title: 'Source'
    })).rejects.toThrow('Target belongs to another project')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)).toEqual([old])
    expect(readFileSync(registry, 'utf8')).toBe(hostRegistry)
    expect(readFileSync(join(hostTarget, '.workstream/state.json'), 'utf8')).toBe(hostState)

    rmSync(old, { recursive: true })
    const recoveries = await bridge.recoveries()
    expect(recoveries.find(entry => entry.path === old)?.candidates ?? []).not.toContain(hostTarget)
  })

  it('relocates into an empty .workstream directory without losing source tasks', async () => {
    const old = join(dir, 'empty-source')
    mkdirSync(old)
    await bridge.createPrivate(old, 'Demo')
    const source = new WorkstreamStore({ workspaceRoot: old })
    const task = source.createTask({ title: 'Keep task across empty target' })
    const target = join(dir, 'empty-target')
    mkdirSync(join(target, '.workstream'), { recursive: true })

    await bridge.relocate({ currentPath: old, replacement: target, title: 'Demo' })
    expect(JSON.parse(readFileSync(join(target, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: target, initialized: true, title: 'Demo' })
    const restored = new WorkstreamStore({ workspaceRoot: target })
    expect(restored.listTasks().tasks.map(item => item.title)).toContain('Keep task across empty target')
    expect(restored.readTask(task.id)?.title).toBe('Keep task across empty target')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)).toEqual([target])
    expect(bridge.listLocalProjects().some(project => project.workspaceRoot === old)).toBe(false)

    const invalid = join(dir, 'non-empty-invalid')
    mkdirSync(join(invalid, '.workstream'), { recursive: true })
    writeFileSync(join(invalid, '.workstream/sentinel.txt'), 'unrelated')
    await expect(bridge.relocate({
      currentPath: target,
      replacement: invalid,
      title: 'Demo'
    })).rejects.toThrow('Unreadable Workstream state')
    expect(readFileSync(join(invalid, '.workstream/sentinel.txt'), 'utf8')).toBe('unrelated')
    expect(db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)).toEqual([target])
  })

  it('aborts relocation when the source checkout cannot be inspected on a non-main branch', async () => {
    const old = checkout('feature-source', 'org/demo')
    state(old, {
      title: 'Demo',
      taskSource: 'github_project',
      githubProject: {
        enabled: true,
        owner: 'org',
        repo: 'demo',
        projectId: 'P1',
        projectNumber: 1,
        projectOwner: 'org'
      }
    })
    db.setRepoLocalPath('org/demo', old)
    const sourceStore = new WorkstreamStore({ workspaceRoot: old })
    const task = sourceStore.createTask({ title: 'Keep branch task' })
    const registry = join(registries[0], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))
    const pluginRegistry = join(dir, 'rail', 'projects.json')
    const beforeState = readFileSync(join(old, '.workstream/state.json'), 'utf8')
    const beforeTask = readFileSync(join(old, '.workstream/tasks', task.id, 'task.json'), 'utf8')
    const beforeRegistry = readFileSync(registry, 'utf8')
    const beforePluginRegistry = existsSync(pluginRegistry)
      ? readFileSync(pluginRegistry, 'utf8')
      : null
    execFileSync('git', ['-C', old, 'symbolic-ref', 'HEAD', 'refs/heads/topic'])
    const target = join(dir, 'feature-target')
    mkdirSync(target)

    await expect(bridge.relocate({
      currentPath: old,
      replacement: target,
      repo: 'org/demo',
      title: 'Demo',
      board: { id: 'P1', number: 1, owner: 'org', repo: 'org/demo' }
    })).rejects.toThrow(/Expected main checkout/)
    expect(readFileSync(join(old, '.workstream/state.json'), 'utf8')).toBe(beforeState)
    expect(readFileSync(join(old, '.workstream/tasks', task.id, 'task.json'), 'utf8')).toBe(beforeTask)
    expect(readFileSync(registry, 'utf8')).toBe(beforeRegistry)
    expect(existsSync(pluginRegistry) ? readFileSync(pluginRegistry, 'utf8') : null)
      .toBe(beforePluginRegistry)
    expect(db.getRepoLocalPath('org/demo')).toBe(old)
    expect(existsSync(join(target, '.workstream'))).toBe(false)
  })

  it('rejects stale target task copies before writing state or host registrations', async () => {
    const old = join(dir, 'stale-source')
    mkdirSync(old)
    await bridge.createPrivate(old, 'Demo')
    const sourceStore = new WorkstreamStore({ workspaceRoot: old })
    const task = sourceStore.createTask({ title: 'Base title' })
    const staleEdited = join(dir, 'stale-edited')
    cpSync(old, staleEdited, { recursive: true })
    sourceStore.updateTask(task.id, { title: 'Fresh title', status: 'done' })
    const staleNew = join(dir, 'stale-new')
    cpSync(old, staleNew, { recursive: true })
    sourceStore.createTask({ title: 'Newer task' })

    const registry = join(registries[0], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))
    const pluginRegistry = join(dir, 'rail', 'projects.json')
    const beforeSourceState = readFileSync(join(old, '.workstream/state.json'), 'utf8')
    const beforeRegistry = readFileSync(registry, 'utf8')
    const beforePluginRegistry = existsSync(pluginRegistry)
      ? readFileSync(pluginRegistry, 'utf8')
      : null
    const beforeLocal = db.listLocalWorkstreamProjects()

    for (const target of [staleEdited, staleNew]) {
      const beforeTargetState = readFileSync(join(target, '.workstream/state.json'), 'utf8')
      await expect(bridge.relocate({
        currentPath: old,
        replacement: target,
        title: 'Demo'
      })).rejects.toThrow(/task content conflict/)
      expect(readFileSync(join(target, '.workstream/state.json'), 'utf8')).toBe(beforeTargetState)
      expect(readFileSync(join(old, '.workstream/state.json'), 'utf8')).toBe(beforeSourceState)
      expect(readFileSync(registry, 'utf8')).toBe(beforeRegistry)
      expect(existsSync(pluginRegistry) ? readFileSync(pluginRegistry, 'utf8') : null)
        .toBe(beforePluginRegistry)
      expect(db.listLocalWorkstreamProjects()).toEqual(beforeLocal)
    }

    const latest = new WorkstreamStore({ workspaceRoot: old })
    expect(latest.readTask(task.id)?.title).toBe('Fresh title')
    expect(latest.listTasks().tasks.map((item) => item.title)).toContain('Newer task')
  })

  it('refuses a relocation whose source does not match the selected workspace identity', async () => {
    const a = join(dir, 'workspace-a')
    const b = join(dir, 'workspace-b')
    mkdirSync(a)
    mkdirSync(b)
    await bridge.createPrivate(a, 'Local root-A')
    await bridge.createPrivate(b, 'Local root-B')
    const target = join(dir, 'workspace-b-moved')
    mkdirSync(target)

    await expect(bridge.relocate({
      currentPath: a,
      replacement: target,
      title: 'Local root-B'
    })).rejects.toThrow('Source belongs to another project')
    expect(db.listLocalWorkstreamProjects().map((entry) => entry.workspaceRoot).sort())
      .toEqual([a, b].sort())
    expect(existsSync(join(target, '.workstream'))).toBe(false)

    await bridge.relocate({
      currentPath: b,
      replacement: target,
      title: 'Local root-B'
    })
    expect(JSON.parse(readFileSync(join(target, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: target, title: 'Local root-B' })
    expect(db.listLocalWorkstreamProjects().map((entry) => entry.workspaceRoot).sort())
      .toEqual([a, target].sort())
  })

  it('allows a registered shared workspace to relocate with its local alias', async () => {
    const root = join(dir, 'shared-alias')
    mkdirSync(root)
    state(root, { title: 'Host', taskSource: 'native' })
    db.upsertLocalWorkstreamProject(root, 'Local')
    const registry = join(registries[0], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: root, title: 'Host' }]))

    const wrongTarget = join(dir, 'shared-alias-wrong')
    mkdirSync(wrongTarget)
    await expect(bridge.relocate({
      currentPath: root,
      replacement: wrongTarget,
      title: 'Other'
    })).rejects.toThrow('Source belongs to another project')
    expect(existsSync(join(wrongTarget, '.workstream'))).toBe(false)

    const target = join(dir, 'shared-alias-target')
    mkdirSync(target)
    await bridge.relocate({ currentPath: root, replacement: target, title: 'Local' })
    expect(JSON.parse(readFileSync(join(target, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: target, title: 'Host' })
    expect(db.listLocalWorkstreamProjects()).toMatchObject([
      { workspaceRoot: target, name: 'Local' }
    ])
    expect(JSON.parse(readFileSync(registry, 'utf8'))).toEqual([
      expect.objectContaining({ workspaceRoot: target })
    ])
  })

  it('rejects a dual-source relocation using another project title without an explicit board', async () => {
    const old = checkout('dual-source', 'org/demo')
    state(old, {
      title: 'Dual Source',
      taskSource: 'github_project',
      githubProject: {
        enabled: true,
        owner: 'org',
        repo: 'demo',
        projectId: 'P1',
        projectNumber: 1,
        projectOwner: 'org'
      }
    })
    db.upsertLocalWorkstreamProject(old, 'Dual Source')
    const target = join(dir, 'dual-source-target')
    mkdirSync(target)

    await expect(bridge.relocate({
      currentPath: old,
      replacement: target,
      title: 'Other project'
    })).rejects.toThrow('Source belongs to another project')
    expect(existsSync(join(target, '.workstream'))).toBe(false)

    await bridge.relocate({ currentPath: old, replacement: target, title: 'Dual Source' })
    expect(JSON.parse(readFileSync(join(target, '.workstream/state.json'), 'utf8')))
      .toMatchObject({ workspaceRoot: target, title: 'Dual Source' })
  })

  it('rejects target task source and plan conflicts before writing', async () => {
    const old = join(dir, 'conflict-source')
    mkdirSync(old)
    await bridge.createPrivate(old, 'Demo')
    const sourceStore = new WorkstreamStore({ workspaceRoot: old })
    const task = sourceStore.createTask({ title: 'Shared task' })
    const sourceStatePath = join(old, '.workstream/state.json')
    const sourceTaskPath = sourceStore.taskJsonPath(task.id)
    const sourcePlanPath = sourceStore.taskPlanPath(task.id)
    const beforeSourceState = readFileSync(sourceStatePath, 'utf8')
    const beforeSourceTask = readFileSync(sourceTaskPath, 'utf8')
    const beforeSourcePlan = readFileSync(sourcePlanPath, 'utf8')
    const registry = join(registries[0], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))
    const beforeRegistry = readFileSync(registry, 'utf8')
    const beforeLocal = db.listLocalWorkstreamProjects()

    const planTarget = join(dir, 'conflict-plan-target')
    cpSync(old, planTarget, { recursive: true })
    writeFileSync(
      join(planTarget, '.workstream/tasks', task.id, 'plan.md'),
      beforeSourcePlan + '\nChanged target plan'
    )
    const beforePlanState = readFileSync(join(planTarget, '.workstream/state.json'), 'utf8')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: planTarget,
      title: 'Demo'
    })).rejects.toThrow(/task content conflict/)
    expect(readFileSync(join(planTarget, '.workstream/state.json'), 'utf8')).toBe(beforePlanState)
    expect(readFileSync(join(planTarget, '.workstream/tasks', task.id, 'plan.md'), 'utf8'))
      .toBe(beforeSourcePlan + '\nChanged target plan')
    expect(readFileSync(sourceStatePath, 'utf8')).toBe(beforeSourceState)
    expect(readFileSync(sourceTaskPath, 'utf8')).toBe(beforeSourceTask)
    expect(readFileSync(sourcePlanPath, 'utf8')).toBe(beforeSourcePlan)
    expect(readFileSync(registry, 'utf8')).toBe(beforeRegistry)
    expect(db.listLocalWorkstreamProjects()).toEqual(beforeLocal)

    const sourceTarget = join(dir, 'conflict-source-target')
    cpSync(old, sourceTarget, { recursive: true })
    const targetTaskPath = join(sourceTarget, '.workstream/tasks', task.id, 'task.json')
    const targetTask = JSON.parse(readFileSync(targetTaskPath, 'utf8'))
    targetTask.taskSource = 'github_project'
    writeFileSync(targetTaskPath, JSON.stringify(targetTask, null, 2))
    const beforeSourceTargetState = readFileSync(join(sourceTarget, '.workstream/state.json'), 'utf8')
    await expect(bridge.relocate({
      currentPath: old,
      replacement: sourceTarget,
      title: 'Demo'
    })).rejects.toThrow(/task content conflict/)
    expect(readFileSync(join(sourceTarget, '.workstream/state.json'), 'utf8')).toBe(beforeSourceTargetState)
    expect(JSON.parse(readFileSync(targetTaskPath, 'utf8')).taskSource).toBe('github_project')
    expect(readFileSync(registry, 'utf8')).toBe(beforeRegistry)
    expect(db.listLocalWorkstreamProjects()).toEqual(beforeLocal)

    const legacy = join(dir, 'conflict-legacy')
    mkdirSync(legacy)
    await bridge.createPrivate(legacy, 'Legacy')
    const legacyStore = new WorkstreamStore({ workspaceRoot: legacy })
    const legacyTask = legacyStore.createTask({ title: 'Legacy task' })
    const legacyTaskPath = legacyStore.taskJsonPath(legacyTask.id)
    const legacyRecord = JSON.parse(readFileSync(legacyTaskPath, 'utf8'))
    delete legacyRecord.taskSource
    writeFileSync(legacyTaskPath, JSON.stringify(legacyRecord, null, 2))
    const legacyTarget = join(dir, 'conflict-legacy-target')
    cpSync(legacy, legacyTarget, { recursive: true })
    const legacyTargetStatePath = join(legacyTarget, '.workstream/state.json')
    const legacyTargetState = JSON.parse(readFileSync(legacyTargetStatePath, 'utf8'))
    legacyTargetState.taskSource = 'github_project'
    writeFileSync(legacyTargetStatePath, JSON.stringify(legacyTargetState, null, 2))
    const beforeLegacyTargetState = readFileSync(legacyTargetStatePath, 'utf8')
    const beforeLegacyLocal = db.listLocalWorkstreamProjects()
    await expect(bridge.relocate({
      currentPath: legacy,
      replacement: legacyTarget,
      title: 'Legacy'
    })).rejects.toThrow(/task content conflict/)
    expect(readFileSync(legacyTargetStatePath, 'utf8')).toBe(beforeLegacyTargetState)
    expect(readFileSync(legacyTaskPath, 'utf8')).toContain('"Legacy task"')
    expect(readFileSync(registry, 'utf8')).toBe(beforeRegistry)
    expect(db.listLocalWorkstreamProjects()).toEqual(beforeLegacyLocal)
  })

  it('rolls back target data, database bindings, local registrations and host registries when registration fails', async () => {
    const old = checkout('rollback-source', 'org/demo')
    state(old, {
      title: 'Demo',
      taskSource: 'github_project',
      githubProject: {
        enabled: true,
        owner: 'org',
        repo: 'demo',
        projectOwner: 'org',
        projectId: 'P1',
        projectNumber: 1
      }
    })
    const sourceStore = new WorkstreamStore({ workspaceRoot: old })
    const task = sourceStore.createTask({ title: 'Keep rollback task' })
    writeFileSync(sourceStore.taskPlanPath(task.id), '# Rollback plan\n')
    db.setRepoLocalPath('org/demo', old)
    db.upsertLocalWorkstreamProject(old, 'Local Demo')
    const hiddenPathKey = 'hiddenLocal:' + old
    const hiddenTargetKey = 'hiddenLocal:' + join(dir, 'rollback-target')
    const identityPathKey = 'workspaceIdentity:' + old
    const identityRepoKey = 'workspaceIdentity:' + JSON.stringify([old, 'org/demo'])
    db.setSetting(hiddenPathKey, '1')
    db.setSetting(hiddenTargetKey, '1')
    db.setSetting(identityPathKey, JSON.stringify({ name: 'Demo', native: true, active: false }))
    db.setSetting(identityRepoKey, JSON.stringify({
      name: 'Demo',
      native: true,
      active: true,
      board: { id: 'P1', number: 1, owner: 'org', repo: 'org/demo' }
    }))

    const target = checkout('rollback-target', 'org/demo')
    const targetExclude = join(target, '.git/info/exclude')
    const beforeTargetExclude = readFileSync(targetExclude, 'utf8')
    const registry = join(registries[0], 'projects.json')
    const secondRegistry = join(registries[1], 'projects.json')
    writeFileSync(registry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))
    writeFileSync(secondRegistry, JSON.stringify([{ workspaceRoot: old, title: 'Demo' }]))
    const sourceState = readFileSync(join(old, '.workstream/state.json'), 'utf8')
    const sourceTask = readFileSync(sourceStore.taskJsonPath(task.id), 'utf8')
    const sourcePlan = readFileSync(sourceStore.taskPlanPath(task.id), 'utf8')
    const registryDirsToCheck = [...new Set([...registries, join(dir, 'rail')])]
    const registryFiles = ['projects.json', 'active-orchestrators.json', 'conversation-workspaces.json']
    const beforeRegistries = new Map(
      registryDirsToCheck.flatMap((directory) => registryFiles.map((name) => {
        const file = join(directory, name)
        return [file, existsSync(file) ? readFileSync(file, 'utf8') : null]
      }))
    )
    const beforeBindings = db.listRepoLocalPaths()
    const beforeLocal = db.listLocalWorkstreamProjects()
    const beforeSettings = new Map(
      [hiddenPathKey, hiddenTargetKey, identityPathKey, identityRepoKey]
        .map((key) => [key, db.getSetting(key, '\u0000missing')])
    )

    const actualStorage = await vi.importActual<typeof import('@rail/core/storage')>('@rail/core/storage')
    const relocateMock = vi.mocked(storage.relocateKnownProject)
    let successfulWrites = 0
    relocateMock.mockImplementation((pluginDataDir, oldRoot, workspaceRoot, title) => {
      const file = join(pluginDataDir, 'projects.json')
      const exists = existsSync(file)
      if (exists && successfulWrites >= 1) throw new Error('registry write failed')
      actualStorage.relocateKnownProject(pluginDataDir, oldRoot, workspaceRoot, title)
      if (exists) successfulWrites += 1
    })
    try {
      await expect(bridge.relocate({
        currentPath: old,
        replacement: target,
        repo: 'org/demo',
        title: 'Demo'
      })).rejects.toThrow('registry write failed')
    } finally {
      relocateMock.mockImplementation(actualStorage.relocateKnownProject)
    }

    expect(readFileSync(join(old, '.workstream/state.json'), 'utf8')).toBe(sourceState)
    expect(readFileSync(sourceStore.taskJsonPath(task.id), 'utf8')).toBe(sourceTask)
    expect(readFileSync(sourceStore.taskPlanPath(task.id), 'utf8')).toBe(sourcePlan)
    expect(existsSync(join(target, '.workstream'))).toBe(false)
    expect(readFileSync(targetExclude, 'utf8')).toBe(beforeTargetExclude)
    expect(db.getRepoLocalPath('org/demo')).toBe(old)
    expect(db.listRepoLocalPaths()).toEqual(beforeBindings)
    expect(db.listLocalWorkstreamProjects()).toEqual(beforeLocal)
    for (const [key, value] of beforeSettings) {
      expect(db.getSetting(key, '\u0000missing')).toBe(value)
    }
    for (const [file, content] of beforeRegistries) {
      expect(existsSync(file) ? readFileSync(file, 'utf8') : null).toBe(content)
    }
    expect(bridge.listLocalProjects().some((project) => project.workspaceRoot === target)).toBe(false)
  })
})
