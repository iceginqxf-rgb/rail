import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { describe, expect, it, vi } from 'vitest'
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
