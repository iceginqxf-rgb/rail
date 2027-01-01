import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_REGISTRY, listRegisteredHosts } from '@rail/core/host-types'
import { settingsHandlers } from '../src/main/settings-ipc'
import { channels } from '../src/shared/settings-api'
import { HostPluginManager, detectInstalledHosts, isHostInstalled } from '../src/main/host-plugins'
import {
  HOST_PLUGIN_STATE_KEYS, SUPPORTED_HOST_IDS, buildGrokBotConnectorConfig,
  buildGrokBotSetupPrompt, buildHostSetupPrompt, canRunHostSync, canSyncHostPlugin,
  filterInstalledHosts, hostPluginState, type HostPluginStatus
} from '../src/shared/host-plugins'

const name = 'harness-workstream'
const version = '0.1.0'
const old = '0.0.9'
let root: string
let hosts: string
let home: string
let node: string
let link: string
let claude: string
let record: string
let codex: string
let cache: string
let grok: string
let manager: HostPluginManager

function write(path: string, content = 'fixture') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function manifest(path: string, release = version) {
  write(path, JSON.stringify({ name, version: release }))
}

function runtime(dir: string, release = version) {
  manifest(join(dir, 'runtime/package.json'), release)
  for (const dependency of ['@modelcontextprotocol/sdk', '@modelcontextprotocol/ext-apps', 'smol-toml', 'zod']) {
    write(join(dir, 'runtime/node_modules', dependency, 'package.json'))
  }
  for (const file of ['runtime/dist/server/index.js', 'runtime/dist/ui/index.html',
    'runtime/scripts/watch-worker.mjs', 'mcp/server.mjs', 'skills/workstream/SKILL.md']) {
    write(join(dir, file))
  }
}

const claudeFiles = [
  'claude-code/mcp-server.mjs',
  '../core/dist/index.js',
  'claude-code/dist/hosts/claude-code/sidebar/register.ts'
]

function installClaude(release = version) {
  manifest(join(claude, HOST_REGISTRY['claude-code'].installEntry), release)
  for (const file of claudeFiles) write(join(claude, file))
  write(record, JSON.stringify({ version: 2, plugins: {
    [`${name}@${name}`]: [{ scope: 'user', installPath: claude, version: release }]
  } }))
}

beforeEach(() => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', '')
  root = realpathSync(mkdtempSync(join(tmpdir(), 'rail hosts-')))
  home = join(root, 'home')
  hosts = join(root, 'packages/hosts')
  node = join(root, 'bin/node')
  write(node)
  chmodSync(node, 0o755)
  link = join(home, '.gemini/config/plugins', name)
  claude = join(home, '.claude/plugins/cache', name, name, version)
  record = join(home, '.claude/plugins/installed_plugins.json')
  codex = dirname(join(hosts, HOST_REGISTRY.codex.installEntry))
  cache = join(home, '.codex/plugins/cache/workstream-local', name, version)
  grok = dirname(join(hosts, HOST_REGISTRY['grok-bot'].installEntry))
  manager = new HostPluginManager({ hostsDir: hosts, homeDir: home, nodeBinaryPath: node })
  for (const host of listRegisteredHosts()) manifest(join(hosts, host.installEntry))
  for (const file of ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']) write(join(hosts, file))
  runtime(codex)
  for (const file of ['mcp.json', 'hooks/hooks.json', 'hooks/adapter.mjs', 'runtime/hooks/pre-tool-use.mjs',
    'runtime/hooks/stop-check.mjs', 'runtime/hooks/track-workspace.mjs']) write(join(codex, file))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(root, { recursive: true, force: true })
})

describe('registry-driven probes', () => {
  it('only offers a write action for hosts with a managed installation', () => {
    const writable = listRegisteredHosts().filter(host => canSyncHostPlugin(host.id))
    expect(writable.map(host => host.id)).toEqual(['antigravity', 'claude-code', 'codex'])
  })

  it('reports all missing installations in registry order without creating the home', async () => {
    expect(await manager.list()).toEqual(listRegisteredHosts().map(({ id, displayName, brand }) =>
      expect.objectContaining({ id, displayName, brand, installState: 'not_installed',
        installedVersion: null, sourceVersion: version, symlinkCount: 0 })))
    expect(existsSync(home)).toBe(false)
    await expect(manager.sync('__proto__' as never)).rejects.toThrow('Unknown host')
  })

  it('isolates malformed manifests and rejects cache traversal before writing', async () => {
    write(join(hosts, HOST_REGISTRY.antigravity.installEntry), '{')
    manifest(join(codex, 'plugin.json'), '../../../outside')
    expect((await manager.list()).map(item => item.installState))
      .toEqual(['broken', 'not_installed', 'broken', 'not_installed'])
    expect(await manager.sync('codex')).toMatchObject({ detail: 'invalid_manifest' })
    expect(existsSync(home)).toBe(false)
  })

  it.each([['antigravity', '.gemini'], ['codex', '.codex']] as const)(
    'does not write through linked %s ancestors', async (id, dir) => {
      mkdirSync(home)
      const outside = join(root, 'outside')
      mkdirSync(outside)
      symlinkSync(outside, join(home, dir))
      expect(await manager.sync(id)).toMatchObject({ installState: 'broken', detail: 'unsafe_link' })
      expect(readdirSync(outside)).toEqual([])
    })
})

