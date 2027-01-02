import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as escapeStack from '../src/shared/escape-stack'
import * as projectWorkspace from '../src/shared/project-workspace'
import * as workspaceModel from '../src/shared/workspace-model'

const rendererDir = resolve(__dirname, '../src/renderer/src')

function transpile(source: string): string {
  return transpileModule(source, {
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.CommonJS,
      jsx: JsxEmit.ReactJSX
    }
  }).outputText
}

interface RenderNode {
  type?: unknown
  props?: Record<string, unknown> & { children?: unknown }
}

function findNodes(node: unknown, predicate: (node: RenderNode) => boolean, out: RenderNode[] = []): RenderNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  const current = node as RenderNode
  if (predicate(current)) out.push(current)
  if (current.props && 'children' in current.props) {
    findNodes(current.props.children, predicate, out)
  }
  return out
}

interface AppHarness {
  tree: RenderNode
  listeners: Map<string, Array<(event: unknown) => void>>
  setCommandPaletteOpen: ReturnType<typeof vi.fn>
  workstreamApi: projectWorkspace.ProjectDataApi
  getProjectBrief: ReturnType<typeof vi.fn>
  getLocalProject: ReturnType<typeof vi.fn>
  watchProject: ReturnType<typeof vi.fn>
  emitWorkstreamUpdated: (event: unknown) => void
}

