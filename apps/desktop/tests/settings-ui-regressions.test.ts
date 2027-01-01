import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as hostPluginsShared from '../src/shared/host-plugins'
import {
  buildGrokBotConnectorConfig, buildHostSetupPrompt
} from '../src/shared/host-plugins'
import * as settingsApi from '../src/shared/settings-api'
import * as workerProfile from '../src/shared/worker-profile'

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

function slice(name: string, from: string, to: string): string {
  const source = componentSource(name)
  const start = source.indexOf(from)
  if (start < 0) throw new Error(`Missing ${from} in ${name}`)
  const end = source.indexOf(to, start)
  if (end < 0) throw new Error(`Missing ${to} in ${name}`)
  return source.slice(start, end)
}

function renderWorkerProfileSection(state: Record<string, unknown>) {
  const noop = () => {}
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (value: unknown) => [value, noop],
      useMemo: (factory: () => unknown) => factory(),
      useEffect: (effect: () => void) => effect()
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '../../../shared/settings-api': settingsApi,
    '../../../shared/worker-profile': workerProfile,
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../store/useRailStore': { useRailStore: () => state }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name]
  }
  vm.runInNewContext(transpile(componentSource('WorkerProfileSection.tsx')), sandbox)
  const component = (sandbox.exports as { WorkerProfileSection: () => { props: { children: Array<{ props: { children: unknown[] } }> } } }).WorkerProfileSection
  const tree = component()
  const button = tree.props.children[0].props.children[1] as {
    props: { disabled?: boolean; onClick?: () => void }
  }
  return button
}

interface RenderNode {
  type?: unknown
  props?: { children?: unknown; [key: string]: unknown }
}

