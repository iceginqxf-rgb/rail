import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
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
    '../../shared/workspace-model': workspaceModel,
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
  const windowStub: Record<string, unknown> = {
    innerWidth: 1200,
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
  return { tree, listeners, setCommandPaletteOpen }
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
})
