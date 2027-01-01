import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamStore } from '@rail/core/storage'
import { HostPluginManager, detectInstalledHosts } from '../src/main/host-plugins'
import {
  hostDefaultProfileDataDirs, profileDataDirs, readWorkerProfiles, resolveHostsDir,
  resolveMonorepoRoot, settingsHandlers, updateWorkerProfiles
} from '../src/main/settings-ipc'
import { availableWorkerCount, channels, settingsApi, workerCliState } from '../src/shared/settings-api'
import {
  CODEX_SERVICE_TIER_VALUES, buildGlobalWorkerProfilePatch
} from '../src/shared/worker-profile'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    readFileSync: vi.fn(actual.readFileSync),
    writeFileSync: vi.fn(actual.writeFileSync),
    renameSync: vi.fn(actual.renameSync)
  }
})

let root: string
let isolatedHome: string
let savedClaudePluginData: string | undefined
let ambientClaudePluginData: { file: string; text: string | null } | null

beforeEach(() => {
  savedClaudePluginData = process.env.CLAUDE_PLUGIN_DATA
  ambientClaudePluginData = savedClaudePluginData && isAbsolute(savedClaudePluginData)
    ? (() => {
        const file = join(savedClaudePluginData, 'profiles.json')
        return { file, text: existsSync(file) ? readFileSync(file, 'utf8') : null }
      })()
    : null
  root = mkdtempSync(join(tmpdir(), 'rail-settings-'))
  isolatedHome = join(root, 'home')
  mkdirSync(isolatedHome, { recursive: true })
  vi.stubEnv('HOME', isolatedHome)
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  vi.stubEnv('CLAUDE_PLUGIN_DATA', '')
})
afterEach(() => {
  if (ambientClaudePluginData) {
    expect(existsSync(ambientClaudePluginData.file))
      .toBe(ambientClaudePluginData.text !== null)
    if (ambientClaudePluginData.text !== null) {
      expect(readFileSync(ambientClaudePluginData.file, 'utf8'))
        .toBe(ambientClaudePluginData.text)
    }
  }
  vi.unstubAllEnvs()
  if (savedClaudePluginData === undefined) delete process.env.CLAUDE_PLUGIN_DATA
  else process.env.CLAUDE_PLUGIN_DATA = savedClaudePluginData
  rmSync(root, { force: true, recursive: true })
})