function findNodes(node: unknown, predicate: (node: RenderNode) => boolean, out: RenderNode[] = []) {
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

function renderStatefulWorkerProfileSection(initialState: Record<string, unknown>) {
  const hooks: unknown[] = []
  let cursor = 0
  let effects: Array<() => void> = []
  let patch: unknown
  const showToast = vi.fn()
  const state: Record<string, unknown> = {
    ...initialState,
    saveWorkerProfiles: async (args: unknown) => {
      patch = args
      return args
    },
    showToast
  }
  const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
  const modules: Record<string, unknown> = {
    react: {
      useState: (value: unknown) => {
        const i = cursor++
        if (!(i in hooks)) hooks[i] = value
        return [hooks[i], (next: unknown) => {
          hooks[i] = typeof next === 'function'
            ? (next as (previous: unknown) => unknown)(hooks[i])
            : next
        }]
      },
      useMemo: (factory: () => unknown) => factory(),
      useEffect: (effect: () => void, deps: unknown[]) => {
        const i = cursor++
        const previous = hooks[i] as unknown[] | undefined
        if (!previous || deps.some((dep, index) => dep !== previous[index])) effects.push(effect)
        hooks[i] = deps
      }
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '../../../shared/settings-api': settingsApi,
    '../../../shared/worker-profile': workerProfile,
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../store/useRailStore': { useRailStore: () => state }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name]
  }
  vm.runInNewContext(transpile(componentSource('WorkerProfileSection.tsx')), sandbox)
  const component = (sandbox.exports as { WorkerProfileSection: () => RenderNode }).WorkerProfileSection
  const render = () => {
    let tree: RenderNode = {}
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0
      effects = []
      tree = component()
      if (effects.length === 0) break
      for (const effect of effects) effect()
    }
    return tree
  }
  return {
    state,
    render,
    showToast,
    saveButton: () => findNodes(render(), node => node.type === 'button')[0] as RenderNode | undefined,
    async save() {
      const save = findNodes(render(), node => node.type === 'button')[0] as RenderNode | undefined
      if (save && !save.props?.disabled) (save.props?.onClick as (() => void) | undefined)?.()
      await Promise.resolve()
      await Promise.resolve()
      return patch
    }
  }
}

describe('Worker template save-before-load protection', () => {
  it('disables saving and ignores clicks until the global template has loaded', () => {
    const save = vi.fn(async () => ({}))
    const button = renderWorkerProfileSection({
      workerClis: null,
      workerBusy: true,
      workerProfiles: null,
      workerProfileBusy: false,
      workerProfilesLoaded: false,
      workerProfilesError: false,
      saveWorkerProfiles: save,
      showToast: vi.fn()
    })
    expect(button.props.disabled).toBe(true)
    button.props.onClick?.()
    expect(save).not.toHaveBeenCalled()
  })

  it('keeps existing settings protected when loading the template fails', () => {
    const save = vi.fn(async () => ({}))
    const button = renderWorkerProfileSection({
      workerClis: null,
      workerBusy: true,
      workerProfiles: {
        defaultProfile: { provider: 'claude', model: 'inherit', reasoningEffort: 'high' },
        roleOverrides: { review: { provider: 'pi', model: 'inherit', reasoningEffort: 'medium' } }
      },
      workerProfileBusy: false,
      workerProfilesLoaded: false,
      workerProfilesError: true,
      saveWorkerProfiles: save,
      showToast: vi.fn()
    })
    expect(button.props.disabled).toBe(true)
    button.props.onClick?.()
    expect(save).not.toHaveBeenCalled()
  })

  it('enables saving only after a successful load', () => {
    const button = renderWorkerProfileSection({
      workerClis: null,
      workerBusy: false,
      workerProfiles: {
        defaultProfile: { provider: 'codex', model: 'inherit', reasoningEffort: 'high' },
        roleOverrides: {}
      },
      workerProfileBusy: false,
      workerProfilesLoaded: true,
      workerProfilesError: false,
      saveWorkerProfiles: vi.fn(async () => ({})),
      showToast: vi.fn()
    })
    expect(button.props.disabled).toBe(false)
  })
})

describe('Worker template model resolution', () => {
  const codex = {
    provider: 'codex', available: true, label: 'Codex',
    suggestedModels: ['gpt-5-codex', 'gpt-5', 'o3', 'o4-mini']
  }
  const template = {
    defaultProfile: { provider: 'antigravity', model: 'inherit', reasoningEffort: 'high' },
    roleOverrides: {
      review: { provider: 'codex', model: 'inherit', reasoningEffort: 'high' }
    }
  }
  const baseState = {
    workerProfilesLoaded: true,
    workerProfilesError: false,
    workerProfileBusy: false,
    workerBusy: false
  }

  it.each([true, false])(
    'saves a real default and role model regardless of CLI load order (loadedAtMount=%s)', async loadedAtMount => {
      const renderer = renderStatefulWorkerProfileSection({
        ...baseState,
        workerProfiles: template,
        workerClis: loadedAtMount ? [codex] : null
      })
      renderer.render()
      renderer.state.workerClis = [codex]
      const patch = await renderer.save() as {
        defaultProfile: { provider: string; model: string }
        roleOverrides: Record<string, { provider: string; model: string } | null>
      }
      expect(patch).toBeDefined()
      expect(patch.defaultProfile).toMatchObject({ provider: 'codex', model: 'gpt-5-codex' })
      expect(patch.defaultProfile.model).not.toBe('inherit')
      expect(patch.roleOverrides.review).toMatchObject({ provider: 'codex', model: 'gpt-5-codex' })
      expect(patch.roleOverrides.research).toBeUndefined()
    }
  )

  it.each([true, false])(
    'resolves a native template to the only available desktop CLI and roles (loadedAtMount=%s)', async loadedAtMount => {
      const clis = [
        { provider: 'codex', label: 'Codex', available: false, suggestedModels: ['gpt-5-codex'] },
        { provider: 'droid', label: 'Droid', available: true, suggestedModels: ['droid-model'] }
      ]
      const renderer = renderStatefulWorkerProfileSection({
        ...baseState,
        workerProfiles: {
          defaultProfile: { provider: 'antigravity', model: 'inherit', reasoningEffort: 'high' },
          roleOverrides: {
            review: { provider: 'antigravity', model: 'inherit', reasoningEffort: 'high' }
          }
        },
        workerClis: loadedAtMount ? clis : null
      })
      renderer.render()
      renderer.state.workerClis = clis
      const patch = await renderer.save() as {
        defaultProfile: { provider: string; model: string }
        roleOverrides: Record<string, { provider: string; model: string } | null>
      }
      expect(patch).toBeDefined()
      expect(patch.defaultProfile).toMatchObject({ provider: 'droid', model: 'droid-model' })
      expect(patch.roleOverrides.review).toMatchObject({ provider: 'droid', model: 'droid-model' })
    }
  )

  it.each(['flash', 'pro'])(
    'resets Antigravity %s to the available desktop CLI for default and all four roles in both load orders',
    async model => {
      const clis = [
        { provider: 'codex', label: 'Codex', available: false, suggestedModels: ['gpt-5-codex'] },
        { provider: 'droid', label: 'Droid', available: true, suggestedModels: ['droid-model'] }
      ]
      const roles = ['research', 'implementation', 'review', 'verification']
      const roleOverrides = Object.fromEntries(roles.map(role => [
        role, { provider: 'antigravity', model, reasoningEffort: 'medium' }
      ]))
      const template = {
        defaultProfile: { provider: 'antigravity', model, reasoningEffort: 'high' },
        roleOverrides
      }
      const patches: unknown[] = []
      for (const loadedAtMount of [true, false]) {
        const renderer = renderStatefulWorkerProfileSection({
          ...baseState,
          workerProfiles: template,
          workerClis: loadedAtMount ? clis : null
        })
        renderer.render()
        if (!loadedAtMount) renderer.state.workerClis = clis
        const patch = await renderer.save() as {
          defaultProfile: { provider: string; model: string }
          roleOverrides: Record<string, { provider: string; model: string }>
        }
        expect(patch).toBeDefined()
        expect(patch.defaultProfile).toMatchObject({ provider: 'droid', model: 'droid-model' })
        expect(patch.defaultProfile.model).not.toBe(model)
        for (const role of roles) {
          expect(patch.roleOverrides[role]).toMatchObject({ provider: 'droid', model: 'droid-model' })
        }
        patches.push(patch)
      }
      expect(patches[0]).toEqual(patches[1])
    }
  )

  it('waits for the current CLI detection round instead of resolving from stale cache', async () => {
    const cached = [
      { provider: 'codex', available: true, label: 'Codex', suggestedModels: ['gpt-5-codex'] },
      { provider: 'droid', available: false, label: 'Droid', suggestedModels: ['droid-model'] }
    ]
    const fresh = cached.map(cli => ({ ...cli, available: !cli.available }))
    const template = {
      defaultProfile: { provider: 'antigravity', model: 'flash', reasoningEffort: 'medium' },
      roleOverrides: {
        review: { provider: 'antigravity', model: 'pro', reasoningEffort: 'high' }
      }
    }
    for (const workerClis of [null, cached]) {
      const renderer = renderStatefulWorkerProfileSection({
        ...baseState,
        workerProfiles: template,
        workerClis,
        workerBusy: true
      })
      renderer.render()
      expect(renderer.saveButton()?.props?.disabled).toBe(true)
      expect(await renderer.save()).toBeUndefined()
      renderer.state.workerClis = fresh
      renderer.state.workerBusy = false
      const patch = await renderer.save() as {
        defaultProfile: { provider: string; model: string }
        roleOverrides: Record<string, { provider: string; model: string }>
      }
      expect(patch?.defaultProfile).toMatchObject({ provider: 'droid', model: 'droid-model' })
      expect(patch?.roleOverrides.review).toMatchObject({ provider: 'droid', model: 'droid-model' })
    }
  })

  it('keeps a manual default edit and resolves untouched roles after detection', async () => {
    const cached = [
      { provider: 'codex', available: true, label: 'Codex', suggestedModels: ['gpt-5-codex'] },
      { provider: 'droid', available: false, label: 'Droid', suggestedModels: ['droid-model'] }
    ]
    const fresh = cached.map(cli => ({ ...cli, available: !cli.available }))
    const renderer = renderStatefulWorkerProfileSection({
      ...baseState,
      workerProfiles: {
        defaultProfile: { provider: 'antigravity', model: 'flash', reasoningEffort: 'medium' },
        roleOverrides: {
          review: { provider: 'antigravity', model: 'pro', reasoningEffort: 'high' },
          research: { provider: 'antigravity', model: 'pro', reasoningEffort: 'high' }
        }
      },
      workerClis: cached,
      workerBusy: true
    })
    const tree = renderer.render()
    const defaultCliSelect = findNodes(tree, node => node.type === 'select')[0]
    expect(defaultCliSelect?.props?.value).toBe('antigravity')
    ;(defaultCliSelect!.props!.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'codex' }
    })
    renderer.state.workerClis = fresh
    renderer.state.workerBusy = false
    const patch = await renderer.save() as {
      defaultProfile: { provider: string }
      roleOverrides: Record<string, { provider: string; model: string }>
    }
    expect(patch.defaultProfile.provider).toBe('codex')
    expect(patch.roleOverrides.review).toMatchObject({ provider: 'droid', model: 'droid-model' })
    expect(patch.roleOverrides.research).toMatchObject({ provider: 'droid', model: 'droid-model' })
  })

  it('disables saving an unresolved native template before CLI detection completes', async () => {
    const renderer = renderStatefulWorkerProfileSection({
      ...baseState,
      workerProfiles: {
        defaultProfile: { provider: 'antigravity', model: 'flash', reasoningEffort: 'high' },
        roleOverrides: {
          review: { provider: 'antigravity', model: 'pro', reasoningEffort: 'medium' }
        }
      },
      workerClis: null
    })
    renderer.render()
    expect(renderer.saveButton()?.props?.disabled).toBe(true)
    const patch = await renderer.save()
    expect(patch).toBeUndefined()
  })

  it('refuses to persist an unresolved inherit model when the CLI list never arrives', async () => {
    const renderer = renderStatefulWorkerProfileSection({
      ...baseState,
      workerProfiles: {
        defaultProfile: { provider: 'codex', model: 'inherit', reasoningEffort: 'high' },
        roleOverrides: {}
      },
      workerClis: null
    })
    const patch = await renderer.save()
    expect(patch).toBeUndefined()
    expect(renderer.showToast).toHaveBeenCalledWith('settings.workerProfileModelUnavailable', 'waiting')
  })

  it('writes null only for a role the user explicitly cleared', async () => {
    const review = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    const research = { provider: 'codex', model: 'o3', reasoningEffort: 'medium' }
    const renderer = renderStatefulWorkerProfileSection({
      ...baseState,
      workerProfiles: {
        defaultProfile: { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' },
        roleOverrides: { review, research }
      },
      workerClis: [codex]
    })
    const tree = renderer.render()
    const roleCard = findNodes(tree, node => node.type === 'div' &&
      findNodes(node.props?.children,
        child => child.props?.children === 'settings.workerRole.review').length > 0 &&
      findNodes(node.props?.children, child => child.type === 'select').length > 0).pop()
    const roleProviderSelect = findNodes(roleCard?.props?.children, node => node.type === 'select')
      .find(select => findNodes(select.props?.children,
        option => option.type === 'option' && option.props?.value === 'inherit').length > 0)
    expect(roleProviderSelect).toBeDefined()
    ;(roleProviderSelect!.props!.onChange as (event: { target: { value: string } }) => void)({
      target: { value: 'inherit' }
    })
    const patch = await renderer.save() as {
      roleOverrides: Record<string, { model: string } | null>
    }
    expect(patch.roleOverrides).toEqual({
      research: expect.objectContaining({ model: 'o3' }),
      review: null
    })
    expect(Object.keys(patch.roleOverrides).sort()).toEqual(['research', 'review'])
  })
})

