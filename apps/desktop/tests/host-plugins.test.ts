import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HOST_REGISTRY, listRegisteredHosts } from '@rail/core/host-types'
import { HostPluginManager } from '../src/main/host-plugins'
import { buildGrokBotConnectorConfig, buildGrokBotSetupPrompt, canSyncHostPlugin } from '../src/shared/host-plugins'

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
    expect(writable.map(host => host.id)).toEqual(['antigravity', 'codex'])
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
    const previous = join(root, 'previous')
    manifest(join(previous, 'plugin.json'), old)
    symlinkSync(previous, link)
    expect(await manager.probe('antigravity')).toMatchObject({ installState: 'outdated', installedVersion: old })
    manifest(join(previous, 'plugin.json'))
    expect(await manager.probe('antigravity')).toMatchObject({ installState: 'broken', detail: 'wrong_target' })
    expect((await manager.sync('antigravity')).installState).toBe('synced')
    expect(existsSync(join(previous, 'plugin.json'))).toBe(true)
    rmSync(link)
    symlinkSync(join(root, 'missing'), link)
    expect((await manager.probe('antigravity')).installState).toBe('broken')
    expect((await manager.sync('antigravity')).installState).toBe('synced')
    expect(readlinkSync(link)).toBe(hosts)
  })

  it('preserves real directories and refuses an unbuilt checkout', async () => {
    write(join(link, 'keep'))
    expect((await manager.sync('antigravity')).detail).toBe('wrong_target')
    expect(existsSync(join(link, 'keep'))).toBe(true)
    rmSync(link, { recursive: true })
    rmSync(join(hosts, '../core/dist/index.js'))
    expect((await manager.sync('antigravity')).detail).toBe('missing_files')
    expect(existsSync(link)).toBe(false)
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
    expect((await manager.sync('claude-code')).installState).toBe('not_installed')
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
    expect(JSON.parse(result.setup!.connectorJson).mcpServers.workstream.command).toBe(join(second, 'node'))
    chmodSync(node, 0o644)
    expect((await desktop.sync('grok-bot')).detail).toBe('node_unavailable')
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
    expect(setup?.setupPrompt).toContain(setup!.connectorJson)
    expect(JSON.parse(setup!.connectorJson).mcpServers.workstream.args).toEqual([join(grok, 'mcp/server.mjs')])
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