function renderApp(overrides: Record<string, unknown> = {}): AppHarness {
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const addWindowListener = (type: string, listener: (event: unknown) => void): void => {
    const current = listeners.get(type) ?? []
    current.push(listener)
    listeners.set(type, current)
  }
  const removeWindowListener = (type: string, listener: (event: unknown) => void): void => {
    listeners.set(type, (listeners.get(type) ?? []).filter((entry) => entry !== listener))
  }
  const setCommandPaletteOpen = vi.fn()
  const state: Record<string, unknown> = {
    snapshot: {
      accounts: [],
      repos: [],
      repoLocalPaths: {},
      settings: { resolvedTheme: 'dark', fontSize: 'md' },
      syncStatus: { syncing: false }
    },
    workspaces: [],
    activeNav: 'inbox',
    selectedWorkspaceRoot: null,
    selectedWorkstreamId: null,
    activeTab: 'overview',
    showRightPanel: false,
    createProjectOpen: false,
    workspaceSettingsRoot: null,
    settingsOpen: false,
    commandPaletteOpen: false,
    toastMessage: null,
    toastTone: 'done',
    init: vi.fn(async () => {}),
    setSnapshot: vi.fn(),
    setDockState: vi.fn(),
    refreshCurrentView: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
    loadGlobalInbox: vi.fn(async () => {}),
    bumpLocalRevision: vi.fn(),
    setActiveTab: vi.fn(),
    setCommandPaletteOpen,
    setCreateProjectOpen: vi.fn(),
    setFontSize: vi.fn(),
    showToast: vi.fn(),
    loadOsIdentity: vi.fn(async () => {}),
    ...overrides
  }
  const useRailStore = Object.assign(() => state, { getState: () => state })

  const hooks: unknown[] = []
  const effects: Array<() => void> = []
  let cursor = 0
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const component = (name: string): string => name
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => {
        const index = cursor++
        if (!(index in hooks)) hooks[index] = initial
        return [hooks[index], (next: unknown) => {
          hooks[index] = typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks[index])
            : next
        }]
      },
      useEffect: (callback: () => void) => {
        effects.push(callback)
      },
      useMemo: (factory: () => unknown) => factory()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': {
      Check: component('Check'),
      PanelLeft: component('PanelLeft'),
      Plus: component('Plus'),
      RefreshCw: component('RefreshCw')
    },
    '../../shared/escape-stack': escapeStack,
    '../../shared/workspace-model': workspaceModel,
    '../../shared/project-workspace': projectWorkspace,
    './components/CommandPalette': { CommandPalette: component('CommandPalette') },
    './components/CreateProjectModal': { CreateProjectModal: component('CreateProjectModal') },
    './components/DockPopover': { DockPopover: component('DockPopover') },
    './components/ProjectActivity': { ProjectActivity: component('ProjectActivity') },
    './components/ProjectHeader': { ProjectHeader: component('ProjectHeader') },
    './components/ProjectOverview': { ProjectOverview: component('ProjectOverview') },
    './components/ProjectPropertiesPanel': { ProjectPropertiesPanel: component('ProjectPropertiesPanel') },
    './components/PullRequestListView': { PullRequestListView: component('PullRequestListView') },
    './components/SettingsModal': { SettingsModal: component('SettingsModal') },
    './components/Sidebar': { Sidebar: component('Sidebar') },
    './components/WorkspaceSettingsModal': { WorkspaceSettingsModal: component('WorkspaceSettingsModal') },
    './components/WorkstreamViews': {
      GlobalInboxView: component('GlobalInboxView'),
      WorkstreamViews: component('WorkstreamViews')
    },
    './hooks/useEscapeLayer': { useEscapeLayer: () => {} },
    './i18n': { useI18n: () => ({ resolvedLanguage: 'en', t: (key: string) => key }) },
    './store/useRailStore': { useRailStore }
  }
  const documentStub = {
    visibilityState: 'visible',
    documentElement: {
      classList: { toggle: vi.fn() },
      dataset: {} as Record<string, string>,
      lang: ''
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }
  const workstreamListeners = new Set<(event: unknown) => void>()
  const getProjectBrief = vi.fn(async () => null)
  const getLocalProject = vi.fn(async () => ({
    tasks: [],
    ledger: { progressEstimate: 0, current: '', history: [], updatedAt: '' },
    threads: [],
    profile: null
  }))
  const watchProject = vi.fn(async () => {})
  const workstreamApi = {
    getProjectBrief,
    getLocalProject,
    callTool: vi.fn(async () => ({ isError: false, structuredContent: {} })),
    onUpdated: (callback: (event: unknown) => void) => {
      workstreamListeners.add(callback)
      return () => {
        workstreamListeners.delete(callback)
      }
    },
    watchProject
  } as unknown as projectWorkspace.ProjectDataApi
  const windowStub: Record<string, unknown> = {
    innerWidth: 1200,
    innerHeight: 900,
    addEventListener: addWindowListener,
    removeEventListener: removeWindowListener,
    clearTimeout: vi.fn(),
    setTimeout: vi.fn(() => 1),
    rail: {
      workstream: workstreamApi,
      onSyncUpdated: () => () => {},
      onDockUpdated: () => () => {},
      onWorktreesAutoCleaned: () => () => {},
      setWindowVisible: vi.fn()
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: windowStub,
    document: documentStub,
    HTMLElement: class HTMLElement {}
  }
  const source = readFileSync(resolve(rendererDir, 'App.tsx'), 'utf8')
  vm.runInNewContext(transpile(source), sandbox, { filename: 'App.tsx' })
  const App = (sandbox.exports as { App: () => RenderNode }).App
  const tree = App()
  for (const effect of effects) effect()
  return {
    tree,
    listeners,
    setCommandPaletteOpen,
    workstreamApi,
    getProjectBrief,
    getLocalProject,
    watchProject,
    emitWorkstreamUpdated: (event) => {
      for (const listener of [...workstreamListeners]) listener(event)
    }
  }
}

function pressCommandK(harness: AppHarness): { preventDefault: ReturnType<typeof vi.fn> } {
  const preventDefault = vi.fn()
  const event = {
    key: 'k',
    metaKey: true,
    ctrlKey: false,
    repeat: false,
    target: { tagName: 'DIV', isContentEditable: false },
    preventDefault
  }
  for (const listener of harness.listeners.get('keydown') ?? []) listener(event)
  return { preventDefault }
}

function escapeLayerMockArguments(options?: boolean | {
  isModal?: boolean
  priority?: number
  dismissOnModalOpen?: boolean
}): {
  isModal?: boolean
  priority?: number
  dismissOnModalOpen?: boolean
} {
  if (typeof options === 'boolean') return { isModal: options }
  return {
    isModal: options?.isModal,
    priority: options?.priority,
    dismissOnModalOpen: options?.dismissOnModalOpen
  }
}

function renderRenameDialogHook(open: boolean, onClose: () => void): {
  calls: Array<{
    active: boolean
    onEscape: () => void
    isModal?: boolean
    priority?: number
    dismissOnModalOpen?: boolean
  }>
} {
  const calls: Array<{
    active: boolean
    onEscape: () => void
    isModal?: boolean
    priority?: number
    dismissOnModalOpen?: boolean
  }> = []
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (initial: unknown) => [initial, vi.fn()],
      useEffect: () => {},
      useRef: (initial: unknown) => ({ current: initial })
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '../hooks/useEscapeLayer': {
      useEscapeLayer: (
        active: boolean,
        onEscape: () => void,
        options?: boolean | { isModal?: boolean; priority?: number; dismissOnModalOpen?: boolean }
      ) => {
        calls.push({ active, onEscape, ...escapeLayerMockArguments(options) })
      }
    },
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: { setTimeout: () => 1, clearTimeout: () => {} }
  }
  const source = readFileSync(resolve(rendererDir, 'components/RenameDialog.tsx'), 'utf8')
  vm.runInNewContext(transpile(source), sandbox, { filename: 'RenameDialog.tsx' })
  const RenameDialog = (sandbox.exports as {
    RenameDialog: (input: Record<string, unknown>) => unknown
  }).RenameDialog
  RenameDialog({
    open,
    title: 'Rename',
    initialValue: 'demo',
    onClose,
    onConfirm: async () => {}
  })
  return { calls }
}