function renderHostPluginsSection(host: Record<string, unknown>) {
  const jsx = (type: unknown, props: Record<string, unknown>): unknown =>
    typeof type === 'function'
      ? (type as (props: Record<string, unknown>) => unknown)(props)
      : { type, props }
  const state = {
    hostPlugins: [host],
    hostPluginBusy: null,
    hostPluginFailed: false,
    loadHostPlugins: async () => {},
    syncHostPlugin: async () => host,
    showToast: vi.fn()
  }
  const modules: Record<string, unknown> = {
    react: { useEffect: (effect: () => void) => effect() },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { Copy: () => null, RefreshCw: () => null },
    '@lobehub/icons-static-svg/icons/grokbot.svg': { default: 'grok.svg' },
    '../../../shared/host-plugins': hostPluginsShared,
    '../i18n': { useI18n: () => ({ t: (key: string) => key }) },
    '../store/useRailStore': { useRailStore: () => state },
    './AgentBadge': { AgentProviderIcon: () => null }
  }
  const sandbox: Record<string, unknown> = {
    exports: {},
    require: (name: string) => modules[name]
  }
  vm.runInNewContext(transpile(componentSource('HostPluginsSection.tsx')), sandbox)
  return (sandbox.exports as { HostPluginsSection: () => unknown }).HostPluginsSection() as RenderNode
}