describe('Antigravity', () => {
  it('creates and repairs stale, misdirected and dangling links without changing the old checkout', async () => {
    expect(await manager.sync('antigravity')).toMatchObject({
      installState: 'synced', targetPath: link, installedVersion: version, symlinkCount: 1
    })
    rmSync(link)
    const previous = join(root, 'packages/hosts-previous')
    manifest(join(previous, 'plugin.json'), old)
    symlinkSync(previous, link)
    expect(await manager.probe('antigravity')).toMatchObject({ installState: 'outdated', installedVersion: old })
    manifest(join(previous, 'plugin.json'))
    for (const file of ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']) {
      write(join(previous, file))
    }
    // A complete development checkout symlink is latest by version, even though its target differs.
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'synced', detail: 'ready', installedVersion: version
    })
    expect((await manager.sync('antigravity')).installState).toBe('synced')
    expect(existsSync(join(previous, 'plugin.json'))).toBe(true)
    rmSync(link)
    symlinkSync(join(root, 'missing'), link)
    expect((await manager.probe('antigravity')).installState).toBe('broken')
    expect((await manager.sync('antigravity')).installState).toBe('synced')
    expect(readlinkSync(link)).toBe(hosts)
  })

  it('keeps a complete newer installation at latest and never downgrades it during sync', async () => {
    const newer = join(root, 'packages/hosts-newer')
    manifest(join(newer, 'plugin.json'), '0.2.0')
    for (const file of ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']) {
      write(join(newer, file))
    }
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(newer, link)
    const probed = await manager.probe('antigravity')
    expect(probed).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: '0.2.0', sourceVersion: version
    })
    expect(canRunHostSync(probed)).toBe(false)
    const synced = await manager.sync('antigravity')
    expect(synced).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
    expect(readlinkSync(link)).toBe(newer)

    rmSync(link)
    write(join(link, 'plugin.json'), JSON.stringify({ name, version: '0.2.0' }))
    for (const file of ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']) {
      write(join(link, file))
    }
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: '0.2.0', updateMode: 'manual'
    })
    expect(await manager.sync('antigravity')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
    expect(JSON.parse(readFileSync(join(link, 'plugin.json'), 'utf8')).version).toBe('0.2.0')
  })

  it('preserves real directories and refuses an unbuilt checkout', async () => {
    write(join(link, 'keep'))
    expect(await manager.sync('antigravity')).toMatchObject({
      detail: 'invalid_manifest', updateMode: 'manual'
    })
    expect(existsSync(join(link, 'keep'))).toBe(true)
    rmSync(link, { recursive: true })
    rmSync(join(hosts, '../core/dist/index.js'))
    expect((await manager.sync('antigravity')).detail).toBe('missing_files')
    expect(existsSync(link)).toBe(false)
  })

  it('classifies standard install directories by version and never rewrites them', async () => {
    manifest(join(link, 'plugin.json'))
    for (const file of ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']) {
      write(join(link, file))
    }
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: version,
      updateMode: 'manual'
    })
    expect(canRunHostSync(await manager.probe('antigravity'))).toBe(false)
    manifest(join(link, 'plugin.json'), old)
    const outdated = await manager.probe('antigravity')
    expect(outdated).toMatchObject({
      installState: 'outdated', state: 'updatable', detail: 'version_mismatch',
      installedVersion: old, updateMode: 'manual'
    })
    expect(canRunHostSync(outdated)).toBe(false)
    // A direct sync reports the truthful outdated state instead of a repair failure.
    expect(await manager.sync('antigravity')).toMatchObject({
      installState: 'outdated', state: 'updatable', detail: 'version_mismatch',
      installedVersion: old, updateMode: 'manual'
    })
    expect(JSON.parse(readFileSync(join(link, 'plugin.json'), 'utf8')).version).toBe(old)
  })
})