function renderContextMenuHook(onClose: () => void): {
  calls: Array<{
    active: boolean
    onEscape: () => void
    isModal?: boolean
    priority?: number
    dismissOnModalOpen?: boolean
  }>
} {
  const calls: Array<{
    active: boolean
    onEscape: () => void
    isModal?: boolean
    priority?: number
    dismissOnModalOpen?: boolean
  }> = []
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useEffect: () => {},
      useRef: (initial: unknown) => ({ current: initial })
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '../../../shared/escape-stack': escapeStack,
    '../hooks/useEscapeLayer': {
      useEscapeLayer: (
        active: boolean,
        onEscape: () => void,
        options?: boolean | { isModal?: boolean; priority?: number; dismissOnModalOpen?: boolean }
      ) => {
        calls.push({ active, onEscape, ...escapeLayerMockArguments(options) })
      }
    }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: { innerWidth: 1024, innerHeight: 768 }
  }
  const source = readFileSync(resolve(rendererDir, 'components/ContextMenu.tsx'), 'utf8')
  vm.runInNewContext(transpile(source), sandbox, { filename: 'ContextMenu.tsx' })
  const ContextMenu = (sandbox.exports as {
    ContextMenu: (input: Record<string, unknown>) => unknown
  }).ContextMenu
  ContextMenu({ x: 10, y: 10, items: [], onClose })
  return { calls }
}

interface LifecycleAppHarness {
  state: Record<string, unknown>
  getTree: () => unknown
  dispatchKeydown: (event: Record<string, unknown>) => void
  dispose: () => void
}

