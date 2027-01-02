import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamStore } from '@rail/core/storage'
import * as localMilestones from '../src/shared/local-milestones'
import * as projectViews from '../src/shared/project-views'
import * as projectWorkspace from '../src/shared/project-workspace'
import * as workspaceModel from '../src/shared/workspace-model'
import type { RailWorkspace, WorkstreamUpdate } from '../src/shared/types'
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

async function setupWorkspace(onUpdate: (event: WorkstreamUpdate) => void = () => {}) {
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
  const bridge = new WorkstreamBridge(db, onUpdate, manager)
  cleanup.push(() => {
    bridge.dispose()
    db.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  return { root, bridge, pluginDataDir: path.join(base, 'plugin-data') }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

async function waitFor(check: () => boolean, timeoutMs = 1200): Promise<boolean> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return check()
}

function loadStore(bridge: WorkstreamBridge, workspace: RailWorkspace) {
  let state: Record<string, unknown>
  const set = (partial: unknown): void => {
    const patch = typeof partial === 'function'
      ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
      : partial as Record<string, unknown>
    state = { ...state, ...patch }
  }
  const get = (): Record<string, unknown> => state
  const create = (initializer: (setter: typeof set, getter: typeof get) => Record<string, unknown>) => {
    state = initializer(set, get)
    const hook = (selector?: (value: Record<string, unknown>) => unknown) =>
      selector ? selector(state) : state
    ;(hook as unknown as { getState: () => Record<string, unknown>; setState: typeof set }).getState = get
    ;(hook as unknown as { getState: () => Record<string, unknown>; setState: typeof set }).setState = set
    return hook
  }
  const windowStub = {
    rail: {
      workstream: {
        createLocalMilestone: (input: Parameters<WorkstreamBridge['createLocalMilestone']>[0]) =>
          bridge.createLocalMilestone(input),
        createLocalTask: (input: Parameters<WorkstreamBridge['createLocalTask']>[0]) =>
          bridge.createLocalTask(input),
        updateLocalTask: (input: Parameters<WorkstreamBridge['updateLocalTask']>[0]) =>
          bridge.updateLocalTask(input),
        setTaskParent: (input: Parameters<WorkstreamBridge['setTaskParent']>[0]) =>
          bridge.setTaskParent(input),
        watchProject: async (root: string | null, workstreamId?: string) => {
          bridge.watchProject(root, workstreamId)
        }
      },
      workspaces: {
        list: async () => [workspace]
      }
    }
  }
  const modules: Record<string, unknown> = {
    zustand: { create },
    '../../../shared/host-plugins': { canSyncHostPlugin: () => true },
    '../../../shared/project-workspace': projectWorkspace,
    '../../../shared/workspace-model': workspaceModel,
    '../i18n/core': {
      loadLanguagePreference: () => 'en',
      resolveLanguage: () => 'en',
      resolveUserErrorMessageKey: (message: string) => message,
      saveLanguagePreference: () => {},
      translate: (_language: string, key: string) => key
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: windowStub
  }
  vm.runInNewContext(
    transpileModule(
      fs.readFileSync(path.resolve(__dirname, '../src/renderer/src/store/useRailStore.ts'), 'utf8'),
      {
        compilerOptions: {
          target: ScriptTarget.ES2022,
          module: ModuleKind.CommonJS,
          jsx: JsxEmit.ReactJSX
        }
      }
    ).outputText,
    sandbox,
    { filename: 'useRailStore.ts' }
  )
  const store = (sandbox.exports as {
    useRailStore: {
      getState: () => Record<string, unknown>
      setState: (partial: unknown) => void
    }
  }).useRailStore
  store.setState({
    workspaces: [workspace],
    selectedWorkspaceRoot: workspace.root,
    selectedWorkstreamId: workspace.workstreams[0]?.id ?? null
  })
  return store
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
    expect(notMilestone.fields.milestone).toBe(false)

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
    expect(cleared.fields.milestone).toBe(false)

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

  it('persists explicit cancellation of a MILE-N milestone without renaming it', async () => {
    const { root, bridge } = await setupWorkspace()
    const milestone = bridge.createLocalMilestone({ workspaceRoot: root, title: 'Temporary milestone' })
    expect(milestone.id).toMatch(/^MILE-\d+$/)

    const cancelled = bridge.updateLocalTask({
      workspaceRoot: root,
      taskId: milestone.id,
      milestone: false
    })
    expect(cancelled.id).toBe(milestone.id)
    expect(cancelled.fields.milestone).toBe(false)

    const local = bridge.getLocalProject(root)
    const stored = local.tasks.find((task) => task.id === milestone.id)
    expect(stored?.fields.milestone).toBe(false)
    expect(localMilestones.isMilestoneTask(stored!, local.tasks)).toBe(false)
  })

  it('validates local write inputs', async () => {
    const { root, bridge } = await setupWorkspace()
    expect(() => bridge.createLocalMilestone({ workspaceRoot: root, title: '   ' })).toThrow(/title is required/)
    expect(() => bridge.createLocalTask({ workspaceRoot: root, title: 'Bad status', status: 'bogus' as never })).toThrow(/Invalid task status/)
    const task = bridge.createLocalTask({ workspaceRoot: root, title: 'Task' })
    expect(() => bridge.setTaskParent({ workspaceRoot: root, taskId: task.id, parentTaskId: 'MISSING' })).toThrow(/not found/)
  })

  it('keeps a pending filesystem update when the current workstream is reselected', async () => {
    const events: WorkstreamUpdate[] = []
    const { root, bridge } = await setupWorkspace((event) => events.push(event))
    bridge.watchProject(root, 'ws_default')
    bridge.createLocalMilestone({
      workspaceRoot: root,
      workstreamId: 'ws_default',
      title: 'Pending milestone'
    })
    // Let the filesystem event arm the 150ms debounce before reselecting.
    await new Promise((resolve) => setTimeout(resolve, 60))
    bridge.watchProject(root, 'ws_default')
    bridge.watchProject(root, 'ws_default')

    expect(await waitFor(() => events.some((event) =>
      event.scope === 'project' &&
      event.workspaceRoot === root &&
      event.workstreamId === 'ws_default'
    ))).toBe(true)
  })

  it('refreshes shared main and sidebar subscriptions after a milestone write and reselect', async () => {
    const projectListeners = new Set<(event: WorkstreamUpdate) => void>()
    const { root, bridge } = await setupWorkspace((event) => {
      for (const listener of [...projectListeners]) listener(event)
    })
    const workspace = {
      root,
      name: 'Local Project',
      icon: 'terminal',
      color: '',
      updatedAt: '2026-01-02T00:00:00.000Z',
      githubRepos: [],
      repos: [],
      activeWorkstreamId: 'ws_default',
      workstreams: [{
        id: 'ws_default',
        name: 'Default',
        active: true,
        updatedAt: '2026-01-02T00:00:00.000Z'
      }]
    } as unknown as RailWorkspace
    const api: projectWorkspace.ProjectDataApi = {
      getProjectBrief: async (rootArg, workstreamId) => bridge.getProjectBrief(rootArg, workstreamId),
      getLocalProject: async (rootArg, workstreamId) => bridge.getLocalProject(rootArg, workstreamId),
      callTool: async () => ({ isError: false, structuredContent: {} }),
      onUpdated: (callback) => {
        projectListeners.add(callback)
        return () => projectListeners.delete(callback)
      },
      watchProject: async (rootArg, workstreamId) => {
        if (rootArg) bridge.watchProject(rootArg, workstreamId)
        else bridge.watchProject(null)
      }
    }
    const mainUpdates: projectWorkspace.ProjectOverviewData[] = []
    const sidebarUpdates: projectWorkspace.ProjectOverviewData[] = []
    const unMain = projectWorkspace.subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_default',
      onData: (data) => mainUpdates.push(data)
    })
    const unSidebar = projectWorkspace.subscribeSharedProjectData({
      api,
      root,
      workstreamId: 'ws_default',
      onData: (data) => sidebarUpdates.push(data)
    })
    cleanup.push(() => {
      unMain()
      unSidebar()
    })
    await settle()
    expect(mainUpdates.at(-1)?.local.tasks).toHaveLength(0)

    const store = loadStore(bridge, workspace)
    const actions = store.getState() as {
      createLocalMilestone: (input: Parameters<WorkstreamBridge['createLocalMilestone']>[0]) => Promise<unknown>
      selectWorkstream: (rootArg: string, workstreamId: string | null) => void
    }
    await actions.createLocalMilestone({
      workspaceRoot: root,
      workstreamId: 'ws_default',
      title: 'Fresh milestone'
    })
    actions.selectWorkstream(root, 'ws_default')
    await settle()

    const hasFresh = (data: projectWorkspace.ProjectOverviewData) =>
      data.local.tasks.some((task) => task.title === 'Fresh milestone')
    expect(mainUpdates.some(hasFresh)).toBe(true)
    expect(sidebarUpdates.some(hasFresh)).toBe(true)
  })
})

