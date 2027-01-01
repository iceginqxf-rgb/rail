import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostPluginManager } from '../src/main/host-plugins'
import {
  resolveHostsDir, resolveMonorepoRoot, settingsHandlers, updateWorkerProfiles
} from '../src/main/settings-ipc'
import { availableWorkerCount, channels, settingsApi, workerCliState } from '../src/shared/settings-api'
import {
  CODEX_SERVICE_TIER_VALUES, buildGlobalWorkerProfilePatch
} from '../src/shared/worker-profile'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'rail-settings-')) })
afterEach(() => rmSync(root, { force: true, recursive: true }))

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