function renderText(node: unknown): string {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(renderText).join(' ')
  if (!node || typeof node !== 'object') return ''
  return renderText((node as RenderNode).props?.children)
}

describe('Host plugin manual update guidance', () => {
  const baseHost = {
    id: 'antigravity', displayName: 'Antigravity', brand: 'antigravity', installed: true,
    sourceVersion: '0.1.0', installedVersion: '0.0.9', targetPath: '/tmp/plugin',
    symlinkCount: 0, installState: 'outdated', detail: 'version_mismatch', state: 'updatable',
    setup: { setupPrompt: 'fixture prompt' }
  }

  it('shows truthful manual guidance instead of a failing automatic update action', () => {
    const tree = renderHostPluginsSection({ ...baseHost, updateMode: 'manual' })
    const text = renderText(tree)
    expect(text).toContain('settings.hostManualUpdate')
    expect(text).not.toContain('settings.hostActionUpdate')
    const buttons = findNodes(tree, node => node.type === 'button')
    expect(buttons.some(button => renderText(button).includes('settings.hostCopyPrompt'))).toBe(true)
  })

  it('hides the invalid Repair action for terminal Claude states and shows manual guidance', () => {
    const tree = renderHostPluginsSection({
      ...baseHost,
      id: 'claude-code',
      displayName: 'Claude Code',
      brand: 'claude',
      updateMode: 'managed',
      installState: 'broken',
      state: 'repair',
      detail: 'missing_files'
    })
    const text = renderText(tree)
    expect(text).not.toContain('settings.hostActionRepair')
    expect(text).toContain('settings.hostManualRepair')
    const buttons = findNodes(tree, node => node.type === 'button')
    expect(buttons.some(button => renderText(button).includes('settings.hostCopyPrompt'))).toBe(true)
  })

  it('keeps the managed update action for writable symlink installations', () => {
    const tree = renderHostPluginsSection({ ...baseHost, updateMode: 'managed' })
    const text = renderText(tree)
    expect(text).toContain('settings.hostActionUpdate')
    expect(text).not.toContain('settings.hostManualUpdate')
  })
})

