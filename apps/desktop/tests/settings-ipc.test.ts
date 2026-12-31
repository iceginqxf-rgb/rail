import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HostPluginManager } from '../src/main/host-plugins'
import { resolveHostsDir, resolveMonorepoRoot, settingsHandlers } from '../src/main/settings-ipc'
import { availableWorkerCount, channels, settingsApi } from '../src/shared/settings-api'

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
    const { hostPlugins, workerClis } = settingsApi(invoke)
    await hostPlugins.listStatuses()
    await hostPlugins.syncHost('claude-code')
    await hostPlugins.getGrokBotConnector()
    await workerClis.list()
    await workerClis.install('pi')
    expect(invoke.mock.calls).toEqual([
      ['rail:host-plugins:list'], ['rail:host-plugins:sync', 'claude-code'],
      ['rail:host-plugins:grok-connector'], ['rail:worker-clis:list'], ['rail:worker-clis:install', 'pi']
    ])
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
})
