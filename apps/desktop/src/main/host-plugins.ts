import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import {
  access, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  HOST_REGISTRY, isRegisteredHost, listRegisteredHosts, type OrchestratorHost
} from '@rail/core/host-types'
import {
  buildGrokBotConnectorConfig, buildGrokBotSetupPrompt, buildHostSetupPrompt,
  hostPluginState, type HostPluginStatus
} from '../shared/host-plugins'

const plugin = 'harness-workstream'
const versionPattern = /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/

/** Compare numeric semantic versions, ignoring build metadata and honoring prereleases. */
export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value)
    return match
      ? { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] }
      : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return left.localeCompare(right, 'en', { numeric: true })
  for (let index = 0; index < 3; index++) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0
  const leftParts = a.pre.split('.')
  const rightParts = b.pre.split('.')
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const x = leftParts[index]
    const y = rightParts[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) return Number(x) < Number(y) ? -1 : 1
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}
const skill = 'skills/workstream/SKILL.md'
const server = 'mcp/server.mjs'
const claudeFiles = [
  'claude-code/mcp-server.mjs',
  '../core/dist/index.js',
  'claude-code/dist/hosts/claude-code/sidebar/register.ts'
]
const runtimeFiles = [
  server, skill, 'runtime/dist/server/index.js', 'runtime/dist/ui/index.html',
  'runtime/scripts/watch-worker.mjs', 'runtime/node_modules/@modelcontextprotocol/sdk/package.json',
  'runtime/node_modules/@modelcontextprotocol/ext-apps/package.json',
  'runtime/node_modules/zod/package.json', 'runtime/node_modules/smol-toml/package.json'
]
const codexFiles = [...runtimeFiles, 'mcp.json', 'hooks/hooks.json', 'hooks/adapter.mjs',
  'runtime/hooks/pre-tool-use.mjs', 'runtime/hooks/stop-check.mjs', 'runtime/hooks/track-workspace.mjs']

const CLAUDE_CONFIG_MARKERS = [
  'settings.json',
  'plugins/installed_plugins.json',
  'plugins/known_marketplaces.json'
]

const HOST_HOME_MARKERS: Record<OrchestratorHost, string[]> = {
  // `.gemini` also holds shared plugin data written by Rail itself, so only
  // Antigravity-specific subdirectories or its installed plugin count.
  antigravity: [
    '.antigravity',
    '.gemini/antigravity',
    '.gemini/antigravity-ide',
    '.gemini/config/plugins/harness-workstream'
  ],
  // Claude Code is checked against its resolved CLAUDE_CONFIG_DIR and CLI below.
  'claude-code': [],
  // `.codex/config.toml` and `auth.json` are shared with the Codex CLI Worker.
  // Only Codex Desktop app bundles or its plugin directories prove a desktop host.
  codex: [
    '.codex/plugins/installed_plugins.json',
    '.codex/plugins/cache'
  ],
  'grok-bot': ['.grok', '.config/grok']
}

const HOST_APP_MARKERS: Record<OrchestratorHost, string[]> = {
  antigravity: ['Antigravity.app'],
  'claude-code': ['Claude.app', 'Claude Code.app'],
  codex: ['Codex.app', 'Codex Desktop.app'],
  'grok-bot': ['Grok Bot.app', 'Grok.app']
}

export interface HostPluginOptions {
  hostsDir?: string
  homeDir?: string
  nodeBinaryPath?: string
  claudeBinaryPath?: string
  /** Explicit Claude config root; defaults to an absolute CLAUDE_CONFIG_DIR or ~/.claude. */
  claudeConfigDir?: string
  /** Application folders used to detect installed host apps. Tests can pass an empty list. */
  appDirs?: string[]
}

export interface HostInstallationOptions {
  homeDir?: string
  appDirs?: string[]
  claudeBinaryPath?: string
  claudeConfigDir?: string
}

export function defaultHostAppDirs(homeDir = homedir()): string[] {
  return [join(homeDir, 'Applications'), '/Applications']
}

/** One config root shared by host detection and Claude plugin read/write probes. */
export function resolveClaudeConfigDir(
  homeDir = homedir(),
  configured: string | undefined = process.env.CLAUDE_CONFIG_DIR
): string {
  return configured && isAbsolute(configured)
    ? resolve(configured)
    : join(resolve(homeDir ?? homedir()), '.claude')
}