describe('Grok Bot copy prompt revalidation', () => {
  const connectorJson = buildGrokBotConnectorConfig({
    nodeBinaryPath: '/bin/node',
    serverEntryPath: '/app/mcp/server.mjs'
  })

  async function runCopy(host: Record<string, unknown>, fresh: unknown) {
    const writeText = vi.fn(async (_text: string) => {})
    const showToast = vi.fn()
    const sandbox: Record<string, unknown> = {
      host,
      syncHostPlugin: async () => fresh,
      buildHostSetupPrompt,
      navigator: { clipboard: { writeText } },
      showToast,
      t: (key: string) => key
    }
    const code = transpile(slice('HostPluginsSection.tsx', 'const copyPrompt =', 'return ('))
    const pending = vm.runInNewContext(`${code}; copyPrompt()`, sandbox) as Promise<void>
    await pending
    return { writeText, showToast }
  }

  it.each([
    { installState: 'broken', detail: 'node_unavailable' },
    undefined,
    { installState: 'outdated', setup: { connectorJson, skillPath: '/app/SKILL.md' } },
    { installState: 'synced', setup: { setupPrompt: 'stale prompt' } }
  ])('never copies stale or incomplete Grok setup (%j)', async fresh => {
    const host = {
      id: 'grok-bot',
      setup: { connectorJson, skillPath: '/app/SKILL.md', setupPrompt: 'stale prompt' }
    }
    const { writeText, showToast } = await runCopy(host, fresh)
    expect(writeText).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('settings.hostGrokCopyUnavailable', 'waiting')
    expect(showToast).not.toHaveBeenCalledWith('settings.hostCopied')
  })

  it('copies only a freshly revalidated connector and skill prompt', async () => {
    const host = { id: 'grok-bot', setup: { setupPrompt: 'stale prompt' } }
    const fresh = {
      id: 'grok-bot',
      installState: 'synced',
      setup: { connectorJson, skillPath: '/app/SKILL.md' }
    }
    const { writeText, showToast } = await runCopy(host, fresh)
    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain(connectorJson)
    expect(copied).toContain('/app/SKILL.md')
    expect(showToast).toHaveBeenCalledWith('settings.hostCopied')
  })

  it('copies the regular setup prompt for hosts without connector revalidation', async () => {
    const { writeText, showToast } = await runCopy(
      { id: 'antigravity', setup: { setupPrompt: 'antigravity prompt' } },
      undefined
    )
    expect(writeText).toHaveBeenCalledWith(buildHostSetupPrompt('antigravity'))
    expect(showToast).toHaveBeenCalledWith('settings.hostCopied')
  })
})