function renderAppWithEscapeLifecycle(options?: { innerWidth?: number }): LifecycleAppHarness {
  const windowListeners = new Map<string, Array<{ listener: (event: unknown) => void; capture: boolean }>>()
  const addWindowListener = (type: string, listener: (event: unknown) => void, options?: unknown): void => {
    const capture = typeof options === 'boolean'
      ? options
      : Boolean(options && typeof options === 'object' && (options as { capture?: boolean }).capture)
    const entries = windowListeners.get(type) ?? []
    entries.push({ listener, capture })
    windowListeners.set(type, entries)
  }
  const removeWindowListener = (type: string, listener: (event: unknown) => void): void => {
    windowListeners.set(type, (windowListeners.get(type) ?? []).filter((entry) => entry.listener !== listener))
  }

  interface EffectSlot {
    deps?: unknown[]
    cleanup?: () => void
  }
  interface HookSlot {
    value?: unknown
    effect?: EffectSlot
  }
  interface ComponentHooks {
    slots: HookSlot[]
    cursor: number
    pendingEffects: Array<{ index: number; callback: () => void | (() => void); deps?: unknown[] }>
  }
  const componentHooks = new Map<string, ComponentHooks>()
  let activeComponent = ''
  let rendering = false
  let rerenderPending = false
  let AppComponent: () => unknown = () => null

  const currentHooks = (): ComponentHooks => {
    let entry = componentHooks.get(activeComponent)
    if (!entry) {
      entry = { slots: [], cursor: 0, pendingEffects: [] }
      componentHooks.set(activeComponent, entry)
    }
    return entry
  }
  const depsChanged = (previous: unknown[] | undefined, next: unknown[] | undefined): boolean => {
    if (!next || !previous || previous.length !== next.length) return true
    return next.some((value, index) => !Object.is(value, previous[index]))
  }
  const reactModule = {
    useState: (initial: unknown) => {
      const entry = currentHooks()
      const index = entry.cursor++
      let slot = entry.slots[index]
      if (!slot) {
        slot = {
          value: typeof initial === 'function' ? (initial as () => unknown)() : initial
        }
        entry.slots[index] = slot
      }
      const setValue = (next: unknown): void => {
        const value = typeof next === 'function'
          ? (next as (previous: unknown) => unknown)(slot.value)
          : next
        if (Object.is(slot.value, value)) return
        slot.value = value
        scheduleRender()
      }
      return [slot.value, setValue]
    },
    useEffect: (callback: () => void | (() => void), deps?: unknown[]) => {
      const entry = currentHooks()
      const index = entry.cursor++
      entry.pendingEffects.push({ index, callback, deps })
    },
    useMemo: (factory: () => unknown, deps?: unknown[]) => {
      const entry = currentHooks()
      const index = entry.cursor++
      const slot = entry.slots[index]
      const previous = slot?.value as { deps?: unknown[]; memo: unknown } | undefined
      if (!previous || depsChanged(previous.deps, deps)) {
        const next = { deps, memo: factory() }
        entry.slots[index] = { value: next }
        return next.memo
      }
      return previous.memo
    },
    useRef: (initial: unknown) => {
      const entry = currentHooks()
      const index = entry.cursor++
      if (!entry.slots[index]) entry.slots[index] = { value: { current: initial } }
      return entry.slots[index].value
    }
  }
  const renderComponent = (name: string, component: () => unknown): unknown => {
    const entry = currentHooksFor(name)
    entry.cursor = 0
    entry.pendingEffects = []
    activeComponent = name
    const result = component()
    activeComponent = ''
    for (const effect of entry.pendingEffects) {
      const slot = entry.slots[effect.index] ?? {}
      entry.slots[effect.index] = slot
      const previous = slot.effect
      if (!depsChanged(previous?.deps, effect.deps)) continue
      previous?.cleanup?.()
      const cleanup = effect.callback()
      slot.effect = {
        deps: effect.deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined
      }
    }
    return result
  }
  const currentHooksFor = (name: string): ComponentHooks => {
    let entry = componentHooks.get(name)
    if (!entry) {
      entry = { slots: [], cursor: 0, pendingEffects: [] }
      componentHooks.set(name, entry)
    }
    return entry
  }

  let state: Record<string, unknown> = {}
  const scheduleRender = (): void => {
    if (rendering) {
      rerenderPending = true
      return
    }
    renderAll()
  }
  const setCommandPaletteOpen = vi.fn((next: unknown) => {
    if (state.commandPaletteOpen === next) return
    state.commandPaletteOpen = next
    scheduleRender()
  })
  state = {
    snapshot: {
      accounts: [],
      repos: [],
      repoLocalPaths: {},
      settings: { resolvedTheme: 'dark', fontSize: 'md' },
      syncStatus: { syncing: false }
    },
    workspaces: [],
    activeNav: 'inbox',
    selectedWorkspaceRoot: null,
    selectedWorkstreamId: null,
    activeTab: 'overview',
    showRightPanel: false,
    createProjectOpen: false,
    workspaceSettingsRoot: null,
    settingsOpen: false,
    commandPaletteOpen: false,
    toastMessage: null,
    toastTone: 'done',
    init: vi.fn(async () => {}),
    setSnapshot: vi.fn(),
    setDockState: vi.fn(),
    refreshCurrentView: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
    loadGlobalInbox: vi.fn(async () => {}),
    bumpLocalRevision: vi.fn(),
    setActiveTab: vi.fn(),
    setCommandPaletteOpen,
    setCreateProjectOpen: vi.fn(),
    setFontSize: vi.fn(),
    showToast: vi.fn(),
    loadOsIdentity: vi.fn(async () => {})
  }
  const useRailStore = Object.assign(() => state, { getState: () => state })
  const component = (name: string): string => name
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const documentStub = {
    visibilityState: 'visible',
    documentElement: {
      classList: { toggle: vi.fn() },
      dataset: {} as Record<string, string>,
      lang: ''
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  }
  const windowStub: Record<string, unknown> = {
    innerWidth: options?.innerWidth ?? 1200,
    innerHeight: 900,
    addEventListener: addWindowListener,
    removeEventListener: removeWindowListener,
    clearTimeout: vi.fn(),
    setTimeout: vi.fn(() => 1),
    rail: {
      workstream: { onUpdated: () => () => {} },
      onSyncUpdated: () => () => {},
      onDockUpdated: () => () => {},
      onWorktreesAutoCleaned: () => () => {},
      setWindowVisible: vi.fn()
    }
  }
  const hookSandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => {
      if (name === 'react') return reactModule
      if (name === '../../../shared/escape-stack') return escapeStack
      throw new Error(`Unexpected useEscapeLayer import: ${name}`)
    },
    window: windowStub
  }
  vm.runInNewContext(
    transpile(readFileSync(resolve(rendererDir, 'hooks/useEscapeLayer.ts'), 'utf8')),
    hookSandbox,
    { filename: 'useEscapeLayer.ts' }
  )
  const useEscapeLayer = (hookSandbox.exports as {
    useEscapeLayer: (
      active: boolean,
      onEscape: () => void,
      options?: boolean | { isModal?: boolean; priority?: number; dismissOnModalOpen?: boolean }
    ) => void
  }).useEscapeLayer

  const modules: Record<string, unknown> = {
    react: reactModule,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': {
      Check: component('Check'),
      PanelLeft: component('PanelLeft'),
      Plus: component('Plus'),
      RefreshCw: component('RefreshCw')
    },
    '../../shared/escape-stack': escapeStack,
    '../../shared/workspace-model': workspaceModel,
    '../../shared/project-workspace': projectWorkspace,
    './components/CommandPalette': { CommandPalette: component('CommandPalette') },
    './components/CreateProjectModal': { CreateProjectModal: component('CreateProjectModal') },
    './components/DockPopover': { DockPopover: component('DockPopover') },
    './components/ProjectActivity': { ProjectActivity: component('ProjectActivity') },
    './components/ProjectHeader': { ProjectHeader: component('ProjectHeader') },
    './components/ProjectOverview': { ProjectOverview: component('ProjectOverview') },
    './components/ProjectPropertiesPanel': { ProjectPropertiesPanel: component('ProjectPropertiesPanel') },
    './components/PullRequestListView': { PullRequestListView: component('PullRequestListView') },
    './components/SettingsModal': { SettingsModal: component('SettingsModal') },
    './components/Sidebar': { Sidebar: component('Sidebar') },
    './components/WorkspaceSettingsModal': { WorkspaceSettingsModal: component('WorkspaceSettingsModal') },
    './components/WorkstreamViews': {
      GlobalInboxView: component('GlobalInboxView'),
      WorkstreamViews: component('WorkstreamViews')
    },
    './hooks/useEscapeLayer': { useEscapeLayer },
    './i18n': { useI18n: () => ({ resolvedLanguage: 'en', t: (key: string) => key }) },
    './store/useRailStore': { useRailStore }
  }
  const appSandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    window: windowStub,
    document: documentStub,
    HTMLElement: class HTMLElement {}
  }
  vm.runInNewContext(
    transpile(readFileSync(resolve(rendererDir, 'App.tsx'), 'utf8')),
    appSandbox,
    { filename: 'App.tsx' }
  )
  AppComponent = (appSandbox.exports as { App: () => unknown }).App

  let appTree: unknown = null
  function renderAll(): void {
    if (rendering) {
      rerenderPending = true
      return
    }
    rendering = true
    try {
      do {
        rerenderPending = false
        appTree = renderComponent('App', () => AppComponent())
        renderComponent('CommandPaletteHook', () => {
          useEscapeLayer(
            Boolean(state.commandPaletteOpen),
            () => setCommandPaletteOpen(false),
            { priority: escapeStack.ESCAPE_PRIORITY.popover }
          )
          return null
        })
      } while (rerenderPending)
    } finally {
      rendering = false
    }
  }
  renderAll()

  return {
    state,
    getTree: () => appTree,
    dispatchKeydown: (event) => {
      let stopped = false
      const wrapped = {
        ...event,
        stopPropagation: () => {
          stopped = true
        },
        stopImmediatePropagation: () => {
          stopped = true
        }
      }
      const entries = [...(windowListeners.get('keydown') ?? [])]
        .sort((a, b) => Number(b.capture) - Number(a.capture))
      for (const entry of entries) {
        entry.listener(wrapped)
        if (stopped) break
      }
    },
    dispose: () => {
      for (const componentHooksEntry of componentHooks.values()) {
        for (const slot of componentHooksEntry.slots) slot.effect?.cleanup?.()
      }
    }
  }
}