describe('M5.3 settings state mapping and prompts', () => {
  it('filters host rows to hosts installed on this machine', async () => {
    const localHome = join(root, 'installed-home')
    const appDir = join(root, 'installed-apps')
    mkdirSync(join(localHome, '.claude'), { recursive: true })
    expect(isHostInstalled('claude-code', { homeDir: localHome, appDirs: [] })).toBe(false)
    write(join(localHome, '.claude/plugins/installed_plugins.json'), '{}')
    mkdirSync(join(appDir, 'Codex.app'), { recursive: true })
    expect(isHostInstalled('claude-code', { homeDir: localHome, appDirs: [] })).toBe(true)
    expect(isHostInstalled('codex', { homeDir: localHome, appDirs: [appDir] })).toBe(true)
    expect(isHostInstalled('antigravity', { homeDir: localHome, appDirs: [appDir] })).toBe(false)
    expect(detectInstalledHosts({ homeDir: localHome, appDirs: [appDir] }))
      .toEqual(['claude-code', 'codex'])
    const isolated = new HostPluginManager({
      hostsDir: hosts, homeDir: localHome, appDirs: [appDir]
    })
    const statuses = await isolated.list()
    expect(filterInstalledHosts(statuses).map(status => status.id)).toEqual(['claude-code', 'codex'])
    expect(statuses.every(status => typeof status.installed === 'boolean')).toBe(true)
  })

  it('detects Claude Code from an executable CLI or a custom CLAUDE_CONFIG_DIR', () => {
    const detectionHome = join(root, 'claude-detection-home')
    mkdirSync(detectionHome, { recursive: true })
    const binary = join(root, 'detect-claude-bin')
    write(binary)
    chmodSync(binary, 0o755)
    expect(detectInstalledHosts({
      homeDir: detectionHome, appDirs: [], claudeBinaryPath: binary
    })).toEqual(['claude-code'])
    chmodSync(binary, 0o644)
    expect(detectInstalledHosts({
      homeDir: detectionHome, appDirs: [], claudeBinaryPath: binary
    })).toEqual([])

    const customConfig = join(detectionHome, 'custom-claude-config')
    write(
      join(customConfig, 'plugins/installed_plugins.json'),
      JSON.stringify({ version: 2, plugins: {} })
    )
    vi.stubEnv('CLAUDE_CONFIG_DIR', customConfig)
    expect(detectInstalledHosts({ homeDir: detectionHome, appDirs: [] }))
      .toEqual(['claude-code'])
    expect(isHostInstalled('claude-code', { homeDir: detectionHome, appDirs: [] })).toBe(true)
  })

  it('does not treat Codex CLI config or auth files as a Codex Desktop install', () => {
    const codexHome = join(root, 'codex-detection-home')
    mkdirSync(join(codexHome, '.codex'), { recursive: true })
    expect(isHostInstalled('codex', { homeDir: codexHome, appDirs: [] })).toBe(false)
    expect(detectInstalledHosts({ homeDir: codexHome, appDirs: [] })).toEqual([])
    write(join(codexHome, '.codex/config.toml'), 'model = "gpt-5"\n')
    write(join(codexHome, '.codex/auth.json'), '{"token":"fixture"}')
    expect(isHostInstalled('codex', { homeDir: codexHome, appDirs: [] })).toBe(false)
    expect(detectInstalledHosts({ homeDir: codexHome, appDirs: [] })).toEqual([])

    write(join(codexHome, '.codex/plugins/installed_plugins.json'), '{}')
    expect(isHostInstalled('codex', { homeDir: codexHome, appDirs: [] })).toBe(true)

    const cacheHome = join(root, 'codex-cache-home')
    write(join(cacheHome, '.codex/plugins/cache/example'), 'fixture')
    expect(isHostInstalled('codex', { homeDir: cacheHome, appDirs: [] })).toBe(true)

    const appHome = join(root, 'codex-app-home')
    const appDir = join(root, 'codex-apps')
    mkdirSync(join(appDir, 'Codex.app'), { recursive: true })
    expect(isHostInstalled('codex', { homeDir: appHome, appDirs: [appDir] })).toBe(true)
  })

  it('never treats shared .gemini plugin data as Antigravity installation evidence', () => {
    const localHome = join(root, 'gemini-data-home')
    write(
      join(localHome, '.gemini/config/plugin-data/harness-workstream/profiles.json'),
      JSON.stringify({ defaultProfile: { provider: 'codex', model: 'inherit', reasoningEffort: 'high' } })
    )
    expect(isHostInstalled('antigravity', { homeDir: localHome, appDirs: [] })).toBe(false)
    expect(detectInstalledHosts({ homeDir: localHome, appDirs: [] })).toEqual([])

    mkdirSync(join(localHome, '.gemini/antigravity'), { recursive: true })
    expect(isHostInstalled('antigravity', { homeDir: localHome, appDirs: [] })).toBe(true)
    expect(detectInstalledHosts({ homeDir: localHome, appDirs: [] })).toEqual(['antigravity'])

    const pluginHome = join(root, 'gemini-plugin-home')
    write(join(pluginHome, '.gemini/config/plugins/harness-workstream/plugin.json'), '{}')
    expect(isHostInstalled('antigravity', { homeDir: pluginHome, appDirs: [] })).toBe(true)
  })

  it('maps host plugin outcomes to the unified four states', async () => {
    expect(hostPluginState('synced')).toBe('latest')
    expect(hostPluginState('outdated')).toBe('updatable')
    expect(hostPluginState('not_installed')).toBe('installable')
    expect(hostPluginState('broken')).toBe('repair')
    expect(Object.values(HOST_PLUGIN_STATE_KEYS)).toEqual([
      'settings.state.installable', 'settings.state.updatable',
      'settings.state.latest', 'settings.state.repair'
    ])

    const baseStatus = await manager.probe('antigravity')
    expect(canRunHostSync({
      ...baseStatus, id: 'claude-code', installState: 'broken', state: 'repair', detail: 'missing_files'
    })).toBe(false)
    expect(canRunHostSync({
      ...baseStatus, id: 'claude-code', installState: 'outdated', state: 'updatable', detail: 'version_mismatch'
    })).toBe(true)
    expect(canRunHostSync({
      ...baseStatus, id: 'codex', installState: 'broken', state: 'repair', detail: 'missing_files'
    })).toBe(true)
    expect(canRunHostSync({
      ...baseStatus, id: 'antigravity', installState: 'broken', state: 'repair', detail: 'missing_files'
    })).toBe(false)
    expect(canRunHostSync({
      ...baseStatus, id: 'antigravity', installState: 'synced', state: 'latest', detail: 'ready'
    })).toBe(false)
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'not_installed', state: 'installable'
    })
    expect(await manager.sync('antigravity')).toMatchObject({
      installState: 'synced', state: 'latest'
    })
    rmSync(link)
    const previous = join(root, 'packages/hosts-previous')
    manifest(join(previous, 'plugin.json'), old)
    symlinkSync(previous, link)
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'outdated', state: 'updatable'
    })
    await manager.sync('antigravity')
    rmSync(join(hosts, '../ui/dist/index.html'))
    expect(await manager.probe('antigravity')).toMatchObject({
      installState: 'broken', detail: 'missing_files', state: 'repair'
    })
  })

  it('builds copyable setup prompts for all four hosts without secrets', async () => {
    runtime(grok)
    vi.stubEnv('GH_TOKEN', 'secret-gh-token')
    vi.stubEnv('ANTHROPIC_API_KEY', 'secret-anthropic-key')
    const rows: HostPluginStatus[] = await manager.list()
    expect(rows.map(row => row.id)).toEqual(SUPPORTED_HOST_IDS)
    for (const row of rows) {
      const prompt = row.setup?.setupPrompt ?? buildHostSetupPrompt(row.id, row.setup)
      expect(prompt.length).toBeGreaterThan(20)
      expect(prompt).toContain('Workstream')
      expect(prompt).not.toMatch(/secret-|GH_TOKEN|ANTHROPIC_API_KEY|password|bearer/i)
    }
    const claude = buildHostSetupPrompt('claude-code')
    const antigravity = buildHostSetupPrompt('antigravity')
    const codex = buildHostSetupPrompt('codex')
    const grokStatus = await manager.sync('grok-bot')
    const grokPrompt = buildHostSetupPrompt('grok-bot', grokStatus.setup)
    const grokFallback = buildHostSetupPrompt('grok-bot')
    for (const prompt of [claude, antigravity, codex, grokPrompt, grokFallback]) {
      expect(prompt).toMatch(/\d\./)
      expect(prompt).toMatch(/MCP/i)
      expect(prompt).not.toMatch(/secret-|GH_TOKEN|ANTHROPIC_API_KEY|password|bearer|ghp_/i)
    }
    expect(claude).toContain('/plugin')
    expect(claude).toContain('/mcp')
    expect(claude).toContain('claude plugin install harness-workstream@harness-workstream --scope user')
    expect(antigravity).toContain('Settings')
    expect(antigravity).toContain('https://antigravity.google')
    expect(antigravity).toContain('mcp_config.json')
    expect(codex).toContain('Plugins')
    expect(codex).toContain('npm install -g @openai/codex')
    expect(codex).toContain('mcp.json')
    expect(grokPrompt).toContain('Connect apps')
    expect(grokPrompt).toContain('https://grok.com')
    expect(grokPrompt).toContain('mcpServers')
    expect(grokPrompt).toContain(join(grok, 'skills/workstream/SKILL.md'))
    expect(grokPrompt).toContain(grokStatus.setup!.connectorJson!)
    expect(grokFallback).toContain('Connect apps')
    expect(grokFallback).toContain('connector JSON')
    expect(JSON.parse(grokStatus.setup!.connectorJson!).mcpServers.workstream.args)
      .toEqual([join(grok, 'mcp/server.mjs')])
  })
})