describe('GitHub browser login completion handling', () => {
  const loginSource = transpile(
    slice('SettingsModal.tsx', 'const handleGhBrowserLogin =', 'const navItems:')
  )

  async function runLogin(options: {
    start?: () => Promise<Record<string, unknown>>
    statuses?: Array<Record<string, unknown>>
    snapshotAccounts?: Array<Record<string, unknown>>
    accounts?: Array<Record<string, unknown>>
  }) {
    let now = 0
    const statusQueue = [...(options.statuses ?? [])]
    const projectAccounts = vi.fn(async () => ({
      accounts: options.accounts ?? options.snapshotAccounts ?? []
    }))
    const startGhWebLogin = vi.fn(options.start ?? (async () => ({ started: true })))
    const getGhWebLoginStatus = vi.fn(async () => statusQueue.shift() ?? { status: 'pending' })
    const window = {
      rail: {
        startGhWebLogin,
        projectAccounts,
        getGhWebLoginStatus
      },
      setTimeout: (fn: () => void, ms: number) => {
        now += ms
        fn()
      }
    }
    const setGhLoginBusy = vi.fn()
    const setGhLoginWaiting = vi.fn()
    const setPatError = vi.fn()
    const setSnapshot = vi.fn()
    const showToast = vi.fn()
    const sandbox: Record<string, unknown> = {
      window,
      Date: { now: () => now },
      snapshot: { accounts: options.snapshotAccounts ?? [] },
      setGhLoginBusy,
      setGhLoginWaiting,
      setPatError,
      setSnapshot,
      showToast,
      t: (key: string) => key
    }
    await vm.runInNewContext(`${loginSource}; handleGhBrowserLogin()`, sandbox)
    return {
      window, projectAccounts, getGhWebLoginStatus, setGhLoginBusy,
      setGhLoginWaiting, setPatError, setSnapshot, showToast
    }
  }

  it.each([false, true])(
    'refreshes and reports success for legacy direct completion (existing=%s)', async existing => {
      const account = { login: 'fixture', source: 'gh' }
      const result = await runLogin({
        start: async () => ({ started: true }),
        snapshotAccounts: existing ? [account] : [],
        accounts: [account]
      })
      expect(result.projectAccounts).toHaveBeenCalledTimes(1)
      expect(result.setSnapshot).toHaveBeenCalledWith({ accounts: [account] })
      expect(result.showToast).toHaveBeenCalledWith('settings.ghLoginSuccess')
      expect(result.setGhLoginWaiting).toHaveBeenLastCalledWith(false)
      expect(result.setGhLoginBusy).toHaveBeenLastCalledWith(false)
    }
  )

  it.each([false, true])(
    'waits for the terminal command result and refreshes existing accounts on success (existing=%s)', async existing => {
      const account = { login: 'fixture', source: 'gh' }
      const result = await runLogin({
        start: async () => ({ started: true, sessionId: 's1' }),
        statuses: [{ status: 'pending' }, { status: 'succeeded' }],
        snapshotAccounts: existing ? [account] : [],
        accounts: [account]
      })
      expect(result.getGhWebLoginStatus).toHaveBeenCalledTimes(2)
      expect(result.getGhWebLoginStatus).toHaveBeenCalledWith('s1')
      expect(result.projectAccounts).toHaveBeenCalledTimes(1)
      expect(result.setSnapshot).toHaveBeenCalledWith({ accounts: [account] })
      expect(result.showToast).toHaveBeenCalledWith('settings.ghLoginSuccess')
    }
  )

  it('reports terminal failure without claiming success or refreshing accounts', async () => {
    const result = await runLogin({
      start: async () => ({ started: true, sessionId: 's2' }),
      statuses: [{ status: 'pending' }, { status: 'failed', exitCode: 1 }]
    })
    expect(result.projectAccounts).not.toHaveBeenCalled()
    expect(result.showToast).toHaveBeenCalledWith('settings.ghLoginFailed', 'waiting')
    expect(result.showToast).not.toHaveBeenCalledWith('settings.ghLoginSuccess')
  })

  it('reports cancellation without claiming success', async () => {
    const result = await runLogin({
      start: async () => ({ started: true, sessionId: 's3' }),
      statuses: [{ status: 'cancelled' }]
    })
    expect(result.projectAccounts).not.toHaveBeenCalled()
    expect(result.showToast).toHaveBeenCalledWith('settings.ghLoginCanceled', 'waiting')
    expect(result.showToast).not.toHaveBeenCalledWith('settings.ghLoginSuccess')
  })

  it('times out without refreshing accounts when completion never arrives', async () => {
    const result = await runLogin({
      start: async () => ({ started: true, sessionId: 's4' }),
      statuses: []
    })
    expect(result.getGhWebLoginStatus).toHaveBeenCalledTimes(200)
    expect(result.projectAccounts).not.toHaveBeenCalled()
    expect(result.showToast).toHaveBeenCalledWith('settings.ghLoginTimeout', 'waiting')
  })

  it('reports launch failures without refreshing accounts', async () => {
    const result = await runLogin({
      start: async () => ({ started: false, error: 'gh CLI not found' })
    })
    expect(result.projectAccounts).not.toHaveBeenCalled()
    expect(result.setPatError).toHaveBeenCalledWith('settings.ghLoginFailed: gh CLI not found')
    expect(result.showToast).not.toHaveBeenCalledWith('settings.ghLoginSuccess')
  })

  it('keeps PAT login enabled while browser authorization is waiting', () => {
    const source = componentSource('SettingsModal.tsx')
    const submit = source.match(/<button\s+type="submit"[\s\S]*?>/)?.[0]
    expect(submit).toBeDefined()
    expect(submit).toContain('disabled={addingPat || !patInput.trim()}')
    expect(submit).not.toMatch(/ghLoginBusy|ghLoginWaiting/)
  })
})