function isExecutableFile(path: string | undefined): path is string {
  if (!path || !isAbsolute(path)) return false
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function isHostInstalled(
  id: OrchestratorHost,
  options: HostInstallationOptions = {}
): boolean {
  if (!isRegisteredHost(id)) return false
  const home = resolve(options.homeDir ?? homedir())
  const appDirs = options.appDirs ?? defaultHostAppDirs(home)
  if (HOST_HOME_MARKERS[id].some(marker => existsSync(join(home, marker)))) return true
  if (id === 'claude-code') {
    if (isExecutableFile(options.claudeBinaryPath)) return true
    const config = resolveClaudeConfigDir(home, options.claudeConfigDir)
    if (existsSync(join(home, '.claude.json')) || existsSync(join(config, '.claude.json'))) return true
    if (CLAUDE_CONFIG_MARKERS.some(marker => existsSync(join(config, marker)))) return true
  }
  return appDirs.some(dir => HOST_APP_MARKERS[id].some(app => existsSync(join(dir, app))))
}

export function detectInstalledHosts(
  options: HostInstallationOptions = {}
): OrchestratorHost[] {
  const home = resolve(options.homeDir ?? homedir())
  const appDirs = options.appDirs ?? defaultHostAppDirs(home)
  return listRegisteredHosts()
    .map(host => host.id)
    .filter(id => isHostInstalled(id, { ...options, homeDir: home, appDirs }))
}

type Reason = HostPluginStatus['detail']
type Check = (status: HostPluginStatus, sync: boolean, version: string) => Promise<Reason>

async function entry(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function firstMissingFile(root: string, files: string[]) {
  for (const file of files) {
    const info = await entry(join(root, file))
    if (!info?.isFile() || !info.size) return file
  }
}

async function manifestVersion(path: string): Promise<string | null> {
  if (!(await entry(path))?.isFile()) return null
  const { name, version } = JSON.parse(await readFile(path, 'utf8')) ?? {}
  // Version also becomes a cache directory name.
  return name === plugin && typeof version === 'string' && versionPattern.test(version)
    ? version : null
}

// Never traverse a link, including a dangling link or a loop.
async function countLinks(root: string): Promise<number> {
  const info = await entry(root)
  if (info?.isSymbolicLink()) return 1
  if (!info?.isDirectory()) return 0
  let count = 0
  for (const child of await readdir(root, { withFileTypes: true })) {
    if (child.isSymbolicLink()) count++
    else if (child.isDirectory()) count += await countLinks(join(root, child.name))
    else if (!child.isFile()) throw new Error('Unsupported plugin entry')
  }
  return count
}

// Check each host-owned ancestor before creating anything below it.
async function safeParent(home: string, ...parts: string[]) {
  let path = home
  for (const part of parts) {
    path = join(path, part)
    const info = await entry(path)
    if (info && !info.isDirectory()) return false
  }
  return true
}

async function safeConfigParent(configDir: string, ...parts: string[]) {
  const root = await entry(configDir)
  if (root && !root.isDirectory()) return false
  return safeParent(configDir, ...parts)
}

async function cachedVersion(root: string, version: string) {
  if (!await entry(root)) return version
  const versions = (await readdir(root)).filter(name => /^\d+\.\d+\.\d+/.test(name))
  return versions.sort((a, b) => compareVersions(b, a))[0] ?? version
}

async function checkCodexPackage(root: string, version: string): Promise<Reason> {
  if (await firstMissingFile(root, codexFiles)) return 'missing_files'
  const runtime = await manifestVersion(join(root, 'runtime/package.json'))
  if (!runtime) return 'invalid_manifest'
  return runtime === version ? 'ready' : 'version_mismatch'
}

// Stage beside the target so promotion and rollback use same-volume renames.
async function refreshCache(source: string, target: string, version: string): Promise<Reason> {
  const parent = dirname(target)
  await mkdir(parent, { recursive: true })
  const temp = await mkdtemp(join(parent, '.refresh-'))
  const staged = join(temp, 'new')
  const backup = join(temp, 'old')
  try {
    await cp(source, staged, { recursive: true, verbatimSymlinks: true })
    if (await countLinks(staged)) return 'unsafe_link'
    if (await manifestVersion(join(staged, 'plugin.json')) !== version) return 'invalid_manifest'
    const check = await checkCodexPackage(staged, version)
    if (check !== 'ready') return check
    const previous = await entry(target)
    if (previous) {
      if (!previous.isDirectory() || await countLinks(target)) return 'unsafe_link'
      if (!await manifestVersion(join(target, 'plugin.json'))) return 'invalid_manifest'
      await rename(target, backup)
    }
    try {
      await rename(staged, target)
    } catch (error) {
      if (previous) await rename(backup, target)
      throw error
    }
    if (previous) await rm(backup, { recursive: true })
    return 'ready'
  } finally {
    // Leave the backup intact if rollback itself failed.
    if (!await entry(backup)) await rm(temp, { recursive: true, force: true })
  }
}

async function findNode(explicitPath?: string) {
  const direct = explicitPath ?? (process.versions.electron ? undefined : process.execPath)
  const candidates = direct === undefined
    ? (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, 'node'))
    : [direct]
  for (const binary of candidates) {
    try {
      // X_OK alone also succeeds for searchable directories. Follow executable symlinks.
      if (!isAbsolute(binary) || !statSync(binary).isFile()) continue
      await access(binary, constants.X_OK)
      return binary
    } catch { /* Continue searching the desktop PATH. */ }
  }
}

export class HostPluginManager {
  private readonly home: string
  private readonly hosts: string
  private readonly appDirs: string[]
  private readonly claudeConfigDir: string

  constructor(private readonly options: HostPluginOptions = {}) {
    this.home = resolve(options.homeDir ?? homedir())
    this.hosts = resolve(options.hostsDir ?? join(__dirname, '../../../../packages/hosts'))
    this.appDirs = options.appDirs ?? defaultHostAppDirs(this.home)
    this.claudeConfigDir = resolveClaudeConfigDir(this.home, options.claudeConfigDir)
  }

  list(): Promise<HostPluginStatus[]> {
    return Promise.all(listRegisteredHosts().map(({ id }) => this.probe(id)))
  }

  probe(id: OrchestratorHost): Promise<HostPluginStatus> {
    return this.run(id, false)
  }

  sync(id: OrchestratorHost): Promise<HostPluginStatus> {
    return this.run(id, true)
  }

  private async run(id: OrchestratorHost, sync: boolean): Promise<HostPluginStatus> {
    if (!isRegisteredHost(id)) throw new Error('Unknown host')
    const { displayName, brand, installEntry } = HOST_REGISTRY[id]
    const manifest = join(this.hosts, installEntry)
    const status: HostPluginStatus = {
      id, displayName, brand,
      installed: isHostInstalled(id, {
        homeDir: this.home,
        appDirs: this.appDirs,
        claudeBinaryPath: this.options.claudeBinaryPath,
        claudeConfigDir: this.claudeConfigDir
      }),
      sourceVersion: null, installedVersion: null,
      targetPath: dirname(manifest), symlinkCount: 0, installState: 'broken', detail: 'invalid_manifest',
      state: 'repair', updateMode: 'managed'
    }
    if (id !== 'grok-bot') status.setup = { setupPrompt: buildHostSetupPrompt(id) }
    try {
      status.sourceVersion = await manifestVersion(manifest)
      if (!status.sourceVersion) return status
      status.detail = await this.checks[id](status, sync, status.sourceVersion)
      if (status.detail === 'ready') status.installState = 'synced'
      if (status.detail === 'missing') status.installState = 'not_installed'
      const installedBehind = !!status.installedVersion && !!status.sourceVersion &&
        compareVersions(status.installedVersion, status.sourceVersion) < 0
      if (status.detail === 'version_mismatch' || (status.detail === 'wrong_target' && installedBehind)) {
        status.installState = 'outdated'
      }
      if (id === 'antigravity') {
        const target = await entry(status.targetPath).catch(() => null)
        if (target && !target.isSymbolicLink()) status.updateMode = 'manual'
      }
    } catch (error) {
      status.detail = error instanceof SyntaxError ? 'invalid_manifest' : 'io_error'
    } finally {
      status.state = hostPluginState(status)
    }
    return status
  }

  private async checkClaude(status: HostPluginStatus, sourceVersion: string): Promise<Reason> {
    const root = join(this.claudeConfigDir, 'plugins')
    const record = join(root, 'installed_plugins.json')
    const cache = join(root, 'cache', plugin, plugin)
    status.targetPath = cache
    if (!await safeConfigParent(this.claudeConfigDir, 'plugins')) return 'unsafe_link'
    let recorded: string | undefined
    const index = await entry(record)
    if (index) {
      if (!index.isFile()) return 'invalid_installation'
      const plugins = JSON.parse(await readFile(record, 'utf8'))?.plugins
      if (!plugins || typeof plugins !== 'object' || Array.isArray(plugins)) return 'invalid_installation'
      const records = plugins[`${plugin}@${plugin}`]
      if (records === undefined || (Array.isArray(records) && !records.length)) return 'missing'
      if (!Array.isArray(records)) return 'invalid_installation'
      const item = records.find(item => item?.scope === 'user') ?? records[0]
      if (typeof item?.installPath !== 'string' || !isAbsolute(item.installPath)) return 'invalid_installation'
      status.targetPath = item.installPath
      recorded = item.version
    } else {
      if (!await safeConfigParent(this.claudeConfigDir, 'plugins', 'cache', plugin, plugin)) {
        return 'unsafe_link'
      }
      const version = await cachedVersion(cache, sourceVersion)
      status.targetPath = join(cache, version)
      if (!await entry(status.targetPath)) return 'missing'
      recorded = version
    }
    status.installedVersion = await manifestVersion(join(status.targetPath, HOST_REGISTRY['claude-code'].installEntry))
    if (!status.installedVersion) return 'invalid_manifest'
    if (recorded && recorded !== status.installedVersion) {
      // An in-place Rail upgrade can advance the local marketplace before Claude's index.
      if (status.targetPath !== this.hosts || typeof recorded !== 'string' ||
        !versionPattern.test(recorded)) return 'invalid_installation'
      status.installedVersion = recorded
    }
    // The MCP entry resolves the sibling core package from its real installation.
    const missing = await firstMissingFile(await realpath(status.targetPath), claudeFiles)
    if (missing) {
      status.missingFile = missing
      return 'missing_files'
    }
    return compareVersions(status.installedVersion, sourceVersion) >= 0 ? 'ready' : 'version_mismatch'
  }

  private async syncClaude(status: HostPluginStatus, version: string, update: boolean): Promise<Reason> {
    const binary = this.options.claudeBinaryPath
    if (!isExecutableFile(binary)) return 'claude_unavailable'
    const root = join(this.claudeConfigDir, 'plugins')
    const marketplace = '.claude-plugin/marketplace.json'
    const missing = await firstMissingFile(this.hosts, [
      ...claudeFiles, marketplace, 'claude-code/hooks.json', 'claude-code/hook.mjs'
    ])
    if (missing) {
      status.missingFile = missing
      return 'missing_files'
    }
    const source = JSON.parse(await readFile(join(this.hosts, marketplace), 'utf8'))
    if (source?.name !== plugin || !Array.isArray(source.plugins) ||
      !source.plugins.some((p: { name?: string; source?: string }) =>
        p?.name === plugin && p.source === './')) return 'invalid_manifest'

    // Claude owns both registries. Never replace a different marketplace or edit
    // a project's installation, even if the plugin name and version match.
    const registry = join(root, 'known_marketplaces.json')
    const info = await entry(registry)
    if (info && !info.isFile()) return 'unsafe_link'
    const known = info ? JSON.parse(await readFile(registry, 'utf8')) : {}
    if (!known || typeof known !== 'object' || Array.isArray(known)) return 'invalid_installation'
    const existing = known[plugin]
    if (existing !== undefined && (existing?.source?.source !== 'directory' ||
      existing.source.path !== this.hosts || (existing.installLocation && existing.installLocation !== this.hosts))) {
      return 'marketplace_conflict'
    }
    if (!await safeConfigParent(this.claudeConfigDir, 'plugins', 'cache', plugin, plugin) ||
      !await safeConfigParent(this.claudeConfigDir, 'plugins', 'marketplaces', plugin)) return 'unsafe_link'
    const record = join(root, 'installed_plugins.json')
    const index = await entry(record)
    if (index && !index.isFile()) return 'invalid_installation'
    const data = index ? JSON.parse(await readFile(record, 'utf8')) : { version: 2, plugins: {} }
    if (data?.version !== 2 || !data.plugins || typeof data.plugins !== 'object' ||
      Array.isArray(data.plugins)) return 'invalid_installation'
    const key = `${plugin}@${plugin}`
    const records = data.plugins[key] ?? []
    if (!Array.isArray(records) || records.length !== (update ? 1 : 0)) return 'invalid_installation'
    if (update && (!existing || !status.installedVersion || records[0]?.scope !== 'user' ||
      records[0].version !== status.installedVersion ||
      records[0].installPath !== status.targetPath ||
      (status.targetPath !== this.hosts && status.targetPath !== join(root, 'cache', plugin, plugin, status.installedVersion)))) {
      return 'marketplace_conflict'
    }
    const args = ['plugin', update ? 'update' : 'install', key, '--scope', 'user']
    const run = promisify(execFile)
    const options = {
      cwd: this.hosts, timeout: 60_000,
      env: { ...process.env, HOME: this.home, CLAUDE_CONFIG_DIR: this.claudeConfigDir }
    }
    try {
      if (!existing) await run(binary, ['plugin', 'marketplace', 'add', this.hosts], options)
      await run(binary, args, options)
    } catch {
      return 'install_failed'
    }
    // A zero exit alone does not prove an installation was recorded or is usable.
    if (!await safeConfigParent(this.claudeConfigDir, 'plugins') ||
      !(await entry(record))?.isFile()) {
      return 'install_failed'
    }
    const written = JSON.parse(await readFile(record, 'utf8'))?.plugins?.[key]
    if (!Array.isArray(written) || !written.some(item =>
      item?.scope === 'user' && item.version === version)) return 'install_failed'
    const result = await this.checkClaude(status, version)
    return result === 'missing' ? 'install_failed' : result
  }

  private readonly checks: Record<OrchestratorHost, Check> = {
    antigravity: async (status, sync, version) => {
      const parts = ['.gemini', 'config', 'plugins']
      const target = join(this.home, ...parts, plugin)
      status.targetPath = target
      if (!await safeParent(this.home, ...parts)) return 'unsafe_link'
      const current = await entry(target)
      // A real directory is a standard installation too; inspect it read-only and
      // never overwrite it during sync. Only missing targets and symlinks are managed.
      if (current && !current.isSymbolicLink() && !current.isDirectory()) return 'wrong_target'
      status.symlinkCount = current?.isSymbolicLink() ? 1 : 0
      if (!current && !sync) return 'missing'
      const required = ['mcp-server.mjs', '../core/dist/index.js', '../ui/dist/index.html']
      const existingActual = current ? await realpath(target).catch(() => null) : null
      const existingVersion = existingActual
        ? await manifestVersion(join(existingActual, HOST_REGISTRY.antigravity.installEntry))
        : null
      // Never replace a complete installation that is at least as new as the bundle.
      if (existingActual && existingVersion && status.sourceVersion &&
        compareVersions(existingVersion, status.sourceVersion) > 0) {
        status.installedVersion = existingVersion
        const missing = await firstMissingFile(existingActual, required)
        if (missing) {
          status.missingFile = missing
          return 'missing_files'
        }
        return 'ready'
      }
      if (await firstMissingFile(this.hosts, required)) return 'missing_files'
      const source = await realpath(this.hosts)
      if (sync && !current) {
        await mkdir(dirname(target), { recursive: true })
        await symlink(source, target, 'dir')
        status.symlinkCount = 1
      } else if (sync && current?.isSymbolicLink() &&
        existingActual !== source && !(existingVersion && status.sourceVersion &&
          compareVersions(existingVersion, status.sourceVersion) === 0)) {
        await mkdir(dirname(target), { recursive: true })
        const temp = await mkdtemp(join(dirname(target), '.link-'))
        try {
          await symlink(source, join(temp, plugin), 'dir')
          await rename(join(temp, plugin), target)
        } finally {
          await rm(temp, { recursive: true, force: true })
        }
        status.symlinkCount = 1
      }
      const actual = await realpath(target).catch(() => null)
      if (!actual) return 'wrong_target'
      status.installedVersion = await manifestVersion(join(actual, HOST_REGISTRY.antigravity.installEntry))
      if (!status.installedVersion) return 'invalid_manifest'
      if (compareVersions(status.installedVersion, version) < 0) return 'version_mismatch'
      // A valid dev checkout symlink or a different standard install directory is
      // complete by version and content, not by matching the packaged app path.
      const missing = await firstMissingFile(actual, required)
      if (missing) {
        status.missingFile = missing
        return 'missing_files'
      }
      return 'ready'
    },

    'claude-code': async (status, sync, version) => {
      const result = await this.checkClaude(status, version)
      if (!sync || (result !== 'missing' && result !== 'version_mismatch')) return result
      return this.syncClaude(status, version, result === 'version_mismatch')
    },

    codex: async (status, sync, version) => {
      const source = status.targetPath
      const parts = ['.codex', 'plugins', 'cache', 'workstream-local']
      const cacheParent = join(this.home, ...parts)
      const cache = join(cacheParent, plugin)
      status.targetPath = join(cache, version)
      if (!await safeParent(this.home, ...parts)) return 'unsafe_link'
      const cacheInfo = await entry(cache)
      if (cacheInfo && !cacheInfo.isDirectory() && !cacheInfo.isSymbolicLink()) return 'wrong_target'
      let probeCache = cache
      if (cacheInfo?.isSymbolicLink()) {
        // A cache root symlink can be a valid local checkout for read-only status,
        // but Rail must never replace a linked cache root during sync.
        if (sync) {
          status.symlinkCount = 1
          return 'unsafe_link'
        }
        const actualCache = await realpath(cache).catch(() => null)
        if (!actualCache) return 'unsafe_link'
        status.updateMode = 'manual'
        probeCache = actualCache
      }
      const existing = await cachedVersion(probeCache, version)
      const keepNewer = !!existing && compareVersions(existing, version) > 0
      const selected = sync && !keepNewer ? version : existing
      const target = join(probeCache, selected)
      status.targetPath = join(cache, selected)
      const targetInfo = await entry(target)
      let probePath = target
      if (targetInfo?.isSymbolicLink()) {
        // The version root itself can also be a symlink to a complete package.
        if (sync) {
          status.symlinkCount = 1
          return 'unsafe_link'
        }
        const actual = await realpath(target).catch(() => null)
        if (!actual) return 'unsafe_link'
        status.updateMode = 'manual'
        probePath = actual
      }
      const nestedLinks = await countLinks(probePath)
      if (nestedLinks) {
        status.symlinkCount = nestedLinks
        return 'unsafe_link'
      }
      if (sync && !keepNewer) {
        status.symlinkCount = await countLinks(source)
        if (status.symlinkCount) return 'unsafe_link'
        const result = await refreshCache(source, target, version)
        if (result !== 'ready') return result
      }
      if (!await entry(probePath)) return 'missing'
      status.installedVersion = await manifestVersion(join(probePath, 'plugin.json'))
      if (!status.installedVersion) return 'invalid_manifest'
      const result = await checkCodexPackage(probePath, status.installedVersion)
      if (result !== 'ready') return result
      return compareVersions(status.installedVersion, version) >= 0 ? 'ready' : 'version_mismatch'
    },

    'grok-bot': async (status, _sync, version) => {
      const root = status.targetPath
      const runtime = join(root, 'runtime')
      status.targetPath = runtime
      if (!await entry(runtime)) return 'missing'
      status.symlinkCount = await countLinks(root)
      if (status.symlinkCount) return 'unsafe_link'
      status.installedVersion = await manifestVersion(join(runtime, 'package.json'))
      if (!status.installedVersion) return 'invalid_manifest'
      if (await firstMissingFile(root, runtimeFiles)) return 'missing_files'
      if (compareVersions(status.installedVersion, version) < 0) return 'version_mismatch'
      const nodeBinaryPath = await findNode(this.options.nodeBinaryPath)
      if (!nodeBinaryPath) return 'node_unavailable'
      const connectorJson = buildGrokBotConnectorConfig({ nodeBinaryPath, serverEntryPath: join(root, server) })
      const skillPath = join(root, skill)
      status.setup = { connectorJson, skillPath, setupPrompt: buildGrokBotSetupPrompt({ connectorJson, skillPath }) }
      return 'ready'
    }
  }
}
