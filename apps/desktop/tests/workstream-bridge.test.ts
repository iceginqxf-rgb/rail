import childProcess from 'node:child_process'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildWorkstreamBrief } from '@rail/core/brief'
import { WorkstreamStore } from '@rail/core/storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { workspaceForBoard } from '../src/shared/project-navigation'
import { RailDatabase } from '../src/main/db'
import { WorkstreamBridge, WorkstreamWatcher } from '../src/main/workstream-bridge'
import type { WorkstreamUpdate } from '../src/shared/types'

const question = { header: 'Review', question: 'Proceed?', options: ['Yes', 'No'], context: '' }
const answers = [{ header: question.header, question: question.question, answer: 'Yes' }]

describe('Desktop Workstream', () => {
  let dir: string
  let db: RailDatabase
  let bridge: WorkstreamBridge
  let events: WorkstreamUpdate[]

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'rail-bridge-')))
    vi.stubEnv('WORKSTREAM_DATA_DIR', join(dir, 'profiles'))
    writeFileSync(join(dir, 'rail.db'), 'old database')
    db = new RailDatabase(join(dir, 'rail-v2.db'))
    await db.init()
    events = []
    bridge = new WorkstreamBridge(db, event => events.push(event), () => [join(dir, 'profiles')])
  })

  afterEach(() => {
    bridge.dispose()
    db.close()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  function project(name: string) {
    const store = new WorkstreamStore({ workspaceRoot: join(dir, name) })
    store.initializeProject(name)
    return store
  }

  it('persists only project metadata in a new database and leaves old data intact', async () => {
    expect(db.listLocalWorkstreamProjects()).toEqual([])
    const store = project('one')
    const root = store.workspaceRoot
    const first = bridge.addLocalProject(root)
    bridge.addLocalProject(root, 'renamed')
    bridge.dispose()
    db.close()
    db = new RailDatabase(join(dir, 'rail-v2.db'))
    await db.init()
    expect(db.listLocalWorkstreamProjects()).toEqual([
      { workspaceRoot: root, name: 'renamed', addedAt: first.addedAt, lastOpenedAt: expect.any(String) }
    ])
    db.removeLocalWorkstreamProject(root)
    expect(db.listLocalWorkstreamProjects()).toEqual([])
    expect(store.isInitialized()).toBe(true)
    expect(readFileSync(join(dir, 'rail.db'), 'utf8')).toBe('old database')
  })

  it('deduplicates repository bindings and filters and sorts both inbox queues without gh or network', () => {
    const a = project('a')
    const b = project('b')
    const pending = a.queueQuestions({ questions: [question] })
    const done = a.queueQuestions({ questions: [question] })
    a.answerQuestionSet(done.id, answers)
    const item = b.addAttentionItem({ note: 'review', target: 'readme' })
    b.dismissAttentionItem(b.addAttentionItem({ note: 'skip', target: 'readme' }).id)
    writeFileSync(a.questionsPath, JSON.stringify(a.listQuestionSets().map(q => ({ ...q, createdAt: '2020-01-01T00:00:00Z' }))))
    db.setRepoLocalPath('org/a', a.workspaceRoot)
    db.setRepoLocalPath('org/b', b.workspaceRoot)
    db.setRepoLocalPath('org/blocked', homedir())
    bridge.addLocalProject(a.workspaceRoot)
    const fetch = vi.spyOn(globalThis, 'fetch')
    const exec = vi.spyOn(childProcess, 'execFile')
    const spawn = vi.spyOn(childProcess, 'spawnSync')
    const readTasks = vi.spyOn(WorkstreamStore.prototype, 'listAllTasks')
    expect(bridge.getGlobalInbox()).toMatchObject({
      totalPending: 2,
      items: [
        { kind: 'attention', id: item.id, workspaceRoot: b.workspaceRoot },
        { kind: 'question', id: pending.id, workspaceRoot: a.workspaceRoot, projectName: 'a' }
      ]
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(exec).not.toHaveBeenCalled()
    expect(spawn).not.toHaveBeenCalled()
    expect(readTasks).not.toHaveBeenCalled()
    bridge.removeLocalProject(a.workspaceRoot)
    expect(bridge.listLocalProjects().map(p => p.source)).toEqual(['github', 'github'])
    writeFileSync(a.questionsPath, '{')
    expect(bridge.getGlobalInbox().totalPending).toBe(1)
  })

  it('keeps the remote board for missing, native, disabled and rebound workspaces', async () => {
    const root = join(dir, 'checkout')
    mkdirSync(root)
    const board = { id: 'PVT_A', number: 8, defaultRepoNameWithOwner: 'org/example' }
    db.replaceAccountProjects('org', [{
      ...board, title: 'Board A', shortDescription: '', url: '', closed: false,
      statusFieldId: null, priorityFieldId: null, updatedAt: new Date().toISOString(), fields: []
    }])
    db.setProjectDefaultRepo(board.id, 'R_1', board.defaultRepoNameWithOwner)
    const alias = join(dir, 'checkout-alias')
    symlinkSync(root, alias, 'dir')
    bridge.addLocalProject(root)
    db.setRepoLocalPath('org/example', alias)
    bridge.refreshProjects()
    const match = () => workspaceForBoard(board, db.listRepoLocalPaths(), bridge.listLocalProjects())
    expect(match()).toBeUndefined()
    expect(existsSync(join(root, '.workstream'))).toBe(false)
    const store = project('checkout')
    const githubProject = { enabled: true, owner: 'Org', repo: 'Example', projectId: 'PVT_A', projectNumber: 8, autoSyncOnTaskUpdate: false }
    store.saveState({ taskSource: 'native', githubProject })
    expect(match()).toBeUndefined()
    store.saveState({ taskSource: 'github_project', githubProject: { ...githubProject, enabled: false } })
    expect(match()).toBeUndefined()
    store.saveState({ taskSource: 'github_project', githubProject })
    expect(match()?.workspaceRoot).toBe(root)
    expect(bridge.getProjectBrief(root, board.id).state.initialized).toBe(true)
    expect((await bridge.callTool(root, 'app_get_snapshot', {}, board.id)).isError).toBeFalsy()
    await vi.waitFor(() => expect(events.some(e => e.scope === 'global_inbox')).toBe(true))
    events.length = 0
    store.saveState({ githubProject: { ...githubProject, projectId: 'PVT_B', projectNumber: 9 } })
    expect(match()).toBeUndefined()
    await vi.waitFor(() => expect(events.some(e => e.scope === 'global_inbox')).toBe(true))
    expect((await bridge.callTool(root, 'app_get_snapshot', {}, board.id)).isError).toBe(true)
    expect(bridge.getProjectBrief(root, board.id).workspaceBlockedReason).toBeDefined()
  })

  it('rejects desktop PR merges without the reviewed commit before invoking a tool', async () => {
    const root = project('review').workspaceRoot
    bridge.addLocalProject(root)
    for (const expectedHeadOid of [undefined, 'short', '0'.repeat(40)]) {
      const result = await bridge.callTool(root, 'app_merge_pr', { prNumber: 7, expectedRepo: 'org/demo', expectedHeadOid })
      expect(result).toMatchObject({ isError: true, text: expect.stringMatching(/reviewed commit/i) })
    }
  })

  it('shares the open_workstream brief, including live changes and uninitialized projects', () => {
    const store = project('brief')
    const root = store.workspaceRoot
    bridge.addLocalProject(root)
    store.updateLedger({ current: 'review' })
    store.queueQuestions({ questions: [question] })
    store.createTask({ title: 'active', status: 'todo' })
    expect(bridge.getProjectBrief(root)).toEqual(buildWorkstreamBrief(store))
    store.createTask({ title: 'closed', status: 'done' })
    expect(bridge.getProjectBrief(root).board).toMatchObject({ totalTasks: 2, doneTasksTotal: 1 })
    const empty = join(dir, 'empty')
    mkdirSync(empty)
    bridge.addLocalProject(empty)
    expect(bridge.getProjectBrief(empty).state.initialized).toBe(false)
    expect(existsSync(join(empty, '.workstream'))).toBe(false)
  })

  it('rejects disallowed, aliased and unregistered roots and argument overrides', async () => {
    const root = project('bound').workspaceRoot
    const alias = join(dir, 'alias')
    symlinkSync(homedir(), alias)
    const cache = join(dir, '.codex/plugins/cache/pkg')
    mkdirSync(cache, { recursive: true })
    for (const path of ['/', homedir(), '.', cache, alias]) {
      expect(() => bridge.addLocalProject(path)).toThrow()
      expect(bridge.getProjectBrief(path).workspaceBlockedReason).toBe('non_project_dir')
      expect((await bridge.callTool(path, 'app_get_snapshot', {})).isError).toBe(true)
    }
    expect((await bridge.callTool(root, 'app_get_snapshot', {})).isError).toBe(true)
    bridge.addLocalProject(root)
    expect((await bridge.callTool(root, 'app_get_snapshot', { workspaceRoot: alias })).isError).toBe(true)
    expect((await bridge.callTool(root, 'take_over_workstream', {})).isError).toBe(true)
    expect((await bridge.callTool(root, 'app_merge_and_verify', { prNumbers: [1] })).isError).toBe(true)
  })

  it('uses core schemas and writes answers and dismissals to the source queues', async () => {
    const store = project('actions')
    const root = store.workspaceRoot
    const q = store.queueQuestions({ questions: [question] })
    const a = store.addAttentionItem({ target: 'report', note: 'review' })
    renameSync(store.attentionPath, join(store.workstreamDir, 'attention.json'))
    bridge.addLocalProject(root)
    const snapshot = await bridge.callTool(root, 'app_get_snapshot', {})
    expect(snapshot.structuredContent).toMatchObject({
      state: { initialized: true }, pendingQuestions: [{ id: q.id }], attentionItems: [{ id: a.id }]
    })
    expect(bridge.getGlobalInbox().totalPending).toBe(2)
    expect((await bridge.callTool(root, 'app_answer_question', { questionSetId: q.id })).isError).toBe(true)
    expect(store.listQuestionSets()[0].status).toBe('pending')
    await bridge.callTool(root, 'app_answer_question', { questionSetId: q.id, answers })
    await bridge.callTool(root, 'app_dismiss_attention', { id: a.id })
    expect(store.listQuestionSets()[0].status).toBe('answered')
    expect(store.listAttentionItems()[0].dismissed).toBe(true)
    expect(bridge.getGlobalInbox().totalPending).toBe(0)
  })

  it('updates the registered orchestrator profile without taking over the project', async () => {
    const store = project('profiles-owner')
    store.saveState({ orchestratorHost: 'codex' })
    bridge.addLocalProject(store.workspaceRoot)
    const result = await bridge.callTool(store.workspaceRoot, 'app_update_worker_profile', {
      autoNotifyOrchestrator: false
    })
    expect(result.isError).toBeFalsy()
    expect(bridge.getProjectBrief(store.workspaceRoot).host).toBe('codex')
    expect(store.getState().orchestratorHost).toBe('codex')
    expect(JSON.parse(readFileSync(join(store.workstreamDir, 'profiles.codex.json'), 'utf8')))
      .toMatchObject({ autoNotifyOrchestrator: false })
  })

  it('reads shared files and rejects traversal and symlinks outside the project', async () => {
    const store = project('shared')
    const root = store.workspaceRoot
    bridge.addLocalProject(root)
    const file = join(store.sharedDir, 'report.md')
    writeFileSync(file, 'review')
    symlinkSync(join(dir, 'rail.db'), join(store.sharedDir, 'link'))
    expect(bridge.resolveLocalPath(root, file)).toBe(file)
    expect(() => bridge.resolveLocalPath(root, join(store.sharedDir, 'link'))).toThrow()
    for (const path of [file, 'report.md']) {
      expect(await bridge.callTool(root, 'app_read_file', { path })).toMatchObject({ text: 'review' })
    }
    for (const path of ['link', '../state.json', dir]) {
      expect((await bridge.callTool(root, 'app_read_file', { path })).isError).toBe(true)
    }
  })

  it('notices external initialization and keeps watching nested files and both inbox queues', async () => {
    const root = join(dir, 'external')
    mkdirSync(root)
    bridge.addLocalProject(root)
    bridge.watchProject(root)
    writeFileSync(join(root, 'README.md'), 'unrelated')
    await delay(300)
    expect(events).toEqual([])

    // Another host creates and populates the directory before the event loop resumes.
    const store = project('external')
    store.queueQuestions({ questions: [question] })
    const scopes = () => events.map(event => event.scope).sort()
    await vi.waitFor(() => expect(scopes()).toEqual(['global_inbox', 'project']), { timeout: 3000 })
    expect(bridge.getGlobalInbox().totalPending).toBe(1)
    expect(bridge.getProjectBrief(root).state.initialized).toBe(true)

    events.length = 0
    store.updateLedger({ current: 'external change' })
    await vi.waitFor(() => expect(scopes()).toEqual(['project']), { timeout: 3000 })
    events.length = 0
    for (let i = 0; i < 3; i++) store.addAttentionItem({ target: 'report', note: 'review' })
    await vi.waitFor(() => expect(scopes()).toEqual(['global_inbox', 'project']), { timeout: 3000 })
    expect(bridge.getGlobalInbox().totalPending).toBe(4)
  })

  it('cancels root watches before external initialization on switch, removal and disposal', async () => {
    const roots = ['first', 'second', 'third'].map(name => join(dir, name))
    for (const root of roots) {
      mkdirSync(root)
      bridge.addLocalProject(root)
      bridge.watchProject(root)
    }
    bridge.removeLocalProject(roots[1])
    project('first')
    project('second')
    await vi.waitFor(() => expect(events).toMatchObject([
      { workspaceRoot: roots[0], scope: 'global_inbox' }
    ]), { timeout: 3000 })
    bridge.dispose()
    project('third')
    await delay(350)
    expect(events).toHaveLength(1)
  })

  it('attaches both watches when a project is initialized after selection', async () => {
    const root = join(dir, 'new')
    mkdirSync(root)
    bridge.addLocalProject(root)
    bridge.watchProject(root)
    const result = await bridge.callTool(root, 'app_init_workstream', { title: 'New project' })
    expect(result.structuredContent).toMatchObject({ state: { initialized: true, workspaceRoot: root } })
    const store = new WorkstreamStore({ workspaceRoot: root })
    store.queueQuestions({ questions: [question] })
    await vi.waitFor(() => expect(new Set(events.map(e => e.scope))).toEqual(new Set(['project', 'global_inbox'])), { timeout: 3000 })
    bridge.removeLocalProject(root)
    events.length = 0
    store.queueQuestions({ questions: [question] })
    await delay(350)
    expect(events).toEqual([])
  })

  it('debounces atomic replacements, tracks nested changes, switches and disposes', async () => {
    const a = project('first')
    const b = project('second')
    // macOS can deliver the two state.json creation events after the watches
    // start. Let fixture writes settle before measuring the question burst.
    await delay(350)
    const watcher = new WorkstreamWatcher(event => events.push(event))
    try {
      watcher.watchProject(dir)
      watcher.watchInbox([a.workspaceRoot, b.workspaceRoot])
      watcher.watchProject(a.workspaceRoot)
      // As for the second checkout below, allow macOS to attach both recursive watches.
      await delay(150)
      for (let i = 0; i < 4; i++) a.queueQuestions({ questions: [question] })
      await vi.waitFor(() => expect(events.map(e => e.scope).sort()).toEqual(['global_inbox', 'project']), { timeout: 3000 })
      expect(events.map(event => event.workspaceRoot)).toEqual([a.workspaceRoot, a.workspaceRoot])
      watcher.watchProject(b.workspaceRoot)
      // Starting a new recursive OS watch is asynchronous on macOS.
      await delay(150)
      a.updateLedger({ current: 'old' })
      b.updateLedger({ current: 'new' })
      await vi.waitFor(() => expect(events[2]).toMatchObject({ workspaceRoot: b.workspaceRoot, scope: 'project' }), { timeout: 3000 })
      b.queueQuestions({ questions: [question] })
      watcher.dispose()
      a.queueQuestions({ questions: [question] })
      await delay(350)
      expect(events).toHaveLength(3)
    } finally {
      watcher.dispose()
    }
  })
})