describe('settings IPC', () => {
  it('resolves development roots, prefers staged files and never falls back outside a packaged app', async () => {
    const app = join(root, 'apps/desktop')
    const main = join(app, 'out/main')
    const bundled = join(app, 'out/workstream/hosts')
    const hosts = join(root, 'packages/hosts')
    expect(resolveMonorepoRoot(app)).toBeNull()
    mkdirSync(hosts, { recursive: true })
    writeFileSync(join(root, 'pnpm-workspace.yaml'), '')
    writeFileSync(join(hosts, 'plugin.json'), '{}')
    expect(resolveMonorepoRoot(main)).toBe(root)
    expect(resolveHostsDir(app, main, false)).toBe(hosts)
    expect(resolveHostsDir(app, main, true)).toBe(bundled)
    const missing = await new HostPluginManager({ hostsDir: bundled, homeDir: root }).list()
    expect(missing).toHaveLength(4)
    expect(missing.every(status => status.detail === 'invalid_manifest')).toBe(true)
    mkdirSync(bundled, { recursive: true })
    writeFileSync(join(bundled, 'plugin.json'), '{}')
    expect(resolveHostsDir(app, main, false)).toBe(bundled)
  })

  it('exposes the namespaced preload contract with fixed channels and payloads', async () => {
    const invoke = vi.fn().mockResolvedValue(null)
    const api = settingsApi(invoke)
    const { hostPlugins, workerClis, workerProfiles } = api
    await hostPlugins.listStatuses()
    await hostPlugins.syncHost('claude-code')
    await hostPlugins.getGrokBotConnector()
    await workerClis.list()
    await workerClis.install('pi')
    const patch = { defaultProfile: { provider: 'codex' as const, model: 'inherit', reasoningEffort: 'high' as const } }
    await workerProfiles.get()
    await workerProfiles.update(patch)
    expect(Object.keys(api).sort()).toEqual(['hostPlugins', 'workerClis', 'workerProfiles'])
    expect(invoke.mock.calls).toEqual([
      ['rail:host-plugins:list'], ['rail:host-plugins:sync', 'claude-code'],
      ['rail:host-plugins:grok-connector'], ['rail:worker-clis:list'], ['rail:worker-clis:install', 'pi'],
      ['rail:worker-profiles:get'], ['rail:worker-profiles:update', patch]
    ])
    expect(Object.values(channels).sort()).toEqual([
      'rail:host-plugins:grok-connector', 'rail:host-plugins:list', 'rail:host-plugins:sync',
      'rail:worker-clis:install', 'rail:worker-clis:list',
      'rail:worker-profiles:get', 'rail:worker-profiles:update'
    ])
    expect(Object.keys(api).join(' ')).not.toMatch(/ghShim|gh-shim|railSkill|rail-skill/i)
  })

  it('rejects unknown IDs before touching disk, serializes writes and probes Grok anew', async () => {
    const manager = new HostPluginManager({ hostsDir: root, homeDir: root })
    const probe = vi.spyOn(manager, 'probe')
    const make = vi.fn(() => manager)
    const handlers = settingsHandlers(make, vi.fn())
    for (const invalid of [null, {}, ['codex'], '__proto__', 'toString', '../claude', 1]) {
      await expect(handlers[channels.sync](invalid)).rejects.toThrow('Unknown host')
    }
    expect(make).not.toHaveBeenCalled()
    const pending = handlers[channels.sync]('claude-code')
    await expect(handlers[channels.sync]('codex')).rejects.toThrow('in progress')
    await pending
    await handlers[channels.grok]()
    await handlers[channels.grok]()
    expect(probe.mock.calls).toEqual([['grok-bot'], ['grok-bot']])
  })

  it('uses Workstream detection and counts Pi without native or desktop-only tools', async () => {
    const clis = ['codex', 'pi', 'droid', 'claude', 'hermes', 'amp', 'antigravity'].map(provider => ({
      provider, label: provider, native: provider === 'antigravity', available: provider !== 'droid',
      installMessage: 'private', authDetail: 'private'
    }))
    const call = vi.fn().mockResolvedValue({ structuredContent: { clis, started: true } })
    const handlers = settingsHandlers(vi.fn(), call)
    const rows = await handlers[channels.workers]()
    expect(call).toHaveBeenCalledWith('app_detect_clis', {})
    expect(rows.map(row => row.provider)).toEqual(['codex', 'droid', 'pi', 'claude'])
    expect(availableWorkerCount(rows)).toBe(3)
    expect(JSON.stringify(rows)).not.toContain('private')
    for (const id of [undefined, 'amp', 'hermes', 'antigravity', 'pi && foo', { provider: 'pi' }]) {
      await expect(handlers[channels.install](id)).rejects.toThrow('Invalid worker CLI')
    }
    expect(call).toHaveBeenCalledTimes(1)
    await handlers[channels.install]('pi')
    expect(call).toHaveBeenLastCalledWith('app_install_cli', { provider: 'pi' })
    call.mockResolvedValue({ structuredContent: { clis, started: false } })
    await expect(handlers[channels.install]('pi')).rejects.toThrow('Worker CLI action failed')
  })

  it('reads and writes the complete global Worker template with four roles and Codex tiers', async () => {
    const dataDir = join(root, 'global-profiles')
    vi.stubEnv('WORKSTREAM_DATA_DIR', dataDir)
    const handlers = settingsHandlers(
      () => new HostPluginManager({ hostsDir: root, homeDir: root, appDirs: [] }), vi.fn()
    )
    expect(await handlers[channels.profiles]()).toMatchObject({
      defaultProfile: expect.objectContaining({ provider: expect.any(String) })
    })
    const patch = buildGlobalWorkerProfilePatch(
      { provider: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'high', serviceTier: 'fast' },
      {
        research: { provider: 'claude', model: 'claude-sonnet-4', reasoningEffort: 'medium' },
        implementation: { provider: 'droid', model: 'inherit', reasoningEffort: 'xhigh' },
        review: {
          provider: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'xhigh', serviceTier: 'ultrafast'
        },
        verification: { provider: 'pi', model: 'inherit', reasoningEffort: 'high' }
      }
    )
    const saved = await handlers[channels.updateProfiles](patch)
    expect(saved.defaultProfile).toEqual({
      provider: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'high', serviceTier: 'fast'
    })
    expect(saved.roleOverrides).toEqual({
      research: { provider: 'claude', model: 'claude-sonnet-4', reasoningEffort: 'medium' },
      implementation: { provider: 'droid', model: 'inherit', reasoningEffort: 'xhigh' },
      review: {
        provider: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'xhigh', serviceTier: 'ultrafast'
      },
      verification: { provider: 'pi', model: 'inherit', reasoningEffort: 'high' }
    })
    const disk = JSON.parse(readFileSync(join(dataDir, 'profiles.json'), 'utf8'))
    expect(disk.defaultProfile).toEqual(saved.defaultProfile)
    expect(Object.keys(disk.roleOverrides).sort()).toEqual([
      'implementation', 'research', 'review', 'verification'
    ])
    expect(CODEX_SERVICE_TIER_VALUES).toEqual(['fast', 'ultrafast', 'flex'])

    const cleared = await handlers[channels.updateProfiles]({
      roleOverrides: { research: null }
    })
    expect(cleared.roleOverrides.research).toBeUndefined()
    expect(cleared.roleOverrides.review).toEqual(saved.roleOverrides.review)
  })

  it('initializes missing global profiles but rejects corrupt or unreadable files without writing', () => {
    const missing = join(root, 'missing-profiles')
    vi.stubEnv('WORKSTREAM_DATA_DIR', missing)
    expect(readWorkerProfiles()).toMatchObject({
      defaultProfile: expect.objectContaining({ provider: expect.any(String) }),
      roleOverrides: {}
    })
    expect(existsSync(join(missing, 'profiles.json'))).toBe(false)

    const valid = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    for (const [dirName, setup] of [
      ['corrupt', (dir: string) => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'profiles.json'), '{ broken')
      }],
      ['array', (dir: string) => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'profiles.json'), '[]')
      }],
      ['unreadable', (dir: string) => {
        mkdirSync(join(dir, 'profiles.json'), { recursive: true })
      }]
    ] as const) {
      const dir = join(root, dirName)
      setup(dir)
      vi.stubEnv('WORKSTREAM_DATA_DIR', dir)
      const before = dirName === 'unreadable' ? null : readFileSync(join(dir, 'profiles.json'), 'utf8')
      expect(() => readWorkerProfiles()).toThrow()
      expect(() => updateWorkerProfiles({
        defaultProfile: valid,
        roleOverrides: { review: valid }
      })).toThrow()
      if (before !== null) expect(readFileSync(join(dir, 'profiles.json'), 'utf8')).toBe(before)
    }
  })

  it('syncs the global template to all four host defaults and preserves host-owned fields', () => {
    const primary = join(root, 'desktop-profiles')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const claudeDir = join(
      isolatedHome, '.claude/plugins/data/harness-workstream-harness-workstream'
    )
    const extraClaudeDir = join(isolatedHome, '.claude/plugins/data/harness-workstream-inline')
    const grokDir = join(isolatedHome, '.config/harness-workstream/grok-bot')
    const sharedDir = join(isolatedHome, '.gemini/config/plugin-data/harness-workstream')
    expect(new Set(hostDefaultProfileDataDirs())).toEqual(new Set([claudeDir, grokDir, sharedDir]))
    mkdirSync(claudeDir, { recursive: true })
    writeFileSync(join(claudeDir, 'profiles.json'), JSON.stringify({
      uiLanguage: 'zh-CN', delegationMode: 'balanced'
    }))
    mkdirSync(extraClaudeDir, { recursive: true })
    writeFileSync(join(extraClaudeDir, 'profiles.json'), JSON.stringify({
      uiLanguage: 'ja', delegationMode: 'extreme'
    }))
    mkdirSync(grokDir, { recursive: true })
    writeFileSync(join(grokDir, 'profiles.json'), JSON.stringify({ uiLanguage: 'en' }))
    expect(new Set(hostDefaultProfileDataDirs())).toEqual(
      new Set([claudeDir, extraClaudeDir, grokDir, sharedDir])
    )

    const expected = {
      provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high', serviceTier: 'fast'
    }
    updateWorkerProfiles({ defaultProfile: expected, roleOverrides: { review: expected } })

    for (const host of ['claude-code', 'grok-bot', 'codex', 'antigravity'] as const) {
      const dir = host === 'claude-code' ? claudeDir : host === 'grok-bot' ? grokDir : sharedDir
      const store = new WorkstreamStore({
        workspaceRoot: join(root, 'projects', host), pluginDataDir: dir, createIfMissing: false
      })
      const profiles = store.getProfiles()
      expect(profiles.defaultProfile).toEqual(expected)
      expect(profiles.roleOverrides.review).toEqual(expected)
      if (host === 'claude-code') expect(profiles.uiLanguage).toBe('zh-CN')
      if (host === 'grok-bot') expect(profiles.uiLanguage).toBe('en')
    }
    expect(JSON.parse(readFileSync(join(claudeDir, 'profiles.json'), 'utf8'))).toMatchObject({
      uiLanguage: 'zh-CN', delegationMode: 'balanced'
    })
    const extraStore = new WorkstreamStore({
      workspaceRoot: join(root, 'projects', 'claude-extra'),
      pluginDataDir: extraClaudeDir, createIfMissing: false
    })
    expect(extraStore.getProfiles()).toMatchObject({
      defaultProfile: expected,
      roleOverrides: { review: expected },
      uiLanguage: 'ja',
      delegationMode: 'extreme'
    })

    updateWorkerProfiles({ roleOverrides: { review: null } })
    for (const dir of [claudeDir, extraClaudeDir, grokDir, sharedDir]) {
      expect(JSON.parse(readFileSync(join(dir, 'profiles.json'), 'utf8')).roleOverrides.review)
        .toBeUndefined()
    }
  })

  it('keeps an ambient CLAUDE_PLUGIN_DATA directory outside isolated template writes', () => {
    const primary = join(root, 'isolated-plugin-data')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    expect(process.env.CLAUDE_PLUGIN_DATA).toBe('')
    updateWorkerProfiles({ defaultProfile: profile })
    expect(profileDataDirs().every(dir => dir.startsWith(root))).toBe(true)
    if (ambientClaudePluginData && ambientClaudePluginData.text !== null) {
      expect(readFileSync(ambientClaudePluginData.file, 'utf8'))
        .toBe(ambientClaudePluginData.text)
    }
  })

  it('does not make uninstalled hosts look installed when syncing the template', () => {
    const primary = join(root, 'detect-template')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    expect(detectInstalledHosts({ homeDir: isolatedHome, appDirs: [] })).toEqual([])
    updateWorkerProfiles({ defaultProfile: profile, roleOverrides: { review: profile } })
    expect(detectInstalledHosts({ homeDir: isolatedHome, appDirs: [] })).toEqual([])
  })

  it('rejects one corrupt role field without dropping valid sibling roles or rewriting defaults', () => {
    const primary = join(root, 'corrupt-role')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    mkdirSync(primary, { recursive: true })
    const file = join(primary, 'profiles.json')
    const original = JSON.stringify({
      defaultProfile: profile,
      roleOverrides: {
        review: profile,
        verification: { ...profile, reasoningEffort: 99 }
      }
    })
    writeFileSync(file, original)
    expect(() => readWorkerProfiles()).toThrow()
    expect(() => updateWorkerProfiles({
      defaultProfile: { ...profile, reasoningEffort: 'medium' }
    })).toThrow()
    expect(readFileSync(file, 'utf8')).toBe(original)
    expect(JSON.parse(original).roleOverrides.review).toEqual(profile)
  })

  it('reads the primary template once so a transient second read cannot replace it with defaults', () => {
    const primary = join(root, 'single-read')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    mkdirSync(primary, { recursive: true })
    const file = join(primary, 'profiles.json')
    writeFileSync(file, JSON.stringify({ defaultProfile: profile, roleOverrides: {} }))
    const actualRead = vi.mocked(readFileSync).getMockImplementation()!
    let calls = 0
    vi.mocked(readFileSync).mockImplementation(((path: Parameters<typeof readFileSync>[0], ...args: unknown[]) => {
      if (String(path) === file && ++calls === 2) {
        throw Object.assign(new Error('EIO'), { code: 'EIO' })
      }
      return (actualRead as (...input: unknown[]) => unknown)(path, ...args)
    }) as typeof readFileSync)
    try {
      expect(readWorkerProfiles().defaultProfile).toEqual(profile)
      expect(calls).toBe(1)
    } finally {
      vi.mocked(readFileSync).mockImplementation(actualRead)
    }
  })

  it('rolls back every target when writing the last template target fails', () => {
    const primary = join(root, 'atomic-save')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    const previous = JSON.stringify({ defaultProfile: { ...profile, reasoningEffort: 'low' } })
    const dirs = [primary, ...hostDefaultProfileDataDirs()]
    const targets = [...new Set(dirs)].map(dir => join(dir, 'profiles.json'))
    for (const file of targets) {
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, previous)
    }
    const actualWrite = vi.mocked(writeFileSync).getMockImplementation()!
    const last = targets[targets.length - 1]
    vi.mocked(writeFileSync).mockImplementation(((path: Parameters<typeof writeFileSync>[0], ...args: unknown[]) => {
      if (String(path).startsWith(last)) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return (actualWrite as (...input: unknown[]) => unknown)(path, ...args)
    }) as typeof writeFileSync)
    try {
      let error: NodeJS.ErrnoException | undefined
      try {
        updateWorkerProfiles({ defaultProfile: profile })
      } catch (caught) {
        error = caught as NodeJS.ErrnoException
      }
      expect(error?.code).toBe('EACCES')
      for (const file of targets) {
        expect(readFileSync(file, 'utf8')).toBe(previous)
      }
    } finally {
      vi.mocked(writeFileSync).mockImplementation(actualWrite)
    }
  })

  it('restores earlier targets when a later rename fails during template save', () => {
    const primary = join(root, 'atomic-rename')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const profile = { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    const previous = JSON.stringify({ defaultProfile: { ...profile, reasoningEffort: 'low' } })
    const targets = [...new Set([primary, ...hostDefaultProfileDataDirs()])]
      .map(dir => join(dir, 'profiles.json'))
    for (const file of targets) {
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, previous)
    }
    const actualRename = vi.mocked(renameSync).getMockImplementation()!
    const last = targets[targets.length - 1]
    let renames = 0
    vi.mocked(renameSync).mockImplementation(((from: Parameters<typeof renameSync>[0], to: Parameters<typeof renameSync>[1]) => {
      renames++
      if (String(to) === last) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return actualRename(from, to)
    }) as typeof renameSync)
    try {
      expect(() => updateWorkerProfiles({ defaultProfile: profile })).toThrow('EACCES')
      expect(renames).toBe(targets.length)
      for (const file of targets) {
        expect(readFileSync(file, 'utf8')).toBe(previous)
      }
    } finally {
      vi.mocked(renameSync).mockImplementation(actualRename)
    }
  })

  it('does not overwrite the desktop template when a host profile file is corrupt', () => {
    const primary = join(root, 'desktop-corrupt-target')
    vi.stubEnv('WORKSTREAM_DATA_DIR', primary)
    const grokDir = join(isolatedHome, '.config/harness-workstream/grok-bot')
    mkdirSync(grokDir, { recursive: true })
    writeFileSync(join(grokDir, 'profiles.json'), '{ bad host template')
    expect(() => updateWorkerProfiles({
      defaultProfile: { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' }
    })).toThrow()
    expect(existsSync(join(primary, 'profiles.json'))).toBe(false)
    expect(readFileSync(join(grokDir, 'profiles.json'), 'utf8')).toBe('{ bad host template')
  })

  it('omits untouched roles from patches and only writes null for explicit clears', () => {
    const patch = buildGlobalWorkerProfilePatch(
      { provider: 'codex', model: 'gpt-5-codex', reasoningEffort: 'high' },
      { review: null }
    )
    expect(patch.roleOverrides).toEqual({ review: null })
    expect(Object.keys(patch.roleOverrides!)).toEqual(['review'])
  })

  it('rejects malformed global Worker template updates before writing', () => {
    const dataDir = join(root, 'invalid-profiles')
    vi.stubEnv('WORKSTREAM_DATA_DIR', dataDir)
    const base = { provider: 'codex', model: 'gpt-5.1-codex', reasoningEffort: 'high' }
    for (const invalid of [
      null, {}, { defaultProfile: { ...base, provider: 'antigravity' } },
      { defaultProfile: { ...base, model: ' ' } },
      { defaultProfile: { ...base, reasoningEffort: 'turbo' } },
      { defaultProfile: { ...base, serviceTier: 'turbo' } },
      { roleOverrides: { unknown: base } },
      { roleOverrides: { review: { ...base, provider: 'hermes' } } }
    ]) {
      expect(() => updateWorkerProfiles(invalid)).toThrow()
    }
  })

  it('maps Worker CLI install states to the unified four states without exposing paths', async () => {
    expect(workerCliState({ available: false, installState: 'idle' })).toBe('installable')
    expect(workerCliState({ available: true, installState: 'installed' })).toBe('latest')
    expect(workerCliState({ available: true, installState: 'idle', updateAvailable: true })).toBe('updatable')
    expect(workerCliState({ available: true, installState: 'error' })).toBe('repair')
    expect(workerCliState({ available: true, installState: 'installing' })).toBe('latest')
    expect(workerCliState({ available: false, installState: 'installing' })).toBe('installable')
    expect(workerCliState({ available: false, installState: 'installing' })).not.toBe('updatable')
    const call = vi.fn().mockResolvedValue({
      structuredContent: {
        clis: [{
          provider: 'codex', native: false, label: 'Codex', available: true, version: '1.2.3',
          path: '/private/bin/codex', installMessage: 'private', authDetail: 'token',
          suggestedModels: ['gpt-5.1-codex'], modelOptions: [{ id: 'gpt-5.1-codex', label: 'Codex' }]
        }]
      }
    })
    const rows = await settingsHandlers(vi.fn(), call)[channels.workers]()
    expect(rows).toEqual([expect.objectContaining({
      provider: 'codex', label: 'Codex', available: true, version: '1.2.3',
      suggestedModels: ['gpt-5.1-codex'], modelOptions: [{ id: 'gpt-5.1-codex', label: 'Codex' }]
    })])
    expect(rows[0]).not.toHaveProperty('path')
    expect(rows[0]).not.toHaveProperty('authDetail')
    expect(rows[0]).not.toHaveProperty('installMessage')
    expect(rows[0]).not.toHaveProperty('binary')
  })

  it('wires real update availability through IPC without turning installing into updatable', async () => {
    const lookup = vi.fn(async (provider: string, version: string | null | undefined) =>
      provider === 'codex' && version === '1.0.0'
    )
    const call = vi.fn().mockResolvedValue({
      structuredContent: {
        clis: [
          {
            provider: 'codex', native: false, label: 'Codex', available: true, version: '1.0.0',
            installCommand: 'npm install -g @openai/codex'
          },
          {
            provider: 'pi', native: false, label: 'Pi', available: true, version: '2.0.0',
            installCommand: 'npm install -g @mariozechner/pi-coding-agent'
          },
          {
            provider: 'claude', native: false, label: 'Claude', available: false,
            installState: 'installing', installCommand: 'npm install -g @anthropic-ai/claude-code'
          }
        ]
      }
    })
    const handlers = settingsHandlers(() => {
      throw new Error('manager not needed')
    }, call, lookup)
    const rows = await handlers[channels.workers]()
    expect(lookup.mock.calls).toEqual([['codex', '1.0.0'], ['pi', '2.0.0']])
    const codex = rows.find(row => row.provider === 'codex')!
    const pi = rows.find(row => row.provider === 'pi')!
    const claude = rows.find(row => row.provider === 'claude')!
    expect(codex.updateAvailable).toBe(true)
    expect(workerCliState(codex)).toBe('updatable')
    expect(pi.updateAvailable).toBe(false)
    expect(workerCliState(pi)).toBe('latest')
    expect(claude.updateAvailable).toBe(false)
    expect(workerCliState(claude)).toBe('installable')
    expect(workerCliState(claude)).not.toBe('updatable')

    call.mockResolvedValueOnce({
      structuredContent: {
        clis: [{
          provider: 'codex', native: false, label: 'Codex', available: true, version: '1.0.0',
          installState: 'idle', updateAvailable: true
        }]
      }
    })
    const [explicit] = await handlers[channels.workers]()
    expect(explicit.updateAvailable).toBe(true)
    expect(workerCliState(explicit)).toBe('updatable')
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})