describe('Claude Code', () => {
  it.each(claudeFiles)('reports a missing %s even when both versions match', async file => {
    claude = hosts
    installClaude()
    const before = readFileSync(record)
    rmSync(join(claude, file))
    for (const action of ['probe', 'sync'] as const) {
      expect(await manager[action]('claude-code')).toMatchObject({
        installState: 'broken', detail: 'missing_files', missingFile: file, installedVersion: version
      })
    }
    expect(readFileSync(record)).toEqual(before)
    expect(existsSync(join(claude, file))).toBe(false)
  })

  it('checks the core next to the installed plugin, including cache-only installs', async () => {
    installClaude()
    rmSync(join(claude, '../core/dist/index.js'))
    expect(existsSync(join(hosts, '../core/dist/index.js'))).toBe(true)
    expect((await manager.probe('claude-code')).installState).toBe('broken')
    rmSync(record)
    expect((await manager.sync('claude-code')).installState).toBe('broken')
    expect(existsSync(record)).toBe(false)
  })

  it('validates the local marketplace record and manifest without rewriting either', async () => {
    claude = hosts
    installClaude()
    const before = readFileSync(record)
    expect(await manager.sync('claude-code')).toMatchObject({ installState: 'synced', targetPath: hosts })
    expect(readFileSync(record)).toEqual(before)
    claude = join(root, 'other')
    installClaude(old)
    expect(await manager.probe('claude-code')).toMatchObject({ installState: 'outdated', installedVersion: old })
    manifest(join(claude, HOST_REGISTRY['claude-code'].installEntry))
    expect((await manager.sync('claude-code')).detail).toBe('invalid_installation')
    rmSync(claude, { recursive: true })
    expect((await manager.probe('claude-code')).installState).toBe('broken')
  })

  it('uses the cache only when there is no authoritative installation file', async () => {
    installClaude()
    rmSync(record)
    expect((await manager.probe('claude-code')).installState).toBe('synced')
    write(record, '{"plugins":{}}')
    expect((await manager.probe('claude-code')).installState).toBe('not_installed')
    expect((await manager.sync('claude-code')).detail).toBe('claude_unavailable')
    write(record, '{')
    expect((await manager.probe('claude-code')).installState).toBe('broken')
  })
})

