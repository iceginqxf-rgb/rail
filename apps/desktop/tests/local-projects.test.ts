import { WorkstreamStore } from '@rail/core/storage'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { hasLocalBinding, inspectDirectory, recoveryCandidates, registryDirs } from '../src/main/local-projects'
import { WorkstreamBridge, WorkstreamWatcher } from '../src/main/workstream-bridge'
import { hostEntry, sidebarProjects } from '../src/shared/project-navigation'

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