interface DrawerNode {
  type?: unknown
  props?: Record<string, unknown>
}

function findDrawerNode(node: unknown, predicate: (node: DrawerNode) => boolean): DrawerNode | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findDrawerNode(item, predicate)
      if (found) return found
    }
    return null
  }
  if (!node || typeof node !== 'object') return null
  const current = node as DrawerNode
  if (predicate(current)) return current
  return findDrawerNode(current.props?.children, predicate)
}

function renderDrawer(input: {
  workspaceRoot: string
  task: unknown
  tasks: unknown[]
  updateLocalTask: ReturnType<typeof vi.fn>
  setTaskParent: ReturnType<typeof vi.fn>
  onClose: ReturnType<typeof vi.fn>
}) {
  const hooks: unknown[] = []
  const effects: Array<{ deps?: unknown[]; cleanup?: () => void }> = []
  let cursor = 0
  let effectCursor = 0
  let pendingEffects: Array<{
    index: number
    effect: () => void | (() => void)
    deps?: unknown[]
  }> = []
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
        return [hooks[index], (next: unknown) => {
          hooks[index] = typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks[index])
            : next
        }]
      },
      useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
        const index = effectCursor++
        const previous = effects[index]
        const changed = !previous || !deps || !previous.deps ||
          deps.length !== previous.deps.length ||
          deps.some((dep, i) => !Object.is(dep, previous.deps![i]))
        if (changed) pendingEffects.push({ index, effect, deps })
      },
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { X: 'X' },
    '../../../shared/project-views': projectViews,
    '../../../shared/local-milestones': localMilestones,
    '../hooks/useEscapeLayer': { useEscapeLayer: () => {} },
    '../i18n': { useI18n: () => ({ t: (key: string) => key, resolvedLanguage: 'en-US' }) },
    '../store/useRailStore': {
      useRailStore: () => ({
        updateLocalTask: input.updateLocalTask,
        setTaskParent: input.setTaskParent,
        setActiveTab: vi.fn()
      })
    },
    './StatusIcons': { StatusIcon: 'StatusIcon', formatShortDate: (value: string) => value.slice(0, 10) }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name]
  }
  const source = fs.readFileSync(
    path.resolve(__dirname, '../src/renderer/src/components/TaskDetailDrawer.tsx'),
    'utf8'
  )
  vm.runInNewContext(
    transpileModule(source, {
      compilerOptions: {
        target: ScriptTarget.ES2022,
        module: ModuleKind.CommonJS,
        jsx: JsxEmit.ReactJSX
      }
    }).outputText,
    sandbox
  )
  const Drawer = (sandbox.exports as {
    TaskDetailDrawer: (props: Record<string, unknown>) => unknown
  }).TaskDetailDrawer
  return () => {
    cursor = 0
    effectCursor = 0
    pendingEffects = []
    const tree = Drawer({
      task: input.task,
      tasks: input.tasks,
      workspaceRoot: input.workspaceRoot,
      workstreamId: undefined,
      onClose: input.onClose
    })
    for (const pending of pendingEffects) {
      const previous = effects[pending.index]
      if (typeof previous?.cleanup === 'function') previous.cleanup()
      const cleanup = pending.effect()
      effects[pending.index] = {
        deps: pending.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined
      }
    }
    return tree
  }
}