describe('Codex', () => {
  it('installs a standalone package, detects an old version and refreshes the current cache', async () => {
    expect(await manager.sync('codex')).toMatchObject({
      installState: 'synced', installedVersion: version, symlinkCount: 0, targetPath: cache
    })
    const previous = join(dirname(cache), old)
    renameSync(cache, previous)
    manifest(join(previous, 'plugin.json'), old)
    manifest(join(previous, 'runtime/package.json'), old)
    expect(await manager.probe('codex')).toMatchObject({ installState: 'outdated', installedVersion: old })
    await manager.sync('codex')
    expect(existsSync(previous)).toBe(true)
    write(join(cache, 'stale'))
    rmSync(join(cache, 'hooks/adapter.mjs'))
    expect((await manager.probe('codex')).installState).toBe('broken')
    write(join(codex, 'mcp/server.mjs'), 'updated')
    expect((await manager.sync('codex')).installState).toBe('synced')
    expect(readFileSync(join(cache, 'mcp/server.mjs'), 'utf8')).toBe('updated')
    expect(existsSync(join(cache, 'stale'))).toBe(false)
    expect(readdirSync(cache, { recursive: true, withFileTypes: true }).some(file => file.isSymbolicLink())).toBe(false)
  })

  it('selects the newest cached version and never downgrades it on sync', async () => {
    await manager.sync('codex')
    const newer = join(home, '.codex/plugins/cache/workstream-local', name, '0.2.0')
    mkdirSync(dirname(newer), { recursive: true })
    cpSync(codex, newer, { recursive: true })
    manifest(join(newer, 'plugin.json'), '0.2.0')
    manifest(join(newer, 'runtime/package.json'), '0.2.0')
    const probed = await manager.probe('codex')
    expect(probed).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: '0.2.0', sourceVersion: version, targetPath: newer
    })
    expect(canRunHostSync(probed)).toBe(false)
    expect(await manager.sync('codex')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
    expect(JSON.parse(readFileSync(join(newer, 'plugin.json'), 'utf8')).version).toBe('0.2.0')
  })

  it('rejects linked caches, including loops and dangling links, without touching targets', async () => {
    await manager.sync('codex')
    symlinkSync(cache, join(cache, 'runtime/loop'))
    symlinkSync(join(root, 'missing'), join(cache, 'dangling'))
    for (const check of [manager.probe('codex'), manager.sync('codex')]) {
      expect(await check).toMatchObject({ installState: 'broken', symlinkCount: 2, detail: 'unsafe_link' })
    }
    expect(readlinkSync(join(cache, 'runtime/loop'))).toBe(cache)
    rmSync(cache, { recursive: true })
    symlinkSync(codex, cache)
    expect((await manager.sync('codex')).detail).toBe('unsafe_link')
    expect(readlinkSync(cache)).toBe(codex)
  })

  it('classifies a complete root symlink by version without overwriting it', async () => {
    mkdirSync(dirname(cache), { recursive: true })
    symlinkSync(codex, cache)
    expect(await manager.probe('codex')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: version, symlinkCount: 0, updateMode: 'manual'
    })
    expect((await manager.sync('codex')).detail).toBe('unsafe_link')
    expect(readlinkSync(cache)).toBe(codex)

    const previous = join(root, 'codex-old-package')
    cpSync(codex, previous, { recursive: true })
    manifest(join(previous, 'plugin.json'), old)
    manifest(join(previous, 'runtime/package.json'), old)
    rmSync(cache)
    symlinkSync(previous, cache)
    const outdated = await manager.probe('codex')
    expect(outdated).toMatchObject({
      installState: 'outdated', state: 'updatable', detail: 'version_mismatch',
      installedVersion: old, updateMode: 'manual'
    })
    expect(canRunHostSync(outdated)).toBe(false)
    expect((await manager.sync('codex')).detail).toBe('unsafe_link')
    expect(readlinkSync(cache)).toBe(previous)
  })

  it('classifies a complete cache-root symlink by version without overwriting it', async () => {
    const pluginRoot = dirname(cache)
    const external = join(root, 'external-codex-cache')
    cpSync(codex, join(external, version), { recursive: true })
    mkdirSync(dirname(pluginRoot), { recursive: true })
    symlinkSync(external, pluginRoot, 'dir')
    expect(await manager.probe('codex')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: version, symlinkCount: 0, updateMode: 'manual'
    })
    expect((await manager.sync('codex')).detail).toBe('unsafe_link')
    expect(readlinkSync(pluginRoot)).toBe(external)
  })

  it('preserves unknown directories at the cache destination', async () => {
    write(join(cache, 'keep'))
    expect((await manager.sync('codex')).installState).toBe('broken')
    expect(readdirSync(cache)).toEqual(['keep'])
  })

  it('keeps the previous cache if a staged replacement is incomplete or contains links', async () => {
    await manager.sync('codex')
    symlinkSync(root, join(codex, 'external'))
    expect((await manager.sync('codex')).detail).toBe('unsafe_link')
    rmSync(join(codex, 'external'))
    rmSync(join(codex, 'runtime/dist/server/index.js'))
    expect((await manager.sync('codex')).detail).toBe('missing_files')
    expect((await manager.probe('codex')).installState).toBe('synced')
    expect(readdirSync(dirname(cache))).toEqual([version])
  })
})