afterEach(() => escapeStack.resetEscapeLayersForTests())

describe('App command palette shortcut', () => {
  for (const [label, overrides] of [
    ['settings', { settingsOpen: true }],
    ['create project', { createProjectOpen: true }],
    ['workspace settings', { workspaceSettingsRoot: '/workspace' }]
  ] as const) {
    it(`does not open the command palette with Cmd/Ctrl+K while ${label} is open`, () => {
      const harness = renderApp(overrides)
      const { preventDefault } = pressCommandK(harness)
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(harness.setCommandPaletteOpen).not.toHaveBeenCalled()
      expect(findNodes(harness.tree, (node) => node.type === 'CommandPalette')).toHaveLength(0)
    })
  }

  it('opens the command palette with Cmd/Ctrl+K when no modal is open', () => {
    const harness = renderApp()
    expect(findNodes(harness.tree, (node) => node.type === 'CommandPalette')).toHaveLength(1)
    const { preventDefault } = pressCommandK(harness)
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(harness.setCommandPaletteOpen).toHaveBeenCalledWith(true)
  })

  it('closes an already open command palette when a modal opens', () => {
    const harness = renderApp({ settingsOpen: true, commandPaletteOpen: true })
    expect(harness.setCommandPaletteOpen).toHaveBeenCalledWith(false)
    expect(findNodes(harness.tree, (node) => node.type === 'CommandPalette')).toHaveLength(0)
  })

  it('keeps Escape working after pressing Cmd/Ctrl+K twice with the real hook lifecycle', () => {
    const closeMenu = vi.fn()
    const harness = renderAppWithEscapeLifecycle()
    const removeMenu = escapeStack.pushEscapeLayer(closeMenu)
    try {
      const firstPrevent = vi.fn()
      harness.dispatchKeydown({
        key: 'k',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: firstPrevent
      })
      expect(firstPrevent).toHaveBeenCalledTimes(1)
      expect(closeMenu).toHaveBeenCalledTimes(1)
      expect(harness.state.commandPaletteOpen).toBe(true)
      expect(escapeStack.escapeLayerCount()).toBe(1)

      const secondPrevent = vi.fn()
      harness.dispatchKeydown({
        key: 'k',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: secondPrevent
      })
      expect(secondPrevent).toHaveBeenCalledTimes(1)
      expect(closeMenu).toHaveBeenCalledTimes(1)
      expect(harness.state.commandPaletteOpen).toBe(true)
      expect(escapeStack.escapeLayerCount()).toBe(1)

      const preventEscape = vi.fn()
      harness.dispatchKeydown({ key: 'Escape', preventDefault: preventEscape })
      expect(preventEscape).toHaveBeenCalledTimes(1)
      expect(harness.state.commandPaletteOpen).toBe(false)
      expect(escapeStack.escapeLayerCount()).toBe(0)
    } finally {
      removeMenu()
      harness.dispose()
    }
  })

  it('closes an open context menu before opening the command palette so Escape closes the palette', () => {
    const onClose = vi.fn()
    const { calls } = renderContextMenuHook(onClose)
    const hook = calls.find((call) => call.active)
    expect(hook).toBeDefined()
    expect(hook?.isModal).not.toBe(true)
    expect(hook?.priority).toBe(escapeStack.ESCAPE_PRIORITY.menu)
    expect(hook?.dismissOnModalOpen).toBe(true)
    const removeMenu = escapeStack.pushEscapeLayer(hook!.onEscape, {
      isModal: hook!.isModal,
      priority: hook!.priority,
      dismissOnModalOpen: hook!.dismissOnModalOpen
    })
    const harness = renderApp()
    try {
      const { preventDefault } = pressCommandK(harness)
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(harness.setCommandPaletteOpen).toHaveBeenCalledWith(true)
      expect(escapeStack.escapeLayerCount()).toBe(0)

      const closePalette = vi.fn()
      const removePalette = escapeStack.pushEscapeLayer(closePalette)
      try {
        expect(escapeStack.handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
        expect(closePalette).toHaveBeenCalledTimes(1)
        expect(onClose).toHaveBeenCalledTimes(1)
      } finally {
        removePalette()
      }
    } finally {
      removeMenu()
    }
  })

  it('closes the command palette before the compact sidebar when Cmd+K, Cmd+\\ then Escape are pressed', () => {
    const harness = renderAppWithEscapeLifecycle({ innerWidth: 600 })
    try {
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(0)
      expect(escapeStack.escapeLayerCount()).toBe(0)

      harness.dispatchKeydown({
        key: 'k',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: vi.fn()
      })
      expect(harness.state.commandPaletteOpen).toBe(true)
      expect(escapeStack.escapeLayerCount()).toBe(1)

      const openSidebarPrevent = vi.fn()
      harness.dispatchKeydown({
        key: '\\',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: openSidebarPrevent
      })
      expect(openSidebarPrevent).toHaveBeenCalledTimes(1)
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(1)
      expect(escapeStack.escapeLayerCount()).toBe(2)

      const firstEscape = vi.fn()
      harness.dispatchKeydown({ key: 'Escape', preventDefault: firstEscape })
      expect(firstEscape).toHaveBeenCalledTimes(1)
      expect(harness.state.commandPaletteOpen).toBe(false)
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(1)
      expect(escapeStack.escapeLayerCount()).toBe(1)

      const secondEscape = vi.fn()
      harness.dispatchKeydown({ key: 'Escape', preventDefault: secondEscape })
      expect(secondEscape).toHaveBeenCalledTimes(1)
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(0)
      expect(escapeStack.escapeLayerCount()).toBe(0)
    } finally {
      harness.dispose()
    }
  })

  it('blocks Cmd+\\ while a modal Escape layer is active', () => {
    const harness = renderAppWithEscapeLifecycle({ innerWidth: 600 })
    const removeModal = escapeStack.pushEscapeLayer(vi.fn(), {
      isModal: true,
      priority: escapeStack.ESCAPE_PRIORITY.modal
    })
    try {
      const blockedPrevent = vi.fn()
      harness.dispatchKeydown({
        key: '\\',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: blockedPrevent
      })
      expect(blockedPrevent).toHaveBeenCalledTimes(1)
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(0)

      removeModal()
      harness.dispatchKeydown({
        key: '\\',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: vi.fn()
      })
      expect(findNodes(harness.getTree(), (node) =>
        node.type === 'Sidebar' && node.props?.collapsed === false
      )).toHaveLength(1)
    } finally {
      removeModal()
      harness.dispose()
    }
  })

  it('keeps the compact sidebar mounted when RenameDialog opens at 640px and closes rename first on Escape', () => {
    const harness = renderAppWithEscapeLifecycle({ innerWidth: 640 })
    let removeRename = (): void => {}
    try {
      harness.dispatchKeydown({
        key: '\\',
        metaKey: true,
        ctrlKey: false,
        repeat: false,
        target: { tagName: 'DIV', isContentEditable: false },
        preventDefault: vi.fn()
      })
      expect(findNodes(harness.getTree(), (node) =>
        node.type === 'Sidebar' && node.props?.collapsed === false
      )).toHaveLength(1)

      const menuClose = vi.fn()
      const { calls: menuCalls } = renderContextMenuHook(menuClose)
      const menuHook = menuCalls.find((call) => call.active)
      expect(menuHook).toBeDefined()
      const removeMenu = escapeStack.pushEscapeLayer(menuHook!.onEscape, {
        isModal: menuHook!.isModal,
        priority: menuHook!.priority,
        dismissOnModalOpen: menuHook!.dismissOnModalOpen
      })
      removeMenu()

      const onRenameClose = vi.fn()
      const { calls: renameCalls } = renderRenameDialogHook(true, onRenameClose)
      const renameHook = renameCalls.find((call) => call.active)
      expect(renameHook?.isModal).toBe(true)
      const closeRename = vi.fn(() => {
        onRenameClose()
        removeRename()
      })
      removeRename = escapeStack.pushEscapeLayer(closeRename, {
        isModal: renameHook!.isModal,
        priority: renameHook!.priority,
        dismissOnModalOpen: renameHook!.dismissOnModalOpen
      })
      expect(escapeStack.escapeLayerCount()).toBe(2)
      expect(findNodes(harness.getTree(), (node) =>
        node.type === 'Sidebar' && node.props?.collapsed === false
      )).toHaveLength(1)

      harness.dispatchKeydown({ key: 'Escape', preventDefault: vi.fn() })
      expect(closeRename).toHaveBeenCalledTimes(1)
      expect(onRenameClose).toHaveBeenCalledTimes(1)
      expect(findNodes(harness.getTree(), (node) =>
        node.type === 'Sidebar' && node.props?.collapsed === false
      )).toHaveLength(1)
      expect(escapeStack.escapeLayerCount()).toBe(1)

      harness.dispatchKeydown({ key: 'Escape', preventDefault: vi.fn() })
      expect(findNodes(harness.getTree(), (node) => node.type === 'Sidebar')).toHaveLength(0)
      expect(escapeStack.escapeLayerCount()).toBe(0)
    } finally {
      removeRename()
      harness.dispose()
    }
  })

  it('blocks Cmd/Ctrl+K and closes RenameDialog with Escape while its modal layer is active', () => {
    const onClose = vi.fn()
    const { calls } = renderRenameDialogHook(true, onClose)
    const hook = calls.find((call) => call.active)
    expect(hook?.isModal).toBe(true)
    expect(hook).toBeDefined()
    const remove = escapeStack.pushEscapeLayer(hook!.onEscape, {
      isModal: hook!.isModal,
      priority: hook!.priority
    })
    try {
      expect(escapeStack.hasActiveModalLayer()).toBe(true)
      const harness = renderApp()
      const { preventDefault } = pressCommandK(harness)
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(harness.setCommandPaletteOpen).not.toHaveBeenCalled()

      expect(escapeStack.handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      remove()
    }
  })
})

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('App project update refresh', () => {
  it('reads shared project data once per project event without rebuilding the watcher', async () => {
    const bumpLocalRevision = vi.fn()
    const refreshWorkspaces = vi.fn(async () => {})
    const harness = renderApp({
      selectedWorkspaceRoot: '/workspace',
      selectedWorkstreamId: 'ws_a',
      bumpLocalRevision,
      refreshWorkspaces
    })
    const updates: unknown[] = []
    const unsubscribe = projectWorkspace.subscribeSharedProjectData({
      api: harness.workstreamApi,
      root: '/workspace',
      workstreamId: 'ws_a',
      revision: 1,
      onData: (data) => updates.push(data)
    })
    await settle()
    expect(harness.getProjectBrief).toHaveBeenCalledTimes(1)
    expect(harness.getLocalProject).toHaveBeenCalledTimes(1)
    expect(harness.watchProject).toHaveBeenCalledTimes(1)
    expect(harness.watchProject).toHaveBeenCalledWith('/workspace', 'ws_a')

    harness.emitWorkstreamUpdated({
      scope: 'project',
      workspaceRoot: '/workspace',
      workstreamId: 'ws_a',
      changedAt: '2026-01-02T00:00:00.000Z'
    })
    await settle()
    expect(harness.getProjectBrief).toHaveBeenCalledTimes(2)
    expect(harness.getLocalProject).toHaveBeenCalledTimes(2)
    expect(harness.watchProject).toHaveBeenCalledTimes(1)
    expect(updates).toHaveLength(2)
    expect(bumpLocalRevision).not.toHaveBeenCalled()
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('refreshes shared project data on window focus without rebuilding the watcher', async () => {
    const refreshWorkspaces = vi.fn(async () => {})
    const harness = renderApp({
      selectedWorkspaceRoot: '/workspace',
      selectedWorkstreamId: 'ws_a',
      refreshWorkspaces
    })
    const updates: unknown[] = []
    const unsubscribe = projectWorkspace.subscribeSharedProjectData({
      api: harness.workstreamApi,
      root: '/workspace',
      workstreamId: 'ws_a',
      revision: 1,
      onData: (data) => updates.push(data)
    })
    await settle()
    expect(updates).toHaveLength(1)
    expect(harness.watchProject).toHaveBeenCalledTimes(1)

    for (const listener of harness.listeners.get('focus') ?? []) listener({})
    await settle()
    expect(updates).toHaveLength(2)
    expect(harness.getLocalProject).toHaveBeenCalledTimes(2)
    expect(harness.watchProject).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
