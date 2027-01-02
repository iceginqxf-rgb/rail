import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { discoverHostProjectRegistries, isDisallowedWorkspaceRoot, isTemporaryWorkspacePath } from '@rail/core/data-dir'
import {
  DEFAULT_STREAM_ID,
  DEFAULT_STREAM_NAME,
  WORKSTREAMS_FILE,
  copyWorkspaceDataForBackup,
  createBackupDir,
  detectWorkspaceRepos,
  gitHubRemoteForCheckout,
  isGitCheckoutDirectory,
  manifestPathFor,
  readWorkspaceManifest,
  streamDirFor,
  workspaceDataDir
} from '@rail/core/workstreams'
import { migrateWorkspaceToMultiStream } from '@rail/core/migration'
import { WorkstreamStore } from '@rail/core/storage'
import { isStandardStatus } from '@rail/core/task-status'
import type { WorkspaceManifest, WorkspaceRepo } from '@rail/core/types'
import { normalizeStatusKey } from '../shared/helpers'
import {
  DEFAULT_WORKSPACE_ICON,
  DEFAULT_WORKSTREAM_ICON,
  isIconColor,
  isIconId,
  normalizeIconId
} from '../shared/icon-kit'
import {
  aggregateWorkspaceGithubRepos,
  buildWorkspaceTree,
  duplicateWorkstreamNameError,
  findWorkspaceRepoEntryIndex,
  isDuplicateWorkstreamName,
  isValidWorkstreamName,
  listAdoptableWorkstreams,
  markFoundWorkstreams,
  normalizeWorkspace,
  normalizeWorkspaceRepo,
  repoCountKind,
  sortWorkspaces,
  upsertWorkspaceRepoEntry,
  workspaceRepoNameWithOwner,
  type WorkspaceTreeEntry
} from '../shared/workspace-model'
import type {
  AddWorkspaceRepoInput,
  FoundWorkstream,
  OneStepCreateWorkspaceInput,
  OneStepCreateWorkspaceResult,
  RailWorkspace,
  WorkspaceIdentityPatch,
  WorkspaceInspection,
  WorkspaceRepoRef,
  WorkspaceWorkstream
} from '../shared/types'
import type { RailDatabase } from './db'

const WORKSPACE_CACHE_PREFIX = 'workspaceMeta:'
const WORKSPACE_IDENTITY_PREFIX = 'workspaceIdentity:'
const WORKSTREAM_IDENTITY_PREFIX = 'workstreamIdentity:'
const HIDDEN_WORKSPACE_PREFIX = 'hiddenWorkspace:'
const SHOWN_WORKSTREAMS_PREFIX = 'workspaceShownWorkstreams:'

interface CachedWorkspace extends RailWorkspace {}

interface RawRegistryRecord {
  workspaceRoot?: unknown
  title?: unknown
}

function atomicWriteJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8')
  renameSync(tmp, file)
}