describe('Grok Bot', () => {
  it('revalidates Grok artifacts at copy time even after a successful status list', async () => {
    runtime(grok)
    const handlers = settingsHandlers(() => manager, vi.fn())
    const snapshot = await handlers[channels.list]()
    expect(snapshot.find(row => row.id === 'grok-bot')?.setup).toBeDefined()
    rmSync(join(grok, 'skills/workstream/SKILL.md'))
    const fresh = await handlers[channels.grok]()
    expect(fresh.detail).toBe('missing_files')
    expect(fresh.setup).toBeUndefined()
  })

  it('withholds setup when the explicit Node path is a searchable directory', async () => {
    runtime(grok)
    rmSync(node)
    mkdirSync(node, { mode: 0o755 })
    for (const action of ['probe', 'sync'] as const) {
      const status = await manager[action]('grok-bot')
      expect(status).toMatchObject({ installState: 'broken', detail: 'node_unavailable' })
      expect(status.setup).toBeUndefined()
    }
  })

  it('skips directories on the desktop PATH and accepts a link to an executable file', async () => {
    runtime(grok)
    const first = join(root, 'first')
    const second = join(root, 'second')
    mkdirSync(join(first, 'node'), { recursive: true })
    mkdirSync(second)
    symlinkSync(node, join(second, 'node'))
    vi.stubGlobal('process', { ...process, versions: { ...process.versions, electron: 'test' } })
    vi.stubEnv('PATH', [first, second].join(delimiter))
    const desktop = new HostPluginManager({ hostsDir: hosts, homeDir: home })
    const result = await desktop.probe('grok-bot')
    expect(JSON.parse(result.setup!.connectorJson!).mcpServers.workstream.command).toBe(join(second, 'node'))
    chmodSync(node, 0o644)
    expect((await desktop.sync('grok-bot')).detail).toBe('node_unavailable')
  })

  it('reports a complete newer runtime as latest instead of outdated', async () => {
    runtime(grok, '0.2.0')
    expect(await manager.probe('grok-bot')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
    expect(await manager.sync('grok-bot')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
  })

  it('only supplies copyable setup for a matching, complete, link-free runtime', async () => {
    runtime(grok, old)
    expect(await manager.sync('grok-bot')).toMatchObject({ installState: 'outdated', installedVersion: old })
    runtime(grok)
    symlinkSync(root, join(grok, 'runtime/loop'))
    expect(await manager.probe('grok-bot')).toMatchObject({ installState: 'broken', symlinkCount: 1 })
    rmSync(join(grok, 'runtime/loop'))
    const { setup, installState } = await manager.sync('grok-bot')
    expect(installState).toBe('synced')
    expect(setup?.setupPrompt).toContain(join(grok, 'skills/workstream/SKILL.md'))
    expect(setup?.setupPrompt).toContain(setup!.connectorJson!)
    expect(JSON.parse(setup!.connectorJson!).mcpServers.workstream.args).toEqual([join(grok, 'mcp/server.mjs')])
    rmSync(join(grok, 'skills/workstream/SKILL.md'))
    expect((await manager.probe('grok-bot')).setup).toBeUndefined()
  })

  it('withholds setup for an incomplete dependency tree or unavailable Node', async () => {
    runtime(grok)
    rmSync(join(grok, 'runtime/node_modules/zod/package.json'))
    expect((await manager.sync('grok-bot')).detail).toBe('missing_files')
    runtime(grok)
    rmSync(node)
    const status = await manager.sync('grok-bot')
    expect(status.detail).toBe('node_unavailable')
    expect(status.setup).toBeUndefined()
  })

  it('whitelists only the desktop stdio settings even for externally supplied JSON', () => {
    vi.stubEnv('GH_TOKEN', 'test-secret')
    const serverEntryPath = join(grok, 'mcp/server.mjs')
    const connectorJson = buildGrokBotConnectorConfig({ nodeBinaryPath: node, serverEntryPath })
    const config = JSON.parse(connectorJson)
    expect(config).toEqual({ mcpServers: { workstream: {
      type: 'stdio', executionTarget: 'desktop', command: node, args: [serverEntryPath], startupTimeoutSec: 20
    } } })
    config.mcpServers.workstream.env = { SECRET: 'do-not-copy' }
    const prompt = buildGrokBotSetupPrompt({ connectorJson: JSON.stringify(config), skillPath: join(grok, 'SKILL.md') })
    expect(prompt).toContain(connectorJson)
    expect(prompt).not.toMatch(/TOKEN|SECRET|"env"|test-secret|do-not-copy/)
  })

  it.each(['', 'node', './server', '~/node', '/bin/$NODE', '/bin/\nnode', '/x\0y'])(
    'rejects nonliteral file path %j', path => {
      expect(() => buildGrokBotConnectorConfig({ nodeBinaryPath: path, serverEntryPath: node })).toThrow()
      expect(() => buildGrokBotConnectorConfig({ nodeBinaryPath: node, serverEntryPath: path })).toThrow()
      const connectorJson = buildGrokBotConnectorConfig({ nodeBinaryPath: node, serverEntryPath: node })
      expect(() => buildGrokBotSetupPrompt({ connectorJson, skillPath: path })).toThrow()
    })
})

describe('Claude Code local marketplace sync', () => {
  const key = `${name}@${name}`
  let binary: string
  let log: string
  let known: string
  beforeEach(() => {
    binary = join(root, 'bin/claude')
    log = join(home, 'actions')
    known = join(dirname(record), 'known_marketplaces.json')
    for (const file of [...claudeFiles, 'claude-code/hooks.json', 'claude-code/hook.mjs']) write(join(hosts, file))
    write(join(hosts, '.claude-plugin/marketplace.json'), JSON.stringify({
      name, plugins: [{ name, source: './' }]
    }))
    write(binary, `#!/usr/bin/env node
const fs = require('node:fs')
const root = process.env.CLAUDE_CONFIG_DIR + '/plugins'
fs.mkdirSync(root, { recursive: true })
const args = process.argv.slice(2)
fs.appendFileSync(process.env.HOME + '/actions', JSON.stringify(args) + '\\n')
if (args[1] === 'marketplace') {
  fs.writeFileSync(root + '/known_marketplaces.json', JSON.stringify({
    '${name}': { source: { source: 'directory', path: args[3] } }
  }))
} else {
  const file = root + '/installed_plugins.json'
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : { version: 2, plugins: {} }
  data.plugins[args[2]] = [{ scope: args[4], installPath: process.cwd(), version: '${version}' }]
  fs.writeFileSync(file, JSON.stringify(data))
}
`)
    chmodSync(binary, 0o755)
    manager = new HostPluginManager({ hostsDir: hosts, homeDir: home, claudeBinaryPath: binary })
  })

  it('installs from the bundled marketplace, verifies, and leaves other records intact', async () => {
    const other = { other: [{ scope: 'project', version: old }] }
    write(record, JSON.stringify({ version: 2, plugins: other }))
    expect((await manager.probe('claude-code')).detail).toBe('missing')
    expect(existsSync(log)).toBe(false)
    expect(await manager.sync('claude-code')).toMatchObject({
      installState: 'synced', installedVersion: version, targetPath: hosts
    })
    expect(JSON.parse(readFileSync(record, 'utf8')).plugins).toMatchObject(other)
    await manager.sync('claude-code')
    expect(readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([
      ['plugin', 'marketplace', 'add', hosts], ['plugin', 'install', key, '--scope', 'user']
    ])
  })

  it('uses a custom CLAUDE_CONFIG_DIR for Claude plugin checks, writes and detection', async () => {
    const customHome = join(root, 'custom-claude-home')
    const customConfig = join(customHome, 'claude-custom')
    mkdirSync(customHome, { recursive: true })
    vi.stubEnv('CLAUDE_CONFIG_DIR', customConfig)
    const customManager = new HostPluginManager({
      hostsDir: hosts, homeDir: customHome, appDirs: [], claudeBinaryPath: binary
    })
    const result = await customManager.sync('claude-code')
    expect(result).toMatchObject({
      installed: true, installState: 'synced', installedVersion: version, detail: 'ready'
    })
    expect(existsSync(join(customConfig, 'plugins/installed_plugins.json'))).toBe(true)
    expect(existsSync(record)).toBe(false)
    expect(detectInstalledHosts({
      homeDir: customHome, appDirs: [], claudeBinaryPath: binary
    })).toEqual(['claude-code'])
  })

  it('keeps a complete newer verified installation instead of downgrading it', async () => {
    claude = join(home, '.claude/plugins/cache', name, name, '0.2.0')
    installClaude('0.2.0')
    const before = readFileSync(record, 'utf8')
    const probed = await manager.probe('claude-code')
    expect(probed).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready',
      installedVersion: '0.2.0', sourceVersion: version, targetPath: claude
    })
    expect(canRunHostSync(probed)).toBe(false)
    expect(await manager.sync('claude-code')).toMatchObject({
      installState: 'synced', state: 'latest', detail: 'ready', installedVersion: '0.2.0'
    })
    expect(readFileSync(record, 'utf8')).toBe(before)
  })

  it('updates a verified local user installation after an in-place upgrade', async () => {
    write(known, JSON.stringify({ [name]: { source: { source: 'directory', path: hosts } } }))
    write(record, JSON.stringify({ version: 2, plugins: {
      [key]: [{ scope: 'user', version: old, installPath: hosts }]
    } }))
    expect((await manager.probe('claude-code')).installState).toBe('outdated')
    expect((await manager.sync('claude-code')).installState).toBe('synced')
    expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual(['plugin', 'update', key, '--scope', 'user'])
  })

  it('does not run commands for conflicting marketplaces, malformed records or unsafe links', async () => {
    write(known, JSON.stringify({ [name]: { source: { source: 'directory', path: root } } }))
    expect((await manager.sync('claude-code')).detail).toBe('marketplace_conflict')
    rmSync(known)
    for (const content of ['{', '{"version":1,"plugins":{}}', '{"plugins":[]}']) {
      write(record, content)
      expect((await manager.sync('claude-code')).installState).toBe('broken')
      expect(readFileSync(record, 'utf8')).toBe(content)
    }
    rmSync(record)
    symlinkSync(node, record)
    expect((await manager.sync('claude-code')).detail).toBe('invalid_installation')
    expect(existsSync(log)).toBe(false)
  })

  it('protects an existing project installation even with a matching marketplace', async () => {
    write(known, JSON.stringify({ [name]: { source: { source: 'directory', path: hosts } } }))
    const prior = JSON.stringify({ version: 2, plugins: {
      [key]: [{ scope: 'project', version: old, installPath: hosts }]
    } })
    write(record, prior)
    expect((await manager.sync('claude-code')).detail).toBe('marketplace_conflict')
    expect(readFileSync(record, 'utf8')).toBe(prior)
    expect(existsSync(log)).toBe(false)
  })

  it.each([0, 1])('never reports success without a valid installation after exit %i', async code => {
    write(binary, `#!/bin/sh\necho secret-fixture >&2\nexit ${code}\n`)
    const result = await manager.sync('claude-code')
    expect(result.detail).toBe('install_failed')
    expect(JSON.stringify(result)).not.toContain('secret-fixture')
    expect(existsSync(record)).toBe(false)
  })
})
