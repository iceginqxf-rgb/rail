import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'

const componentsDir = resolve(__dirname, '../src/renderer/src/components')

function transpile(source: string): string {
  return transpileModule(source, {
    compilerOptions: {
      target: ScriptTarget.ES2022,
      module: ModuleKind.CommonJS,
      jsx: JsxEmit.ReactJSX
    }
  }).outputText
}

function componentSource(name: string): string {
  return readFileSync(resolve(componentsDir, name), 'utf8')
}

interface RenderNode {
  type?: unknown
  props?: Record<string, unknown>
}

function loadWorkstreamViews(options: {
  state: Record<string, unknown>
  host?: Record<string, unknown> | null
}) {
  const effects: Array<() => void | (() => void)> = []
  const observers: Array<{ callback: () => void; disconnect: ReturnType<typeof vi.fn> }> = []
  const jsx = (type: unknown, props: Record<string, unknown>, key?: unknown) => ({
    type,
    props: key === undefined ? props : { ...props, key }
  })
  const WorkstreamApp = 'WorkstreamApp'
  class MockMutationObserver {
    private callback: () => void
    disconnect = vi.fn()
    constructor(callback: () => void) {
      this.callback = callback
    }
    observe(): void {
      observers.push({ callback: this.callback, disconnect: this.disconnect })
    }
  }
  const state: Record<string, unknown> & { setSettingsOpen: ReturnType<typeof vi.fn> } = {
    setSettingsOpen: vi.fn(),
    ...options.state
  }
  const useRailStore = (selector: (value: Record<string, unknown>) => unknown) => selector(state)
  ;(useRailStore as unknown as { getState: () => Record<string, unknown> }).getState = () => state
  const modules: Record<string, unknown> = {
    react: {
      useMemo: (factory: () => unknown) => factory(),
      useRef: (initial: unknown) => ({ current: options.host === undefined ? initial : options.host }),
      useEffect: (effect: () => void | (() => void)) => {
        effects.push(effect)
      }
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'lucide-react': { ChevronRight: 'ChevronRight', Inbox: 'Inbox' },
    '@rail/ui/App': { App: WorkstreamApp },
    '@rail/ui/styles.css?inline': { default: '.ws-content {}' },
    '../../../shared/project-views': {
      workstreamStatusSelections: () => [],
      withWorkstreamStatusFilters: (filters: unknown) => filters
    },
    '../bridge/electron-ipc-bridge': { ElectronIpcBridge: class {} },
    '../i18n': { useI18n: () => ({ t: (key: string) => key, resolvedLanguage: 'en' }) },
    '../store/useRailStore': { useRailStore }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name],
    MutationObserver: MockMutationObserver
  }
  vm.runInNewContext(transpile(componentSource('WorkstreamViews.tsx')), sandbox)
  const WorkstreamViews = (sandbox.exports as {
    WorkstreamViews: (props: {
      root: string
      workstreamId?: string
      view: string
    }) => RenderNode
  }).WorkstreamViews
  const render = (props: { root: string; workstreamId?: string; view: string }) => {
    effects.length = 0
    const tree = WorkstreamViews(props)
    for (const effect of effects) effect()
    return tree
  }
  return { render, effects, observers, state, WorkstreamApp }
}

function findNode(node: unknown, predicate: (node: RenderNode) => boolean): RenderNode | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found) return found
    }
    return undefined
  }
  if (!node || typeof node !== 'object') return undefined
  const current = node as RenderNode
  if (predicate(current)) return current
  return current.props ? findNode(current.props.children, predicate) : undefined
}

describe('WorkstreamViews desktop embedding stability', () => {
  const baseState = {
    snapshot: { settings: { resolvedTheme: 'dark' } },
    setActiveTab: () => {},
    filters: [],
    setFilters: () => {},
    localRevision: 1
  }

  it('keys embedded WorkstreamApp only by workspace and workstream so local revision refreshes keep drafts', () => {
    const { render, state, WorkstreamApp } = loadWorkstreamViews({ state: { ...baseState } })
    const first = render({ root: '/repo/a', workstreamId: 'ws_one', view: 'tasks' })
    const firstApp = findNode(first, (node) => node.type === WorkstreamApp)
    expect(firstApp?.props?.key).toBe('/repo/a::ws_one')

    state.localRevision = 2
    state.filters = [{ field: 'status', operator: 'is', value: 'todo' }]
    const second = render({ root: '/repo/a', workstreamId: 'ws_one', view: 'tasks' })
    const secondApp = findNode(second, (node) => node.type === WorkstreamApp)
    expect(secondApp?.props?.key).toBe('/repo/a::ws_one')
    expect(secondApp?.props?.key).toBe(firstApp?.props?.key)

    const otherStream = render({ root: '/repo/a', workstreamId: 'ws_two', view: 'tasks' })
    expect(findNode(otherStream, (node) => node.type === WorkstreamApp)?.props?.key).toBe('/repo/a::ws_two')
    const otherRoot = render({ root: '/repo/b', workstreamId: 'ws_one', view: 'tasks' })
    expect(findNode(otherRoot, (node) => node.type === WorkstreamApp)?.props?.key).toBe('/repo/b::ws_one')
    expect(componentSource('WorkstreamViews.tsx')).not.toContain('localRevision')
  })

  it('intercepts the embedded legacy settings pane and opens desktop Settings instead', () => {
    const backButton = { textContent: '← Tasks', click: vi.fn() }
    const fieldset = { tagName: 'FIELDSET' }
    const pane = {
      querySelector: (selector: string) => selector === 'fieldset' ? fieldset : null
    }
    const host = {
      querySelector: (selector: string) =>
        selector === '.ws-content .ws-pane-pad' ? pane : null,
      querySelectorAll: (selector: string) =>
        selector === '.ws-inline-callout button' ? [backButton] : []
    }
    const { render, observers, state } = loadWorkstreamViews({
      state: { ...baseState },
      host
    })
    render({ root: '/repo/a', workstreamId: 'ws_one', view: 'agents' })
    expect(state.setSettingsOpen).toHaveBeenCalledWith(true)
    expect(backButton.click).toHaveBeenCalledTimes(1)
    expect(observers).toHaveLength(1)

    state.setSettingsOpen.mockClear()
    backButton.click.mockClear()
    observers[0].callback()
    expect(state.setSettingsOpen).toHaveBeenCalledWith(true)
    expect(backButton.click).toHaveBeenCalledTimes(1)

    const source = componentSource('WorkstreamViews.tsx')
    expect(source).toContain('.ws-content .ws-pane-pad:has(fieldset)')
    expect(source).toContain('visibility: hidden')
  })

  it('leaves ordinary embedded panes alone when they are not settings', () => {
    const pane = { querySelector: () => null }
    const host = {
      querySelector: () => pane,
      querySelectorAll: () => []
    }
    const { render, state } = loadWorkstreamViews({ state: { ...baseState }, host })
    render({ root: '/repo/a', workstreamId: 'ws_one', view: 'files' })
    expect(state.setSettingsOpen).not.toHaveBeenCalled()
  })
})