function readJsonFile(file: string): unknown | null {
  try {
    if (!existsSync(file) || !lstatSync(file).isFile()) return null
    return JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

function readJsonObject(file: string): Record<string, unknown> | null {
  const parsed = readJsonFile(file)
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null
}

function registryRecords(parsed: unknown): unknown[] | null {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object') {
    const projects = (parsed as { projects?: unknown }).projects
    if (Array.isArray(projects)) return projects
  }
  return null
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseIdentityToken(value: unknown): { icon?: string; color?: string } {
  const raw = stringValue(value)
  if (!raw) return {}
  if (raw.includes(':')) {
    const [icon, color] = raw.split(':')
    return { icon: stringValue(icon), color: stringValue(color) }
  }
  return { icon: raw }
}

function normalizeRepoList(raw: unknown): WorkspaceRepoRef[] {
  if (!Array.isArray(raw)) return []
  const out: WorkspaceRepoRef[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const id = stringValue(record.id)
    const repoPath = stringValue(record.path)
    const githubRaw = record.github && typeof record.github === 'object' && !Array.isArray(record.github)
      ? record.github as Record<string, unknown>
      : null
    const owner = githubRaw ? stringValue(githubRaw.owner) : undefined
    const repo = githubRaw ? stringValue(githubRaw.repo) : undefined
    const github = owner && repo
      ? { ...githubRaw, owner, repo }
      : undefined
    if (!id || (!repoPath && !github)) continue
    const name = stringValue(record.name) ?? repo
    if (!name) continue
    out.push({
      id,
      name,
      ...(repoPath ? { path: repoPath } : {}),
      ...(github ? { github: github as WorkspaceRepoRef['github'] } : {})
    })
  }
  return out
}

function stripAutoDetectedChildGithub(repo: WorkspaceRepoRef): WorkspaceRepoRef | null {
  if (repo.path === '.') return repo
  return normalizeWorkspaceRepo({
    id: repo.id,
    name: repo.name,
    ...(repo.path ? { path: repo.path } : {})
  })
}

function slugify(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || 'repo'
}

function uniqueId(base: string, used: Set<string>): string {
  let id = slugify(base)
  for (let n = 2; used.has(id); n += 1) id = `${slugify(base)}-${n}`
  used.add(id)
  return id
}

function readStateJson(file: string): Record<string, unknown> | null {
  return readJsonObject(file)
}

/** Distinguishes an absent state file from an unreadable or corrupted one before writing. */
function readStateJsonForWrite(file: string): Record<string, unknown> | null {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`Cannot update workstream: state.json is unreadable (${error instanceof Error ? error.message : String(error)})`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Cannot update workstream: state.json is corrupt (${error instanceof Error ? error.message : String(error)})`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Cannot update workstream: state.json is corrupt (expected a JSON object)')
  }
  return parsed as Record<string, unknown>
}

function isLegacyTaskSourceState(state: Record<string, unknown> | null): boolean {
  if (!state) return false
  if (state.taskSource === 'github_project') return true
  if (state.taskSource === 'native') return false
  const githubProject = state.githubProject
  return Boolean(
    githubProject &&
    typeof githubProject === 'object' &&
    !Array.isArray(githubProject) &&
    (githubProject as { enabled?: unknown }).enabled === true
  )
}

function normalizeLegacyBoardStatus(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  if (isStandardStatus(lower)) return lower
  const mapped = normalizeStatusKey(raw)
  if (isStandardStatus(mapped)) return mapped
  return null
}

function normalizeLegacyTaskStage(stage: unknown, status: unknown): string | null {
  if (typeof stage !== 'string') return null
  const raw = stage.trim()
  if (!raw) return null
  const mapped = normalizeLegacyBoardStatus(raw)
  if (mapped) return mapped
  if (raw.startsWith('gh:')) return normalizeLegacyBoardStatus(status) ?? 'todo'
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(raw) ? raw : null
}

function normalizeLegacyTaskRecord(
  raw: Record<string, unknown>,
  stateLegacy: boolean
): Record<string, unknown> | null {
  const legacy = raw.taskSource === 'github_project' ||
    (stateLegacy && raw.taskSource !== 'native')
  if (!legacy) return null
  const next: Record<string, unknown> = { ...raw, taskSource: 'native' }
  delete next.projectItemId
  delete next.githubStatusPending
  delete next.githubStatusOptionId
  delete next.githubStatusRestore
  delete next.githubAutoDone
  delete next.githubStatusInferred

  const status = typeof next.status === 'string' && isStandardStatus(next.status)
    ? next.status
    : null
  const stage = normalizeLegacyTaskStage(next.stage, next.status)
  next.stage = stage
  if (!status) {
    next.status = (stage && isStandardStatus(stage) ? stage : 'todo')
  }

  if (next.githubIssue && typeof next.githubIssue === 'object' && !Array.isArray(next.githubIssue)) {
    const issue = { ...(next.githubIssue as Record<string, unknown>) }
    delete issue.projectItemId
    delete issue.lastSyncedAt
    delete issue.nodeId
    next.githubIssue = {
      owner: String(issue.owner ?? ''),
      repo: String(issue.repo ?? ''),
      number: Number(issue.number ?? 0),
      url: String(issue.url ?? '')
    }
  }
  if (!Array.isArray(next.links)) next.links = []
  return next
}

function statePathForStream(root: string, streamId: string): string {
  if (existsSync(manifestPathFor(root))) return join(streamDirFor(root, streamId), 'state.json')
  return join(workspaceDataDir(root), 'state.json')
}

function countStreamStats(streamDir: string): {
  totalTasks: number
  completedTasks: number
  incompleteTasks: number
  runningWorkers: number
} {
  let totalTasks = 0
  let completedTasks = 0
  let incompleteTasks = 0
  try {
    const tasksDir = join(streamDir, 'tasks')
    for (const entry of readdirSync(tasksDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const task = readJsonObject(join(tasksDir, entry.name, 'task.json'))
      if (!task) continue
      totalTasks += 1
      const status = typeof task.status === 'string' ? task.status : ''
      if (status === 'done') completedTasks += 1
      else if (status !== 'canceled') incompleteTasks += 1
    }
  } catch {
    // An absent tasks directory means zero tasks.
  }
  let runningWorkers = 0
  try {
    const runsDir = join(streamDir, 'runs')
    for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const meta = readJsonObject(join(runsDir, entry.name, 'meta.json'))
      if (meta?.status === 'running' || meta?.status === 'pending') runningWorkers += 1
    }
  } catch {
    // No runs directory.
  }
  return { totalTasks, completedTasks, incompleteTasks, runningWorkers }
}

export interface WorkspaceManagerOptions {
  homeDir?: string
  registryDirs?: string[]
  now?: () => string
}

export class WorkspaceManager {
  private readonly homeDir: string
  private readonly explicitRegistryDirs?: string[]
  private readonly now: () => string
  private readonly layoutListeners = new Set<(root: string) => void>()

  constructor(private readonly db: RailDatabase, options: WorkspaceManagerOptions = {}) {
    this.homeDir = options.homeDir ?? homedir()
    this.explicitRegistryDirs = options.registryDirs
    this.now = options.now ?? (() => new Date().toISOString())
  }

  onWorkspaceLayoutChanged(listener: (root: string) => void): () => void {
    this.layoutListeners.add(listener)
    return () => {
      this.layoutListeners.delete(listener)
    }
  }

  private notifyWorkspaceLayoutChanged(root: string): void {
    for (const listener of this.layoutListeners) {
      try {
        listener(root)
      } catch {
        // A stale consumer must not block a workspace mutation.
      }
    }
  }

  private allowsTemporaryFixtures(): boolean {
    return process.env.WORKSTREAM_TEST_ALLOW_TEMPORARY_PROJECTS === '1'
  }

  private isHiddenTemporaryRoot(root: string): boolean {
    return !this.allowsTemporaryFixtures() && isTemporaryWorkspacePath(root)
  }

  private registryFiles(): string[] {
    if (this.explicitRegistryDirs) {
      return this.explicitRegistryDirs.flatMap((dir) => {
        const file = join(dir, 'projects.json')
        if (existsSync(file)) return [file]
        if (dir.endsWith('.json') && existsSync(dir)) return [dir]
        return []
      })
    }
    return discoverHostProjectRegistries(this.homeDir)
  }

  private registryRoots(): Map<string, string | undefined> {
    const roots = new Map<string, string | undefined>()
    for (const file of this.registryFiles()) {
      const list = registryRecords(readJsonFile(file)) ?? []
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const record = item as RawRegistryRecord
        const root = stringValue(record.workspaceRoot)
        if (!root || !isAbsolute(root)) continue
        roots.set(resolve(root), stringValue(record.title))
      }
    }
    return roots
  }

  private rewriteRegistryRoots(oldRoot: string, replacement: string): void {
    for (const file of this.registryFiles()) {
      const parsed = readJsonFile(file)
      const list = registryRecords(parsed)
      if (!list) continue
      let changed = false
      for (const record of list) {
        if (!record || typeof record !== 'object') continue
        const raw = (record as RawRegistryRecord).workspaceRoot
        const root = stringValue(raw)
        if (!root || !isAbsolute(root) || resolve(root) !== oldRoot) continue
        ;(record as { workspaceRoot: string }).workspaceRoot = replacement
        changed = true
      }
      if (changed) atomicWriteJson(file, parsed)
    }
  }

  private hidden(root: string): boolean {
    return this.db.getSetting(HIDDEN_WORKSPACE_PREFIX + root, '') === '1'
  }

  private setHidden(root: string, hidden: boolean): void {
    if (hidden) this.db.setSetting(HIDDEN_WORKSPACE_PREFIX + root, '1')
    else this.db.deleteSetting(HIDDEN_WORKSPACE_PREFIX + root)
  }

  private readShownWorkstreamIds(root: string): string[] | null {
    const raw = this.db.getSetting(SHOWN_WORKSTREAMS_PREFIX + root, '')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return null
      const ids: string[] = []
      for (const value of parsed) {
        if (typeof value !== 'string') continue
        const id = value.trim()
        if (id && !ids.includes(id)) ids.push(id)
      }
      return ids
    } catch {
      return null
    }
  }

  private writeShownWorkstreamIds(root: string, ids: string[]): void {
    const unique: string[] = []
    for (const id of ids) {
      if (typeof id === 'string' && id && !unique.includes(id)) unique.push(id)
    }
    this.db.setSetting(SHOWN_WORKSTREAMS_PREFIX + root, JSON.stringify(unique))
  }

  private shownIdsForStreams(
    root: string,
    streams: ReadonlyArray<{ id: string; archived?: boolean }>,
    activeId: string | null | undefined
  ): Set<string> {
    const stored = this.readShownWorkstreamIds(root)
    if (stored === null) {
      return new Set(streams
        .filter((stream) => stream.archived !== true || stream.id === activeId)
        .map((stream) => stream.id))
    }
    const available = new Set(streams.map((stream) => stream.id))
    return new Set(stored.filter((id) => available.has(id)))
  }

  private readCachedWorkspace(root: string): RailWorkspace | null {
    const raw = this.db.getSetting(WORKSPACE_CACHE_PREFIX + root, '')
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as Partial<RailWorkspace>
      if (!parsed || typeof parsed !== 'object') return null
      return normalizeWorkspace({
        root,
        name: parsed.name,
        icon: parsed.icon,
        color: parsed.color,
        repos: parsed.repos,
        githubRepos: parsed.githubRepos,
        workstreams: parsed.workstreams,
        activeWorkstreamId: parsed.activeWorkstreamId,
        missing: parsed.missing,
        legacy: parsed.legacy,
        initialized: parsed.initialized
      })
    } catch {
      return null
    }
  }

  private writeCachedWorkspace(workspace: RailWorkspace): void {
    const cache = { ...workspace, missing: false }
    this.db.setSetting(WORKSPACE_CACHE_PREFIX + workspace.root, JSON.stringify(cache))
    this.db.setSetting(
      WORKSPACE_IDENTITY_PREFIX + workspace.root,
      JSON.stringify({ icon: workspace.icon, color: workspace.color })
    )
  }

  private readCachedWorkstreamIdentity(root: string, streamId: string): { icon?: string; color?: string } {
    const raw = this.db.getSetting(WORKSTREAM_IDENTITY_PREFIX + root + ':' + streamId, '')
    if (!raw) return {}
    try {
      const parsed = JSON.parse(raw) as { icon?: unknown; color?: unknown }
      return {
        ...(isIconId('workstream', parsed.icon) ? { icon: parsed.icon } : {}),
        ...(isIconColor(parsed.color) ? { color: parsed.color } : {})
      }
    } catch {
      return {}
    }
  }

  private writeCachedWorkstreamIdentity(root: string, streamId: string, identity: { icon: string; color: string }): void {
    this.db.setSetting(
      WORKSTREAM_IDENTITY_PREFIX + root + ':' + streamId,
      JSON.stringify(identity)
    )
  }

  private readRawManifest(root: string): Record<string, unknown> | null {
    const file = manifestPathFor(root)
    if (!existsSync(file)) return null
    return readJsonObject(file)
  }

  private writeManifestObject(root: string, manifest: Record<string, unknown>): void {
    const next: Record<string, unknown> = {
      ...manifest,
      schemaVersion: 2,
      repos: manifest.repos ?? [],
      activeWorkstreamId: manifest.activeWorkstreamId ?? '',
      streams: manifest.streams ?? []
    }
    if (!next.name) delete next.name
    if (!next.icon) delete next.icon
    if (!next.color) delete next.color
    atomicWriteJson(manifestPathFor(root), next)
  }

  private updateManifest(root: string, patch: (raw: Record<string, unknown>, manifest: WorkspaceManifest) => void): WorkspaceManifest {
    const manifest = this.ensureManifest(root)
    const raw = this.readRawManifest(root) ?? {
      schemaVersion: 2,
      ...(manifest.name ? { name: manifest.name } : {}),
      ...(manifest.icon ? { icon: manifest.icon } : {}),
      ...(manifest.color ? { color: manifest.color } : {}),
      repos: manifest.repos,
      activeWorkstreamId: manifest.activeWorkstreamId,
      streams: manifest.streams
    }
    patch(raw, manifest)
    const nextManifest: WorkspaceManifest = {
      schemaVersion: 2,
      ...(stringValue(raw.name) ? { name: stringValue(raw.name) } : {}),
      ...(stringValue(raw.icon) ? { icon: stringValue(raw.icon) } : {}),
      ...(stringValue(raw.color) ? { color: stringValue(raw.color) } : {}),
      repos: normalizeRepoList(raw.repos) as WorkspaceRepo[],
      activeWorkstreamId: stringValue(raw.activeWorkstreamId) ??
        (Array.isArray(raw.streams)
          ? stringValue((raw.streams.find((s) => s && typeof s === 'object' && !(s as { archived?: boolean }).archived) as { id?: unknown } | undefined)?.id)
          : undefined) ??
        manifest.activeWorkstreamId,
      streams: Array.isArray(raw.streams)
        ? raw.streams.filter((stream): stream is WorkspaceManifest['streams'][number] =>
            Boolean(stream && typeof stream === 'object' && stringValue((stream as { id?: unknown }).id) && stringValue((stream as { name?: unknown }).name)))
        : manifest.streams
    }
    this.writeManifestObject(root, raw)
    return nextManifest
  }

  /**
   * Normalize legacy GitHub Project task records inside an existing multi-stream
   * workspace. Layout upgrade and task-source normalization are separate: a
   * workspace can already have `workstreams.json` while one or more streams still
   * contain `github_project` tasks whose source would otherwise be hidden.
   */
  private ensureStreamTaskSourcesNative(root: string, manifest: WorkspaceManifest): boolean {
    const updates = new Map<string, unknown>()
    for (const stream of manifest.streams) {
      const streamDir = streamDirFor(root, stream.id)
      const stateFile = join(streamDir, 'state.json')
      const state = readJsonObject(stateFile)
      const stateLegacy = isLegacyTaskSourceState(state)
      if (state && stateLegacy) {
        const nextState: Record<string, unknown> = {
          ...state,
          taskSource: 'native',
          workspaceRoot: root,
          workstreamDir: streamDir
        }
        delete nextState.githubProject
        delete nextState.rail
        updates.set(stateFile, nextState)
      }

      const tasksDir = join(streamDir, 'tasks')
      if (existsSync(tasksDir)) {
        for (const entry of readdirSync(tasksDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const taskFile = join(tasksDir, entry.name, 'task.json')
          const task = readJsonObject(taskFile)
          if (!task) continue
          const normalized = normalizeLegacyTaskRecord(task, stateLegacy)
          if (normalized) updates.set(taskFile, normalized)
        }
      }

      const runsDir = join(streamDir, 'runs')
      if (existsSync(runsDir)) {
        for (const entry of readdirSync(runsDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const metaFile = join(runsDir, entry.name, 'meta.json')
          const meta = readJsonObject(metaFile)
          if (!meta) continue
          if (meta.taskSource === 'github_project' || (stateLegacy && meta.taskSource !== 'native')) {
            updates.set(metaFile, { ...meta, taskSource: 'native' })
          }
        }
      }
    }
    if (updates.size === 0) return false
    const backupDir = createBackupDir(root, 'pre-v2-task-source')
    copyWorkspaceDataForBackup(root, backupDir)
    for (const [file, value] of updates) atomicWriteJson(file, value)
    return true
  }

  /**
   * Upgrade a legacy flat workspace using Core's complete single-source migration.
   * Existing multi-stream workspaces skip layout migration but still normalize
   * legacy task-source records safely before reads.
   */
  ensureLegacyLayoutMigrated(rootInput: string, fallbackName?: string): WorkspaceManifest | null {
    const root = resolve(rootInput)
    const existing = readWorkspaceManifest(root)
    if (existing) {
      this.ensureStreamTaskSourcesNative(root, existing)
      return existing
    }
    const flatState = readStateJsonForWrite(join(workspaceDataDir(root), 'state.json'))
    if (!flatState || flatState.initialized === false) return null
    const result = migrateWorkspaceToMultiStream(root, {
      streamName: stringValue(flatState.title) ?? fallbackName ?? basename(root)
    })
    this.notifyWorkspaceLayoutChanged(root)
    return result.manifest
  }

  private ensureManifest(root: string, fallbackName?: string): WorkspaceManifest {
    const migrated = this.ensureLegacyLayoutMigrated(root, fallbackName)
    if (migrated) return migrated
    throw new Error('Workspace is not initialized')
  }

  private workspaceShownInDesktop(root: string): boolean {
    return !this.hidden(root) && this.collectRoots().has(resolve(root))
  }

  /**
   * Shared shown-workstream calculation for one-step creation and direct adoption.
   * A workspace that is not currently listed starts empty, so first-time adoption
   * never exposes unrelated streams that were not explicitly claimed.
   */
  private nextShownWorkstreamIds(
    root: string,
    streams: ReadonlyArray<{ id: string; archived?: boolean }>,
    activeId: string | null | undefined,
    options: { isShown: boolean; claimIds?: readonly string[]; createdId?: string | null }
  ): string[] {
    const next: string[] = []
    const add = (id: string | null | undefined): void => {
      if (!id || next.includes(id)) return
      if (!streams.some((stream) => stream.id === id)) return
      next.push(id)
    }
    if (options.isShown) {
      const stored = this.readShownWorkstreamIds(root)
      const base = stored === null
        ? new Set(streams
            .filter((stream) => stream.archived !== true || stream.id === activeId)
            .map((stream) => stream.id))
        : new Set(stored)
      for (const stream of streams) {
        if (base.has(stream.id)) add(stream.id)
      }
    }
    for (const id of options.claimIds ?? []) add(id)
    add(options.createdId)
    if (!options.isShown && next.length === 0) {
      for (const stream of streams) {
        if (stream.archived !== true || stream.id === activeId) add(stream.id)
      }
    }
    return next
  }

  private loadWorkspace(rootInput: string, hint: { name?: string; fromLocalList?: boolean; registered?: boolean } = {}): RailWorkspace | null {
    const root = resolve(rootInput)
    if (this.isHiddenTemporaryRoot(root) && !hint.fromLocalList) return null
    const missing = !existsSync(root) || !statSync(root).isDirectory()
    const cache = this.readCachedWorkspace(root)
    if (missing) {
      if (cache) return { ...cache, root, missing: true }
      if (!hint.fromLocalList && !hint.registered) return null
      return normalizeWorkspace({
        root,
        name: hint.name ?? basename(root),
        missing: true,
        initialized: true
      })
    }
    if (isDisallowedWorkspaceRoot(root)) return null

    const manifest = readWorkspaceManifest(root)
    if (!manifest) {
      const stateFile = join(workspaceDataDir(root), 'state.json')
      const state = readStateJson(stateFile)
      if (!state || state.initialized === false) {
        // An unintialized legacy checkout / old remote board remnant is not a workspace.
        return null
      }
      const identity = parseIdentityToken(state.icon)
      const cacheIdentity = cache?.icon || cache?.color ? cache : null
      const streamId = state.workstreamId === DEFAULT_STREAM_ID || !state.workstreamId ? DEFAULT_STREAM_ID : String(state.workstreamId)
      const cachedStream = cachedWorkstreamIdentityFromCache(cache, streamId)
      const identityCache = this.readCachedWorkstreamIdentity(root, streamId)
      const streamIcon = normalizeIconId('workstream', identity.icon ?? cachedStream?.icon ?? identityCache.icon)
      const streamColor = isIconColor(state.color) ? state.color : isIconColor(cachedStream?.color) ? cachedStream.color : isIconColor(identityCache.color) ? identityCache.color : ''
      const streamName = stringValue(state.title) ?? hint.name ?? basename(root)
      const stats = countStreamStats(workspaceDataDir(root))
      const workspaceIcon = normalizeIconId('workspace', cacheIdentity?.icon ?? identity.icon)
      const workspaceColor = isIconColor(cacheIdentity?.color) ? cacheIdentity.color : isIconColor(state.color) ? state.color : ''
      const workstream: WorkspaceWorkstream = {
        id: streamId,
        name: streamName,
        ...(stringValue(state.description) ? { description: stringValue(state.description) } : {}),
        icon: streamIcon,
        color: streamColor,
        host: stringValue(state.orchestratorHost) ?? null,
        active: true,
        ...stats,
        createdAt: stringValue(state.createdAt) ?? this.now(),
        updatedAt: stringValue(state.updatedAt) ?? this.now()
      }
      const repos = detectWorkspaceRepos(root).map((repo) => normalizeWorkspaceRepo({
        id: repo.id,
        name: repo.name,
        path: repo.path,
        ...(repo.github ? { github: repo.github } : {})
      })).filter((repo): repo is WorkspaceRepoRef => Boolean(repo))
      const workspace = normalizeWorkspace({
        root,
        name: streamName,
        icon: workspaceIcon,
        color: workspaceColor,
        repos,
        githubRepos: repos.map(workspaceRepoNameWithOwner).filter((v): v is string => Boolean(v)),
        workstreams: [workstream],
        activeWorkstreamId: streamId,
        legacy: true,
        initialized: true
      })!
      this.writeCachedWorkspace(workspace)
      return workspace
    }

    const rawManifest = this.readRawManifest(root) ?? {}
    const tokenIdentity = parseIdentityToken(rawManifest.icon)
    const manifestIcon = tokenIdentity.icon ?? manifest.icon ?? undefined
    const cachedActive = cachedWorkstreamIdentityFromCache(cache, manifest.activeWorkstreamId)
    const workspaceIcon = normalizeIconId(
      'workspace',
      manifestIcon ??
        (cache?.icon && !cache.legacy ? cache.icon : undefined) ??
        rawManifest.icon
    )
    const workspaceColorCandidate = stringValue(rawManifest.color) ?? tokenIdentity.color ?? (cache?.legacy ? undefined : cache?.color)
    const workspaceColor = isIconColor(workspaceColorCandidate) ? workspaceColorCandidate : ''
    const activeState = readStateJson(join(streamDirFor(root, manifest.activeWorkstreamId), 'state.json'))
    const workspaceName = manifest.name ??
      stringValue(activeState?.title) ??
      cachedActive?.name ??
      cache?.name ??
      hint.name ??
      basename(root)

    const streams = manifest.streams.length > 0
      ? manifest.streams
      : [{
          id: DEFAULT_STREAM_ID,
          name: workspaceName || DEFAULT_STREAM_NAME,
          createdAt: this.now(),
          updatedAt: this.now()
        }]
    const shownIds = this.shownIdsForStreams(root, streams, manifest.activeWorkstreamId)
    const visibleStreams = streams.filter((stream) =>
      shownIds.has(stream.id) && (stream.archived !== true || stream.id === manifest.activeWorkstreamId))
    const desktopActiveId = visibleStreams.some((stream) => stream.id === manifest.activeWorkstreamId)
      ? manifest.activeWorkstreamId
      : visibleStreams[0]?.id ?? null
    const workstreams: WorkspaceWorkstream[] = visibleStreams
      .map((stream) => {
        const streamDir = streamDirFor(root, stream.id)
        const state = readStateJson(join(streamDir, 'state.json'))
        const cacheIdentity = cachedWorkstreamIdentityFromCache(cache, stream.id)
        const storedIdentity = state ? parseIdentityToken(state.icon) : {}
        const persistedCache = this.readCachedWorkstreamIdentity(root, stream.id)
        const stats = countStreamStats(streamDir)
        return {
          id: stream.id,
          name: stream.name,
          ...(stream.description || stringValue(state?.description)
            ? { description: stream.description ?? stringValue(state?.description) }
            : {}),
          icon: normalizeIconId('workstream', storedIdentity.icon ?? cacheIdentity?.icon ?? persistedCache.icon),
          color: isIconColor(state?.color) ? state.color : isIconColor(cacheIdentity?.color) ? cacheIdentity.color : isIconColor(persistedCache.color) ? persistedCache.color : '',
          host: stringValue(state?.orchestratorHost) ?? null,
          active: stream.id === desktopActiveId,
          ...(stream.archived ? { archived: true } : {}),
          ...stats,
          createdAt: stream.createdAt,
          updatedAt: stream.updatedAt
        }
      })
    const repos = normalizeRepoList(rawManifest.repos ?? manifest.repos)
    const workspace = normalizeWorkspace({
      root,
      name: workspaceName,
      icon: workspaceIcon,
      color: workspaceColor,
      repos,
      githubRepos: repos.map(workspaceRepoNameWithOwner).filter((v): v is string => Boolean(v)),
      workstreams,
      activeWorkstreamId: desktopActiveId,
      legacy: false,
      initialized: true
    })!
    if (workstreams.length === 0) {
      workspace.activeWorkstreamId = null
    }
    this.writeCachedWorkspace(workspace)
    return workspace
  }

  private collectRoots(): Map<string, { name?: string; fromLocalList: boolean; registered?: boolean }> {
    const roots = new Map<string, { name?: string; fromLocalList: boolean; registered?: boolean }>()
    for (const [root, name] of this.registryRoots()) {
      const resolved = resolve(root)
      if (!isAbsolute(resolved) || isDisallowedWorkspaceRoot(resolved)) continue
      if (this.isHiddenTemporaryRoot(resolved)) continue
      roots.set(resolved, { name, fromLocalList: false, registered: true })
    }
    for (const project of this.db.listLocalWorkstreamProjects()) {
      const resolved = resolve(project.workspaceRoot)
      if (!isAbsolute(resolved) || isDisallowedWorkspaceRoot(resolved)) continue
      const previous = roots.get(resolved)
      roots.set(resolved, { name: previous?.name ?? project.name, fromLocalList: true, registered: previous?.registered })
    }
    return roots
  }

  listWorkspaces(): RailWorkspace[] {
    const roots = this.collectRoots()
    const workspaces: RailWorkspace[] = []
    const allowTemporary = this.allowsTemporaryFixtures()
    for (const [root, hint] of roots) {
      if (this.hidden(root)) continue
      let workspace: RailWorkspace | null = null
      try {
        workspace = this.loadWorkspace(root, hint)
      } catch {
        // One unreadable workspace must not hide the rest of the sidebar.
        continue
      }
      if (!workspace) continue
      if (allowTemporary) {
        workspaces.push(workspace)
        continue
      }
      const tree = buildWorkspaceTree([workspace as unknown as WorkspaceTreeEntry])
      if (tree.length > 0) workspaces.push(workspace)
    }
    return sortWorkspaces(dedupeWorkspaces(workspaces))
  }

  getWorkspace(rootInput: string): RailWorkspace | null {
    const root = resolve(rootInput)
    const known = this.db.listLocalWorkstreamProjects().find((project) => resolve(project.workspaceRoot) === root)
    const registry = this.registryRoots()
    const registryName = registry.get(root)
    let workspace: RailWorkspace | null = null
    try {
      workspace = this.loadWorkspace(root, {
        name: registryName ?? known?.name,
        fromLocalList: Boolean(known),
        registered: registry.has(root)
      })
    } catch {
      return null
    }
    if (!workspace || this.hidden(root)) return null
    return workspace
  }

  allGithubRepos(): string[] {
    return aggregateWorkspaceGithubRepos(this.listWorkspaces())
  }

  workspaceGithubRepos(root: string, workstreamId?: string | null): string[] {
    void workstreamId
    const workspace = this.getWorkspace(root)
    return workspace ? aggregateWorkspaceGithubRepos([workspace]) : []
  }

  repoAccountLogins(root?: string | null, workstreamId?: string | null): Record<string, string> {
    void workstreamId
    const workspaces = root
      ? [this.getWorkspace(root)].filter((workspace): workspace is RailWorkspace => Boolean(workspace))
      : this.listWorkspaces()
    const enabledLogins = new Set(
      this.db.listAccounts()
        .filter((account) => account.enabled !== false)
        .map((account) => account.login.trim().toLowerCase())
        .filter(Boolean)
    )
    const out: Record<string, string> = {}
    for (const workspace of workspaces) {
      for (const repo of workspace.repos) {
        const full = workspaceRepoNameWithOwner(repo)?.trim().toLowerCase()
        const login = repo.github?.accountLogin?.trim()
        if (full && login && enabledLogins.has(login.toLowerCase()) && !(full in out)) out[full] = login
      }
    }
    return out
  }

  inspectWorkspace(pathInput: string): WorkspaceInspection {
    const root = this.resolveDirectory(pathInput)
    const manifest = readWorkspaceManifest(root)
    const legacyState = manifest ? null : readStateJson(join(workspaceDataDir(root), 'state.json'))
    const legacyInitialized = Boolean(legacyState && legacyState.initialized !== false)
    const initialized = Boolean(manifest) || legacyInitialized
    const legacy = !manifest && legacyInitialized
    const detected = detectWorkspaceRepos(root).map((repo) => normalizeWorkspaceRepo({
      id: repo.id,
      name: repo.name,
      path: repo.path,
      ...(repo.github ? { github: repo.github } : {})
    })).filter((repo): repo is WorkspaceRepoRef => Boolean(repo))
    const newWorkspaceDetected = manifest || legacyInitialized
      ? detected
      : detected.flatMap((repo) => {
          const stripped = stripAutoDetectedChildGithub(repo)
          return stripped ? [stripped] : []
        })
    const manifestRepos = manifest ? normalizeRepoList(this.readRawManifest(root)?.repos ?? manifest.repos) : []
    const visible = this.listWorkspaces().find((workspace) => workspace.root === root) ?? null
    const shownIds = visible ? visible.workstreams.map((stream) => stream.id) : []
    const activeWorkstreamId = visible?.activeWorkstreamId ?? manifest?.activeWorkstreamId
    const existingRaw: Array<{ id: string; name: string; description?: string; active: boolean }> = manifest
      ? manifest.streams.filter((stream) => !stream.archived).map((stream) => ({
          id: stream.id,
          name: stream.name,
          ...(stream.description ? { description: stream.description } : {}),
          active: stream.id === activeWorkstreamId
        }))
      : legacy
        ? [{
            id: DEFAULT_STREAM_ID,
            name: stringValue(legacyState?.title) ?? basename(root),
            ...(stringValue(legacyState?.description) ? { description: stringValue(legacyState?.description) } : {}),
            active: true
          }]
        : []
    const existingWorkstreams: FoundWorkstream[] = markFoundWorkstreams(existingRaw, shownIds).map((stream) => ({
      id: stream.id,
      name: stream.name,
      ...(stream.description ? { description: stream.description } : {}),
      alreadyShown: stream.alreadyShown,
      active: stream.active
    }))
    const repos = manifest ? manifestRepos : newWorkspaceDetected
    return {
      root,
      name: visible?.name ?? manifest?.name ?? stringValue(legacyState?.title) ?? basename(root),
      repos,
      repoCount: repos.length,
      repoDetection: repoCountKind(repos.length),
      initialized,
      legacy,
      existingWorkstreams,
      suggestedWorkstreamName: basename(root),
      isShown: Boolean(visible)
    }
  }

  private resolveDirectory(pathInput: string): string {
    if (typeof pathInput !== 'string' || !pathInput.trim()) throw new Error('Invalid workspace directory')
    const candidate = pathInput.trim()
    if (!isAbsolute(candidate)) throw new Error('Workspace directory must be an absolute path')
    if (isDisallowedWorkspaceRoot(candidate)) throw new Error('Invalid workspace directory')
    if (!existsSync(candidate) || !statSync(candidate).isDirectory()) throw new Error('Workspace directory does not exist')
    try {
      return realpathSync.native(candidate)
    } catch {
      return resolve(candidate)
    }
  }

  createWorkspaceOneStep(rawInput: OneStepCreateWorkspaceInput): OneStepCreateWorkspaceResult {
    if (!rawInput || typeof rawInput !== 'object') throw new Error('Invalid create request')
    const requestedRemoteRepos = Array.isArray(rawInput.remoteRepos) ? rawInput.remoteRepos : []
    for (const input of requestedRemoteRepos) this.assertAuthorizedRemoteRepoInput(input)
    const root = this.resolveDirectory(rawInput.root)
    // Validate a pre-existing flat state before inspection or any write so a corrupt
    // legacy workspace is refused instead of silently overwritten as uninitialized.
    const validatedFlatState = readStateJsonForWrite(join(workspaceDataDir(root), 'state.json'))
    const inspection = this.inspectWorkspace(root)
    let manifestBefore = readWorkspaceManifest(root)
    const hadExistingMainCheckout = Boolean(
      manifestBefore?.repos.some((repo) => repo.path === '.')
    )
    const rawManifestBeforeCore = this.readRawManifest(root)
    const legacyState = manifestBefore ? null : validatedFlatState
    const legacyInitialized = Boolean(legacyState && legacyState.initialized !== false)
    const isNewWorkspace = !manifestBefore && !legacyInitialized
    const existingStreams = manifestBefore?.streams.filter((stream) => !stream.archived) ??
      (legacyInitialized
        ? [{
            id: DEFAULT_STREAM_ID,
            name: stringValue(legacyState?.title) ?? basename(root),
            createdAt: stringValue(legacyState?.createdAt) ?? this.now(),
            updatedAt: stringValue(legacyState?.updatedAt) ?? this.now()
          }]
        : [])
    const shownIds = new Set(
      inspection.existingWorkstreams.filter((stream) => stream.alreadyShown).map((stream) => stream.id)
    )
    const requestedAdopt = Array.isArray(rawInput.adoptWorkstreamIds)
      ? rawInput.adoptWorkstreamIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : []
    const adoptable = new Set(listAdoptableWorkstreams(existingStreams, shownIds).map((stream) => stream.id))
    const adoptIds = requestedAdopt.filter((id) => adoptable.has(id))

    const requestedName = stringValue(rawInput.workstreamName)
    const fallbackNewName = !manifestBefore && !legacyInitialized
      ? requestedName ?? stringValue(rawInput.name) ?? basename(root)
      : requestedName
    const shouldCreateNew = Boolean(fallbackNewName)
    if (adoptIds.length === 0 && !shouldCreateNew) {
      if (existingStreams.length > 0 && !inspection.isShown) {
        // Reopen an existing workspace through its recorded active stream.
      } else {
        throw new Error('A workstream name is required')
      }
    }
    if (shouldCreateNew && fallbackNewName) {
      const duplicate = duplicateWorkstreamNameError(
        fallbackNewName,
        existingStreams,
        undefined
      )
      if (duplicate) throw new Error(duplicate)
      if (isDuplicateWorkstreamName(fallbackNewName, existingStreams)) {
        throw new Error(`A workstream named "${fallbackNewName.trim()}" already exists in this workspace.`)
      }
      if (!isValidWorkstreamName(fallbackNewName)) throw new Error('Invalid workstream name')
    }

    if (!manifestBefore && legacyInitialized) {
      manifestBefore = this.ensureManifest(root, existingStreams[0]?.name)
    }

    const requestedActiveId = stringValue(rawInput.activateWorkstreamId)
    const validRequestedActive = requestedActiveId &&
      existingStreams.some((stream) => stream.id === requestedActiveId)
      ? requestedActiveId
      : undefined
    const desiredActiveId = validRequestedActive ??
      adoptIds[0] ??
      undefined
    let createdStreamId: string | null = null
    let activeStreamId: string | null = manifestBefore?.activeWorkstreamId ?? null

    if (manifestBefore) {
      const store = new WorkstreamStore({ workspaceRoot: root, createIfMissing: false, followProjectHost: true })
      const currentActive = manifestBefore.activeWorkstreamId
      if (shouldCreateNew && fallbackNewName) {
        if (desiredActiveId && desiredActiveId === currentActive) {
          const created = store.createWorkstream({
            name: fallbackNewName,
            description: stringValue(rawInput.workstreamDescription),
            activate: false
          })
          createdStreamId = created.stream.id
          activeStreamId = desiredActiveId
        } else if (desiredActiveId) {
          // Switch through Core first so a busy active workstream blocks the whole change.
          store.switchWorkstream(desiredActiveId)
          activeStreamId = desiredActiveId
          const created = store.createWorkstream({
            name: fallbackNewName,
            description: stringValue(rawInput.workstreamDescription),
            activate: false
          })
          createdStreamId = created.stream.id
        } else {
          const created = store.createWorkstream({
            name: fallbackNewName,
            description: stringValue(rawInput.workstreamDescription),
            activate: true
          })
          createdStreamId = created.stream.id
          activeStreamId = created.stream.id
        }
      } else if (desiredActiveId) {
        if (desiredActiveId !== currentActive) store.switchWorkstream(desiredActiveId)
        activeStreamId = desiredActiveId
      }
    } else {
      const store = new WorkstreamStore({ workspaceRoot: root, createIfMissing: false, followProjectHost: true })
      const created = store.createWorkstream({
        name: fallbackNewName ?? stringValue(rawInput.name) ?? basename(root),
        description: stringValue(rawInput.workstreamDescription),
        activate: true
      })
      createdStreamId = created.stream.id
      activeStreamId = created.stream.id
    }

    // Apply manifest-level updates while preserving desktop-only extras such as color.
    const manifest = this.ensureManifest(root, fallbackNewName)
    const rawManifestBefore = this.readRawManifest(root) ?? {}
    this.updateManifest(root, (raw) => {
      if (rawManifestBeforeCore?.color && !stringValue(raw.color)) raw.color = rawManifestBeforeCore.color
      if (rawManifestBeforeCore?.icon && !stringValue(raw.icon)) raw.icon = rawManifestBeforeCore.icon
      if (rawInput.name && stringValue(rawInput.name)) raw.name = stringValue(rawInput.name)
      if (!raw.name) raw.name = stringValue(rawManifestBefore.name) ?? basename(root)
      const remoteInputs = Array.isArray(rawInput.remoteRepos) ? rawInput.remoteRepos : []
      if (isNewWorkspace || rawInput.repoIds !== undefined || remoteInputs.length > 0) {
        const currentRepos = normalizeRepoList(raw.repos ?? manifest.repos)
        const detected = normalizeRepoList(detectWorkspaceRepos(root))
        const detectedByGithub = new Map<string, WorkspaceRepoRef>()
        if (isNewWorkspace) {
          for (const repo of detected) {
            if (repo.path === '.') continue
            const full = workspaceRepoNameWithOwner(repo)?.trim().toLowerCase()
            if (full && !detectedByGithub.has(full)) detectedByGithub.set(full, repo)
          }
        }
        const sanitizeForNewWorkspace = (repo: WorkspaceRepoRef): WorkspaceRepoRef | null =>
          isNewWorkspace ? stripAutoDetectedChildGithub(repo) : repo
        const rawBase = currentRepos.length > 0 ? currentRepos : detected
        const base = rawBase.flatMap((repo) => {
          const sanitized = sanitizeForNewWorkspace(repo)
          return sanitized ? [sanitized] : []
        })
        const hasManifestMainCheckout = hadExistingMainCheckout
        const selected = rawInput.repoIds !== undefined
          ? new Set(rawInput.repoIds.filter((id): id is string => typeof id === 'string' && id.length > 0))
          : null
        let merged = selected
          ? base.flatMap((repo) => {
              if (selected.has(repo.id)) return [repo]
              if (!hasManifestMainCheckout || repo.path !== '.') return []
              // Keep the existing workspace manifest's main checkout even when
              // its optional remote link is unchecked; only the remote association is removable.
              const localOnly = normalizeWorkspaceRepo({
                id: repo.id,
                name: repo.name,
                ...(repo.path ? { path: repo.path } : {})
              })
              return localOnly ? [localOnly] : []
            })
          : base
        const used = new Set(merged.map((repo) => repo.id.toLowerCase()))
        const mainRemote = this.mainCheckoutRemote(root)
        for (const input of remoteInputs) {
          let remote = this.remoteRepoInput(input, used)
          if (!remote) continue
          const remoteGithub = remote.github
          if (mainRemote && remoteGithub && this.sameGithubRepo(remoteGithub, mainRemote)) {
            remote = normalizeWorkspaceRepo({
              ...remote,
              path: '.',
              github: {
                ...remoteGithub,
                ...(mainRemote.remoteUrl && !remoteGithub.remoteUrl
                  ? { remoteUrl: mainRemote.remoteUrl }
                  : {})
              }
            })
          }
          if (remote && isNewWorkspace && remoteGithub && remote.path !== '.') {
            const localDetected = detectedByGithub.get(
              `${remoteGithub.owner}/${remoteGithub.repo}`.trim().toLowerCase()
            )
            if (localDetected) {
              remote = normalizeWorkspaceRepo({
                ...remote,
                id: localDetected.id,
                path: localDetected.path
              })
            }
          }
          if (!remote) continue
          merged = upsertWorkspaceRepoEntry(merged, remote).repos
        }
        raw.repos = merged
      }
    })

    const nextShown = this.nextShownWorkstreamIds(
      root,
      manifest.streams,
      manifest.activeWorkstreamId,
      { isShown: inspection.isShown, claimIds: adoptIds, createdId: createdStreamId }
    )
    if (nextShown.length > 0 || inspection.isShown) {
      this.writeShownWorkstreamIds(root, nextShown)
    }

    // Clear hidden marker and register locally so explicit choices stay visible.
    this.setHidden(root, false)
    this.db.upsertLocalWorkstreamProject(root, stringValue(rawInput.name) ?? manifest.name ?? basename(root))
    const workspace = this.getWorkspace(root)
    if (!workspace) throw new Error('Workspace was not created')
    const workstream = (createdStreamId
      ? workspace.workstreams.find((stream) => stream.id === createdStreamId)
      : undefined) ??
      (activeStreamId ? workspace.workstreams.find((stream) => stream.id === activeStreamId) : undefined) ??
      workspace.workstreams.find((stream) => stream.id === workspace.activeWorkstreamId) ??
      workspace.workstreams[0]
    if (!workstream) throw new Error('Workstream was not created')
    this.notifyWorkspaceLayoutChanged(root)
    return { workspace, workstream, workspaces: this.listWorkspaces() }
  }

  adoptWorkstreams(rootInput: string, ids: string[]): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    const wasShown = this.workspaceShownInDesktop(root)
    const manifest = this.ensureManifest(root)
    const wanted = new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))
    if (wanted.size === 0) throw new Error('No workstreams selected')
    const existingIds = new Set(manifest.streams.map((stream) => stream.id))
    const valid = [...wanted].filter((id) => existingIds.has(id))
    if (valid.length === 0) throw new Error('Workstream not found')
    if (valid[0] !== manifest.activeWorkstreamId) {
      const store = new WorkstreamStore({ workspaceRoot: root, createIfMissing: false, followProjectHost: true })
      store.switchWorkstream(valid[0])
    }
    const currentManifest = readWorkspaceManifest(root) ?? manifest
    const nextShown = this.nextShownWorkstreamIds(
      root,
      currentManifest.streams,
      currentManifest.activeWorkstreamId,
      { isShown: wasShown, claimIds: valid }
    )
    this.writeShownWorkstreamIds(root, nextShown)
    this.setHidden(root, false)
    this.db.upsertLocalWorkstreamProject(root, currentManifest.name ?? basename(root))
    this.refreshCache(root)
    this.notifyWorkspaceLayoutChanged(root)
    return this.listWorkspaces()
  }

  removeWorkstream(rootInput: string, streamId: string): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (typeof streamId !== 'string' || !streamId.trim()) throw new Error('Workstream not found')
    const manifest = this.ensureManifest(root)
    if (!manifest.streams.some((stream) => stream.id === streamId)) {
      throw new Error('Workstream not found')
    }
    const currentShown = this.shownIdsForStreams(root, manifest.streams, manifest.activeWorkstreamId)
    const nextShown = manifest.streams
      .map((stream) => stream.id)
      .filter((id) => id !== streamId && currentShown.has(id))
    this.writeShownWorkstreamIds(root, nextShown)
    this.refreshCache(root)
    this.notifyWorkspaceLayoutChanged(root)
    return this.listWorkspaces()
  }

  renameWorkspace(rootInput: string, nameInput: string): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    const name = stringValue(nameInput)
    if (!name || name.length > 120) throw new Error('Invalid workspace name')
    this.ensureManifest(root)
    this.updateManifest(root, (raw) => {
      raw.name = name
    })
    this.db.upsertLocalWorkstreamProject(root, name)
    this.refreshCache(root)
    this.notifyWorkspaceLayoutChanged(root)
    return this.listWorkspaces()
  }

  renameWorkstream(rootInput: string, streamId: string, nameInput: string): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (typeof streamId !== 'string' || !streamId.trim()) throw new Error('Workstream not found')
    const name = stringValue(nameInput)
    if (!name) throw new Error('Invalid workstream name')
    if (!existsSync(manifestPathFor(root))) this.ensureManifest(root)
    const manifest = readWorkspaceManifest(root)
    if (!manifest) throw new Error('Workspace is not initialized')
    const store = new WorkstreamStore({ workspaceRoot: root, createIfMissing: false, followProjectHost: true })
    store.renameWorkstream(streamId.trim(), name)
    this.refreshCache(root)
    this.notifyWorkspaceLayoutChanged(root)
    return this.listWorkspaces()
  }

  private assertAuthorizedRemoteRepoInput(input: AddWorkspaceRepoInput): void {
    const owner = stringValue(input?.github?.owner)
    const repo = stringValue(input?.github?.repo)
    if (!owner || !repo) return
    const target = `${owner}/${repo}`
    const enabledAccounts = this.db.listAccounts().filter((account) => account.enabled !== false)
    const enabledLogins = new Map(
      enabledAccounts
        .map((account) => [account.login.trim().toLowerCase(), account.login.trim()] as const)
        .filter(([login]) => Boolean(login))
    )
    if (enabledLogins.size === 0) {
      throw new Error(
        `GitHub repository ${target} is not available: no authorized GitHub account is enabled. ` +
        `Sign in to GitHub in Settings before linking remote repositories.`
      )
    }
    const requestedLogin = stringValue(input.github?.accountLogin)
    if (requestedLogin && !enabledLogins.has(requestedLogin.toLowerCase())) {
      throw new Error(
        `GitHub repository ${target} is not authorized for account ${requestedLogin}. ` +
        `Choose a repository from the catalog of an enabled GitHub account.`
      )
    }
    const normalized = target.toLowerCase()
    const authorized = this.db.listRepos().some((item) => {
      const login = item.accountLogin.trim().toLowerCase()
      if (item.nameWithOwner.trim().toLowerCase() !== normalized) return false
      if (!enabledLogins.has(login)) return false
      return !requestedLogin || login === requestedLogin.toLowerCase()
    })
    if (!authorized) {
      throw new Error(
        `GitHub repository ${target} is not in the authorized repository catalog of any enabled GitHub account. ` +
        `Refresh the account repository catalog and choose from the listed repositories.`
      )
    }
  }

  private remoteRepoInput(input: AddWorkspaceRepoInput, used: Set<string>): WorkspaceRepoRef | null {
    const owner = stringValue(input?.github?.owner)
    const repo = stringValue(input?.github?.repo)
    if (!owner || !repo) return null
    const name = stringValue(input.name) ?? repo
    return normalizeWorkspaceRepo({
      id: stringValue(input.id) ?? uniqueId(`${owner}/${repo}`, used),
      name,
      github: {
        ...input.github,
        owner,
        repo,
        provider: input.github?.provider ?? 'github'
      }
    })
  }

  private mainCheckoutRemote(root: string): { owner: string; repo: string; remoteUrl?: string } | null {
    if (!isGitCheckoutDirectory(root)) return null
    const github = gitHubRemoteForCheckout(root)
    const owner = stringValue(github?.owner)
    const repo = stringValue(github?.repo)
    if (!owner || !repo) return null
    return { owner, repo, ...(github?.remoteUrl ? { remoteUrl: github.remoteUrl } : {}) }
  }

  private sameGithubRepo(
    github: WorkspaceRepoRef['github'] | undefined,
    mainRemote: { owner: string; repo: string } | null
  ): boolean {
    if (!github || !mainRemote) return false
    return github.owner.trim().toLowerCase() === mainRemote.owner.toLowerCase() &&
      github.repo.trim().toLowerCase() === mainRemote.repo.toLowerCase()
  }

  setWorkspaceIdentity(rootInput: string, patch: WorkspaceIdentityPatch): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (!patch || typeof patch !== 'object') throw new Error('Invalid icon update')
    const current = this.getWorkspace(root) ?? this.inspectCurrentOrThrow(root)
    const icon = patch.icon !== undefined
      ? (isIconId('workspace', patch.icon) ? patch.icon : (() => { throw new Error('Invalid workspace icon') })())
      : current.icon
    const color = patch.color !== undefined
      ? (isIconColor(patch.color) ? patch.color : (() => { throw new Error('Invalid icon color') })())
      : current.color
    this.ensureManifest(root)
    this.updateManifest(root, (raw) => {
      raw.icon = icon
      raw.color = color
    })
    this.db.setSetting(WORKSPACE_IDENTITY_PREFIX + root, JSON.stringify({ icon, color }))
    this.refreshCache(root)
    return this.listWorkspaces()
  }

  private inspectCurrentOrThrow(root: string): RailWorkspace {
    const workspace = this.loadWorkspace(root, { name: basename(root), fromLocalList: true })
    if (!workspace) throw new Error('Workspace not found')
    return workspace
  }

  private refreshCache(root: string): void {
    const workspace = this.loadWorkspace(root, { name: basename(root), fromLocalList: true })
    if (workspace) this.writeCachedWorkspace(workspace)
  }

  setWorkstreamIdentity(rootInput: string, streamId: string, patch: { icon?: string; color?: string }): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (!patch || typeof patch !== 'object') throw new Error('Invalid icon update')
    if (typeof streamId !== 'string' || !streamId.trim()) throw new Error('Workstream not found')
    if (!existsSync(manifestPathFor(root))) this.ensureManifest(root)
    const manifest = readWorkspaceManifest(root)
    if (!manifest) throw new Error('Workspace is not initialized')
    const stream = manifest.streams.find((candidate) => candidate.id === streamId)
    if (!stream) throw new Error('Workstream not found')
    const stateFile = join(streamDirFor(root, stream.id), 'state.json')
    const state = readStateJsonForWrite(stateFile) ?? {}
    const currentIcon = isIconId('workstream', state.icon) ? state.icon : DEFAULT_WORKSTREAM_ICON
    const currentColor = isIconColor(state.color) ? state.color : ''
    const icon = patch.icon !== undefined
      ? (isIconId('workstream', patch.icon) ? patch.icon : (() => { throw new Error('Invalid workstream icon') })())
      : currentIcon
    const color = patch.color !== undefined
      ? (isIconColor(patch.color) ? patch.color : (() => { throw new Error('Invalid icon color') })())
      : currentColor
    mkdirSync(dirname(stateFile), { recursive: true })
    atomicWriteJson(stateFile, {
      ...state,
      icon,
      color,
      ...(state.title ? {} : { title: stream.name }),
      ...(state.initialized === undefined ? { initialized: true } : {})
    })
    this.writeCachedWorkstreamIdentity(root, stream.id, { icon, color })
    this.refreshCache(root)
    return this.listWorkspaces()
  }

  addWorkspaceRepo(rootInput: string, input: AddWorkspaceRepoInput): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (!input || typeof input !== 'object') throw new Error('Invalid repository')
    this.ensureManifest(root)
    const workspace = this.getWorkspace(root) ?? this.inspectCurrentOrThrow(root)
    const used = new Set(workspace.repos.map((repo) => repo.id.toLowerCase()))
    let repoInput: WorkspaceRepoRef | null = null
    if (stringValue(input.path)) {
      throw new Error(
        'Adding local repository folders is not supported. Link an authorized GitHub repository instead.'
      )
    }
    if (input.github?.owner && input.github?.repo) {
      this.assertAuthorizedRemoteRepoInput(input)
      repoInput = this.remoteRepoInput(input, used)
    }
    if (!repoInput) throw new Error('GitHub owner/name is required')
    const mainRemote = this.mainCheckoutRemote(root)
    const repoInputGithub = repoInput.github
    if (mainRemote && repoInputGithub && this.sameGithubRepo(repoInputGithub, mainRemote)) {
      repoInput = normalizeWorkspaceRepo({
        ...repoInput,
        path: '.',
        github: {
          ...repoInputGithub,
          ...(mainRemote.remoteUrl && !repoInputGithub.remoteUrl
            ? { remoteUrl: mainRemote.remoteUrl }
            : {})
        }
      })
      if (!repoInput) throw new Error('GitHub owner/name is required')
    }
    const merged = upsertWorkspaceRepoEntry(workspace.repos, repoInput)
    if (!merged.changed) return this.listWorkspaces()
    this.updateManifest(root, (raw) => {
      raw.repos = merged.repos
    })
    this.refreshCache(root)
    return this.listWorkspaces()
  }

  removeWorkspaceRepo(rootInput: string, target: string): RailWorkspace[] {
    const root = this.resolveDirectory(rootInput)
    if (typeof target !== 'string' || !target.trim()) throw new Error('Invalid repository')
    this.ensureManifest(root)
    const workspace = this.getWorkspace(root) ?? this.inspectCurrentOrThrow(root)
    const matchedIndex = findWorkspaceRepoEntryIndex(workspace.repos, target)
    if (matchedIndex === null) return this.listWorkspaces()
    const removed = workspace.repos[matchedIndex]
    const mainRemote = this.mainCheckoutRemote(root)
    const removedFull = workspaceRepoNameWithOwner(removed)?.toLowerCase() ?? null
    const rootFull = mainRemote ? `${mainRemote.owner}/${mainRemote.repo}`.toLowerCase() : null
    const protectsMainCheckout = Boolean(mainRemote) && (
      removed.path === '.' ||
      (removedFull !== null && removedFull === rootFull)
    )
    const hasOtherMainEntry = workspace.repos.some(
      (repo, index) => index !== matchedIndex && repo.path === '.'
    )
    const nextRepos = protectsMainCheckout
      ? hasOtherMainEntry
        ? workspace.repos.filter((_, index) => index !== matchedIndex)
        : workspace.repos.map((repo, index) => index === matchedIndex
            ? { id: repo.id, name: repo.name, path: '.' }
            : { ...repo })
      : workspace.repos.filter((_, index) => index !== matchedIndex)
    this.updateManifest(root, (raw) => {
      raw.repos = nextRepos
    })
    this.refreshCache(root)
    return this.listWorkspaces()
  }

  removeWorkspace(rootInput: string): RailWorkspace[] {
    const root = resolve(rootInput)
    const workspace = this.getWorkspace(root) ?? this.readCachedWorkspace(root)
    this.setHidden(root, true)
    this.db.removeLocalWorkstreamProject(root)
    if (workspace) {
      this.writeCachedWorkspace({ ...workspace, missing: true })
    }
    return this.listWorkspaces()
  }

  private validateRelocationTarget(
    oldRoot: string,
    oldWorkspace: RailWorkspace,
    candidateInput: string
  ): { replacement: string; streamIds: string[] } {
    const replacement = this.resolveDirectory(candidateInput)
    if (replacement === oldRoot) throw new Error('Target is already the current directory')
    if (this.isHiddenTemporaryRoot(replacement)) throw new Error('Relocation target is not a valid workspace')
    if (this.registryRoots().has(replacement) ||
        this.db.listLocalWorkstreamProjects().some((project) => resolve(project.workspaceRoot) === replacement)) {
      throw new Error('Target belongs to another workspace')
    }

    let manifest: WorkspaceManifest | null = null
    try {
      manifest = readWorkspaceManifest(replacement)
    } catch {
      throw new Error('Relocation target has unreadable workspace data')
    }
    const stateRefs: string[] = []
    let candidateName = ''
    let streams: Array<{ id: string; name: string }>
    if (manifest) {
      if (manifest.streams.length === 0) throw new Error('Relocation target has no workstream data')
      streams = manifest.streams.map((stream) => ({ id: stream.id, name: stream.name }))
      candidateName = manifest.name ?? ''
      for (const stream of manifest.streams) {
        const state = readStateJson(join(streamDirFor(replacement, stream.id), 'state.json'))
        const title = stringValue(state?.title)
        if (!candidateName && title) candidateName = title
        const workspaceRoot = stringValue(state?.workspaceRoot)
        if (workspaceRoot) stateRefs.push(resolve(workspaceRoot))
        const workstreamDir = stringValue(state?.workstreamDir)
        if (workstreamDir) stateRefs.push(resolve(workstreamDir))
      }
      if (!candidateName) candidateName = streams[0]?.name ?? basename(replacement)
    } else {
      const legacyState = readStateJson(join(workspaceDataDir(replacement), 'state.json'))
      if (!legacyState || legacyState.initialized === false) {
        throw new Error('Relocation target is not an initialized workspace')
      }
      streams = [{
        id: stringValue(legacyState.workstreamId) ?? DEFAULT_STREAM_ID,
        name: stringValue(legacyState.title) ?? basename(replacement)
      }]
      candidateName = stringValue(legacyState.title) ?? basename(replacement)
      const workspaceRoot = stringValue(legacyState.workspaceRoot)
      if (workspaceRoot) stateRefs.push(resolve(workspaceRoot))
      const workstreamDir = stringValue(legacyState.workstreamDir)
      if (workstreamDir) stateRefs.push(resolve(workstreamDir))
    }

    const oldStreams = new Map<string, string>()
    for (const stream of oldWorkspace.workstreams) {
      oldStreams.set(stream.id.toLowerCase(), stream.name)
    }
    try {
      const oldManifest = readWorkspaceManifest(oldRoot)
      if (oldManifest) {
        for (const stream of oldManifest.streams) {
          oldStreams.set(stream.id.toLowerCase(), stream.name)
        }
      }
    } catch {
      // The original directory may already have been moved away.
    }
    if (oldStreams.size === 0) {
      for (const id of this.readShownWorkstreamIds(oldRoot) ?? []) {
        oldStreams.set(id.toLowerCase(), '')
      }
    }

    const pathMatches = stateRefs.some((ref) => ref === oldRoot || ref.startsWith(oldRoot + '/'))
    const defaultId = DEFAULT_STREAM_ID.toLowerCase()
    const oldStrongIds = new Set(
      [...oldStreams.keys()].filter((id) => id !== defaultId)
    )
    const sharedStrongId = streams.some((stream) => oldStrongIds.has(stream.id.toLowerCase()))
    const sharedNames = streams.some((stream) => {
      const name = stream.name.trim().toLowerCase()
      if (!name) return false
      for (const oldName of oldStreams.values()) {
        if (oldName.trim().toLowerCase() === name) return true
      }
      return false
    })
    const nameMatches = oldWorkspace.name.trim().toLowerCase() === candidateName.trim().toLowerCase()
    const identityMatches = pathMatches ||
      sharedStrongId ||
      (nameMatches && (sharedNames || oldStreams.size === 0))
    if (!identityMatches) throw new Error('Relocation target does not match this workspace')
    return { replacement, streamIds: streams.map((stream) => stream.id) }
  }

  relocateWorkspace(rootInput: string, replacementInput: string): { root: string; workspaces: RailWorkspace[] } {
    const oldRoot = resolve(rootInput)
    const oldWorkspace = this.getWorkspace(oldRoot) ?? this.readCachedWorkspace(oldRoot)
    if (!oldWorkspace) throw new Error('Workspace not found')
    const validation = this.validateRelocationTarget(oldRoot, oldWorkspace, replacementInput)
    const replacement = validation.replacement

    // Only rewrite and re-register after the target has been verified as this workspace.
    try {
      if (existsSync(manifestPathFor(replacement))) {
        const manifest = readWorkspaceManifest(replacement)
        if (manifest) {
          for (const stream of manifest.streams) {
            const stateFile = join(streamDirFor(replacement, stream.id), 'state.json')
            const state = readStateJson(stateFile)
            if (state && (state.workspaceRoot === oldRoot || state.workstreamDir?.toString().startsWith(oldRoot))) {
              atomicWriteJson(stateFile, {
                ...state,
                workspaceRoot: replacement,
                workstreamDir: streamDirFor(replacement, stream.id)
              })
            }
          }
        }
      } else {
        const legacyStateFile = join(workspaceDataDir(replacement), 'state.json')
        const state = readStateJson(legacyStateFile)
        if (state && state.workspaceRoot === oldRoot) {
          atomicWriteJson(legacyStateFile, {
            ...state,
            workspaceRoot: replacement,
            workstreamDir: workspaceDataDir(replacement)
          })
        }
      }
    } catch {
      // Path rewriting is best-effort; registration still moves after validation.
    }

    this.rewriteRegistryRoots(oldRoot, replacement)
    this.db.removeLocalWorkstreamProject(oldRoot)
    this.db.upsertLocalWorkstreamProject(replacement, oldWorkspace.name)
    this.setHidden(oldRoot, true)
    this.setHidden(replacement, false)
    const oldCache = this.db.getSetting(WORKSPACE_CACHE_PREFIX + oldRoot, '')
    if (oldCache) {
      this.db.setSetting(WORKSPACE_CACHE_PREFIX + replacement, oldCache)
      this.db.deleteSetting(WORKSPACE_CACHE_PREFIX + oldRoot)
    }
    const oldIdentity = this.db.getSetting(WORKSPACE_IDENTITY_PREFIX + oldRoot, '')
    if (oldIdentity) {
      this.db.setSetting(WORKSPACE_IDENTITY_PREFIX + replacement, oldIdentity)
      this.db.deleteSetting(WORKSPACE_IDENTITY_PREFIX + oldRoot)
    }
    const oldShown = this.db.getSetting(SHOWN_WORKSTREAMS_PREFIX + oldRoot, '')
    if (oldShown !== '') {
      this.db.setSetting(SHOWN_WORKSTREAMS_PREFIX + replacement, oldShown)
      this.db.deleteSetting(SHOWN_WORKSTREAMS_PREFIX + oldRoot)
    }
    const streamIds = new Set<string>([
      ...oldWorkspace.workstreams.map((stream) => stream.id),
      ...validation.streamIds
    ])
    for (const streamId of streamIds) {
      const val = this.db.getSetting(WORKSTREAM_IDENTITY_PREFIX + oldRoot + ':' + streamId, '')
      if (val) {
        this.db.setSetting(WORKSTREAM_IDENTITY_PREFIX + replacement + ':' + streamId, val)
        this.db.deleteSetting(WORKSTREAM_IDENTITY_PREFIX + oldRoot + ':' + streamId)
      }
    }
    this.refreshCache(replacement)
    return { root: replacement, workspaces: this.listWorkspaces() }
  }

  relocationCandidates(rootInput: string): string[] {
    const oldRoot = resolve(rootInput)
    const workspace = this.getWorkspace(oldRoot) ?? this.readCachedWorkspace(oldRoot)
    if (!workspace) return []
    const parents = new Set<string>([
      dirname(oldRoot),
      ...['dev', 'Projects', 'workspace', 'code', 'github', 'Documents'].map((dir) => join(this.homeDir, dir))
    ])
    const candidates: string[] = []
    const seen = new Set<string>([oldRoot])
    for (const parent of parents) {
      if (!existsSync(parent) || !statSync(parent).isDirectory()) continue
      let entries: Array<{ name: string; isDirectory(): boolean }>
      try {
        entries = readdirSync(parent, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue
        const candidate = join(parent, entry.name)
        if (seen.has(candidate)) continue
        if (!existsSync(manifestPathFor(candidate)) &&
            !existsSync(join(workspaceDataDir(candidate), 'state.json'))) continue
        seen.add(candidate)
        try {
          const validated = this.validateRelocationTarget(oldRoot, workspace, candidate)
          if (!candidates.includes(validated.replacement)) candidates.push(validated.replacement)
        } catch {
          continue
        }
        if (candidates.length >= 8) return candidates
      }
    }
    return candidates
  }

  readWorkstreamFile(rootInput: string, streamId: string | null | undefined, ...segments: string[]): string {
    const root = resolve(rootInput)
    const manifest = readWorkspaceManifest(root)
    const id = streamId && manifest?.streams.some((stream) => stream.id === streamId)
      ? streamId
      : manifest?.activeWorkstreamId ?? DEFAULT_STREAM_ID
    const base = manifest ? streamDirFor(root, id) : workspaceDataDir(root)
    return join(base, ...segments)
  }
}

function cachedWorkstreamIdentityFromCache(
  cache: RailWorkspace | null,
  streamId: string | null | undefined
): { icon?: string; color?: string; name?: string } | undefined {
  if (!cache || !streamId) return undefined
  const found = cache.workstreams.find((stream) => stream.id === streamId)
  if (!found) return undefined
  return { icon: found.icon, color: found.color, name: found.name }
}

function dedupeWorkspaces(workspaces: RailWorkspace[]): RailWorkspace[] {
  const map = new Map<string, RailWorkspace>()
  for (const workspace of workspaces) {
    const key = workspace.root
    if (!map.has(key)) map.set(key, workspace)
  }
  return [...map.values()]
}

export const WORKSPACE_FILE = WORKSTREAMS_FILE