describe('TaskDetailDrawer real bridge integration', () => {
  it('unbinds a child from a milestone and marks it as a milestone in one bridge write', async () => {
    const { root, bridge } = await setupWorkspace()
    const milestone = bridge.createLocalMilestone({ workspaceRoot: root, title: 'Milestone' })
    const child = bridge.createLocalTask({ workspaceRoot: root, title: 'Child', parentTaskId: milestone.id })
    const updateLocalTask = vi.fn((input: Parameters<WorkstreamBridge['updateLocalTask']>[0]) =>
      bridge.updateLocalTask(input)
    )
    const setTaskParent = vi.fn((input: Parameters<WorkstreamBridge['setTaskParent']>[0]) =>
      bridge.setTaskParent(input)
    )
    const onClose = vi.fn()
    const render = renderDrawer({
      workspaceRoot: root,
      task: child,
      tasks: bridge.getLocalProject(root).tasks,
      updateLocalTask,
      setTaskParent,
      onClose
    })
    let tree = render()
    const select = findDrawerNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.milestone')!
    ;(select.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: '' }
    })
    tree = render()
    const checkbox = findDrawerNode(tree, (node) => node.props?.id === `task-milestone-${child.id}`)!
    ;(checkbox.props?.onChange as (event: { target: { checked: boolean } }) => void)({
      target: { checked: true }
    })
    tree = render()
    const form = findDrawerNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(setTaskParent).not.toHaveBeenCalled()
    expect(updateLocalTask).toHaveBeenCalledTimes(1)
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: root,
      taskId: child.id,
      milestone: true,
      parentTaskId: null
    })
    expect(onClose).toHaveBeenCalled()
    const saved = bridge.getLocalProject(root).tasks.find((task) => task.id === child.id)
    expect(saved?.parentTaskId).toBeNull()
    expect(saved?.fields.milestone).toBe(true)
  })

  it('does not submit a stale parent when the milestone was deleted and only the title changes', async () => {
    const { root, bridge, pluginDataDir } = await setupWorkspace()
    const milestone = bridge.createLocalMilestone({ workspaceRoot: root, title: 'Milestone' })
    const child = bridge.createLocalTask({ workspaceRoot: root, title: 'Child', parentTaskId: milestone.id })
    const updateLocalTask = vi.fn((input: Parameters<WorkstreamBridge['updateLocalTask']>[0]) =>
      bridge.updateLocalTask(input)
    )
    const setTaskParent = vi.fn((input: Parameters<WorkstreamBridge['setTaskParent']>[0]) =>
      bridge.setTaskParent(input)
    )
    const onClose = vi.fn()
    const drawerInput = {
      workspaceRoot: root,
      task: child,
      tasks: bridge.getLocalProject(root).tasks,
      updateLocalTask,
      setTaskParent,
      onClose
    }
    const render = renderDrawer(drawerInput)
    let tree = render()
    const titleInput = findDrawerNode(tree, (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel')!
    ;(titleInput.props?.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'Renamed child' }
    })
    tree = render()

    const store = new WorkstreamStore({
      workspaceRoot: root,
      pluginDataDir,
      createIfMissing: false
    })
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(store.deleteTask(milestone.id).deleted).toBe(true)
    const localAfterDelete = bridge.getLocalProject(root)
    const refreshed = localAfterDelete.tasks.find((task) => task.id === child.id)!
    expect(refreshed.parentTaskId).toBeNull()
    expect(refreshed.updatedAt).not.toBe(child.updatedAt)
    drawerInput.task = refreshed
    drawerInput.tasks = localAfterDelete.tasks
    tree = render()
    tree = render()
    const refreshedTitleInput = findDrawerNode(
      tree,
      (node) => node.props?.['aria-label'] === 'taskDrawer.titleLabel'
    )!
    expect(refreshedTitleInput.props?.value).toBe('Renamed child')
    const refreshedParentSelect = findDrawerNode(
      tree,
      (node) => node.props?.['aria-label'] === 'taskDrawer.milestone'
    )!
    expect(refreshedParentSelect.props?.value).toBe('')

    const form = findDrawerNode(tree, (node) => node.type === 'form')!
    await (form.props?.onSubmit as (event: { preventDefault: () => void }) => Promise<void>)({
      preventDefault: () => {}
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(setTaskParent).not.toHaveBeenCalled()
    expect(updateLocalTask).toHaveBeenCalledTimes(1)
    expect(updateLocalTask).toHaveBeenCalledWith({
      workspaceRoot: root,
      taskId: child.id,
      title: 'Renamed child'
    })
    expect(onClose).toHaveBeenCalled()
    const saved = bridge.getLocalProject(root).tasks.find((task) => task.id === child.id)
    expect(saved?.title).toBe('Renamed child')
    expect(saved?.parentTaskId).toBeNull()
  })
})
