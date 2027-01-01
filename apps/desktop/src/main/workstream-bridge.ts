import { cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { GitHubProjectSync } from '@rail/core/github/github-sync'
import { createProjectTools } from '@rail/core/app-tools'
import { buildWorkstreamBrief, type WorkstreamBrief } from '@rail/core/brief'
import { DATA_DIR } from '@rail/core/data-dir'
import { defaultGitHubProjectConfig, inferRecordTaskSource, inferStateTaskSource, INBOX_FILES, readLocalInbox, relocateKnownProject, WorkstreamStore } from '@rail/core/storage'
import type { GitHubProjectConfig } from '@rail/core/types'
import type { UiToolResult } from '@rail/ui/bridge/types'
import { GH_EXEC_ENV } from './gh-auth'
import { ReadGate } from './read-gate'
import { MANUAL_REFRESH_COOLDOWN_MS } from '../shared/sync-policy'
import { boardConfig, publishBoardTasks } from './workstream-board'
import type { GlobalInbox, LocalBoard, LocalRelocationInput, PathRecovery, ProjectDirectory, RailProject, WorkstreamProject, WorkstreamUpdate } from '../shared/types'
import { normalizeRepoKey } from '../shared/agent-dispatch'
import { boardAccountLogin, boardOwner, hostEntry, matchesBoard, uniqueCachedBoard, workspaceForBoard } from '../shared/project-navigation'
import { isPullRequestHeadOid } from '../shared/helpers'
import type { RailDatabase } from './db'
import { boardIdentity, inspectDirectory, knownRoots, localSources, localState, taskRecord, projectRoot, recoveryBindingMatches, recoveryCandidates, recoveryDirectories, registryDirs } from './local-projects'

function gitExcludePath(root: string): string | null {
  try {
    const dotGit = join(root, '.git')
    const stat = lstatSync(dotGit, { throwIfNoEntry: false })
    if (!stat) return null
    let gitDir = dotGit
    if (stat.isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, 'utf8'))
      if (!match) return null
      gitDir = resolve(root, match[1].trim())
    } else if (!stat.isDirectory()) {
      return null
    }
    const commonDir = join(gitDir, 'commondir')
    try {
      if (lstatSync(commonDir).isFile()) {
        const common = readFileSync(commonDir, 'utf8').trim()
        if (common) gitDir = resolve(gitDir, common)
      }
    } catch { /* A regular repository has no commondir file */ }
    const infoDir = join(gitDir, 'info')
    if (!lstatSync(infoDir, { throwIfNoEntry: false })?.isDirectory()) return null
    return join(infoDir, 'exclude')
  } catch {
    return null
  }
}

function snapshotGitExclude(root: string): { path: string; content: Buffer | null } | null {
  const path = gitExcludePath(root)
  if (!path) return null
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return { path, content: null }
    if (!stat.isFile()) return null
    return { path, content: readFileSync(path) }
  } catch {
    return null
  }
}

function ensureWorkstreamGitExclude(root: string): void {
  const path = gitExcludePath(root)
  if (!path) return
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat && !stat.isFile()) return
    const existing = stat ? readFileSync(path, 'utf8') : ''
    const gitignorePath = join(root, '.gitignore')
    let gitignore = ''
    try {
      gitignore = lstatSync(gitignorePath, { throwIfNoEntry: false })?.isFile()
        ? readFileSync(gitignorePath, 'utf8')
        : ''
    } catch { /* Treat unreadable ignore files as absent */ }
    const covered = `${existing}\n${gitignore}`.split('\n').some(
      (line) => line.trim().replace(/\/$/, '') === DATA_DIR
    )
    if (covered) return
    const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : ''
    const suffix = existing.length > 0 && !existing.endsWith('\n\n') ? '\n' : ''
    writeFileSync(path, `${existing}${prefix}${suffix}${DATA_DIR}/\n`, 'utf8')
  } catch {
    // Non-fatal git exclude update
  }
}

function localFile(root: string, path: string): string {
  const file = realpathSync.native(resolve(root, path))
  if (!file.startsWith(root + sep) || !statSync(file).isFile()) throw new Error('Invalid project file')
  return file
}

// Task plans, task-specific shared files and worker output follow the selected entry.
// Project-wide documents and the two inbox queues are shared across entries.
function visibleFile(root: string, file: string, boardId?: string): boolean {
  const [folder, id] = file.replaceAll('\\', '/').split('/')
  if (!id || !/^[\w.-]+$/.test(id) || id === '..' || id === '.') return true
  let record
  if (folder === 'tasks' || folder === 'shared') record = taskRecord(root, id)
  else if (folder === 'runs' || folder === 'handoffs') {
    try {
      const meta = join(root, DATA_DIR, 'runs', id.replace(/\.json$/, ''), 'meta.json')
      if (lstatSync(meta).isFile()) record = JSON.parse(readFileSync(meta, 'utf8'))
    } catch { /* a run can be removed during notification */ }
  }
  if (!record) return true
  const source = record.taskSource ?? inferRecordTaskSource(record, inferStateTaskSource(localState(root) ?? {}))
  return source === (boardId ? 'github_project' : 'native')
}

function checkFile(root: string, file: string, boardId?: string): string {
  if (!visibleFile(root, relative(join(root, DATA_DIR), file), boardId)) throw new Error('File belongs to another task source')
  return file
}

interface Subscription {
  close(): void
  checkInitialized?(): void
}

export class WorkstreamWatcher {
  private inbox = new Map<string, Subscription>()
  private active?: Subscription

  constructor(private readonly emit: (event: WorkstreamUpdate) => void, private readonly delay = 150) {}

  private subscribe(workspaceRoot: string, scope: WorkstreamUpdate['scope'], boardId?: string): Subscription | undefined {
    let timer: ReturnType<typeof setTimeout> | undefined
    let watcher: FSWatcher | undefined
    const close = () => {
      clearTimeout(timer)
      watcher?.close()
      watcher = undefined
    }
    const notify = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        this.emit({ workspaceRoot, scope, ...(boardId && { boardId }), changedAt: new Date().toISOString() })
      }, this.delay)
    }
    const replace = (next: FSWatcher) => {
      watcher?.close()
      watcher = next
      next.on('error', () => {
        if (watcher !== next) return
        close()
        if (scope === 'global_inbox') this.inbox.delete(workspaceRoot)
      })
    }
    try {
      const root = projectRoot(workspaceRoot)
      const dir = join(root, DATA_DIR)
      const attach = () => {
        if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false
        const data = watch(dir, { recursive: true, persistent: false }, (_, file) => {
          if (watcher !== data) return
          file = file?.replaceAll('\\', '/') ?? null
          const task = file?.match(/^tasks\/([^/]+)\/task\.json$/)
          if (file && scope === 'global_inbox' && !task && file !== 'state.json' && !INBOX_FILES.includes(file)) return
          if (scope === 'project' && file && !visibleFile(root, file, boardId)) return
          if (file && /^(worktrees|locks)(\/|$)/.test(file)) return
          notify()
        })
        replace(data)
        return true
      }
      if (attach()) return { close }

      const checkInitialized = () => {
        try {
          // Initial writes can precede the first directory event. Refresh on attach.
          if (watcher === parent && attach()) notify()
        } catch {
          // Keep the parent watch if the directory vanished during initialization.
        }
      }
      const parent = watch(root, { persistent: false }, (_, file) => {
        if (!file || file === DATA_DIR) checkInitialized()
      })
      replace(parent)
      // One deferred check covers creation while the OS is starting the root watch.
      timer = setTimeout(checkInitialized, this.delay)
      return { close, checkInitialized }
    } catch {
      close()
      return undefined
    }
  }

  watchProject(root: string | null, boardId?: string): void {
    this.active?.close()
    this.active = root ? this.subscribe(root, 'project', boardId) : undefined
  }

  watchInbox(roots: string[]): void {
    const wanted = new Set(roots)
    for (const [root, subscription] of this.inbox) {
      if (wanted.has(root)) continue
      subscription.close()
      this.inbox.delete(root)
    }
    for (const root of wanted) {
      if (this.inbox.has(root)) continue
      const subscription = this.subscribe(root, 'global_inbox')
      if (subscription) this.inbox.set(root, subscription)
    }
  }

  projectInitialized(root: string): void {
    this.inbox.get(root)?.checkInitialized?.()
    this.active?.checkInitialized?.()
  }

  dispose(): void {
    this.watchProject(null)
    this.watchInbox([])
  }
}

interface RecoveryIdentity {
  name: string
  native: boolean
  board?: LocalBoard
  autoSyncOnTaskUpdate?: boolean
  active: boolean
}

function identityKey(path: string, repo?: string): string {
  return 'workspaceIdentity:' + (repo ? JSON.stringify([path, repo.toLowerCase()]) : path)
}

function normalizeBoardInput(raw: unknown, fallbackRepo = ''): LocalBoard | undefined {
  if (!raw || typeof raw !== 'object') return
  const board = raw as Partial<LocalBoard>
  const repo = normalizeRepoKey(
    (typeof board.repo === 'string' && board.repo.trim()) || fallbackRepo
  )
  const id = typeof board.id === 'string' ? board.id.trim() : ''
  const owner = typeof board.owner === 'string' ? board.owner.trim() : ''
  const number = typeof board.number === 'number' && Number.isSafeInteger(board.number) && board.number > 0
    ? board.number
    : 0
  if (!repo && !id && !number && !owner) return
  const accountLogin = typeof board.accountLogin === 'string' ? board.accountLogin.trim() : ''
  return {
    id,
    number,
    ...(owner ? { owner } : {}),
    ...(accountLogin ? { accountLogin } : {}),
    repo
  }
}

function hasBoardIdentity(board: LocalBoard | undefined): board is LocalBoard {
  return Boolean(board && (board.id.trim() || board.number > 0 || board.owner?.trim()))
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

function taskContentSnapshot(
  task: Record<string, unknown>,
  plan: string | null,
  fallbackSource: ReturnType<typeof inferStateTaskSource>
): string {
  return canonicalJson({
    task: { ...task, taskSource: inferRecordTaskSource(task, fallbackSource) },
    plan
  })
}

function readTaskSnapshots(
  root: string,
  state?: ReturnType<typeof localState>
): { tasks: Map<string, string>; unreadable: string[] } {
  const tasks = new Map<string, string>()
  const unreadable: string[] = []
  const dir = join(root, DATA_DIR, 'tasks')
  const fallbackSource = inferStateTaskSource(state ?? localState(root) ?? {})
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { tasks, unreadable }
    throw new Error('Unreadable Workstream state')
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dirPath = join(dir, entry.name)
    const file = join(dirPath, 'task.json')
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid task')
      const record = parsed as Record<string, unknown>
      const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : entry.name
      if (tasks.has(id)) throw new Error('Duplicate task')
      const planStat = lstatSync(join(dirPath, 'plan.md'), { throwIfNoEntry: false })
      let plan: string | null = null
      if (planStat) {
        if (!planStat.isFile()) throw new Error('Invalid task plan')
        plan = readFileSync(join(dirPath, 'plan.md'), 'utf8')
      }
      tasks.set(id, taskContentSnapshot(record, plan, fallbackSource))
    } catch {
      unreadable.push(entry.name)
    }
  }
  return { tasks, unreadable }
}

type TreeSnapshot = Map<string, { kind: 'file'; content: Buffer } | { kind: 'symlink'; target: string }>

function snapshotTree(root: string): TreeSnapshot | null {
  const stat = lstatSync(root, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isDirectory()) throw new Error('Unreadable Workstream state')
  const snapshot: TreeSnapshot = new Map()
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const stat = lstatSync(full)
      if (stat.isDirectory()) {
        walk(full, rel)
      } else if (stat.isSymbolicLink()) {
        snapshot.set(rel, { kind: 'symlink', target: readlinkSync(full) })
      } else if (stat.isFile()) {
        snapshot.set(rel, { kind: 'file', content: readFileSync(full) })
      }
    }
  }
  walk(root, '')
  return snapshot
}

function restoreTree(root: string, snapshot: TreeSnapshot | null): void {
  rmSync(root, { recursive: true, force: true })
  if (!snapshot) return
  mkdirSync(root, { recursive: true })
  for (const [rel, entry] of snapshot) {
    const full = join(root, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    if (entry.kind === 'file') writeFileSync(full, entry.content)
    else symlinkSync(entry.target, full)
  }
}

function assertTaskSnapshotsMatch(source: Map<string, string>, target: Map<string, string>): void {
  if (source.size !== target.size) {
    throw new Error('Workstream migration failed: task content conflict')
  }
  for (const [id, content] of source) {
    if (target.get(id) !== content) {
      throw new Error('Workstream migration failed: task content conflict')
    }
  }
}

export class WorkstreamBridge {
  private readonly hostReads = new ReadGate<void>()
  private readonly tools = new Map<string, Map<string, ReturnType<typeof createProjectTools>>>()
  private readonly watcher: WorkstreamWatcher
  private active: string | null = null

  private known = new Map<string, string>()

  constructor(private readonly db: RailDatabase, emit: (event: WorkstreamUpdate) => void,
    private readonly registries = registryDirs,
    private readonly chooseAccount?: (target: string, logins: string[]) => string | undefined) {
    this.watcher = new WorkstreamWatcher(emit)
    this.known = knownRoots(this.registries())
    this.refreshProjects()
  }

  listLocalProjects(): WorkstreamProject[] {
    this.known = knownRoots(this.registries())
    this.refreshProjects()
    const paths = this.db.listRepoLocalPaths()
    return this.registeredProjects(paths).map(project => this.withBoard(project, paths))
  }

  private withBoard(project: WorkstreamProject, paths: Record<string, string>): WorkstreamProject {
    try {
      const fallback = Object.keys(paths).find(repo => paths[repo] === project.workspaceRoot)
      const { state, native, hostBoard, active } = localSources(project.workspaceRoot, fallback)
      const name = project.source === 'github' && typeof state?.title === 'string' ? state.title : project.name
      // Keep the last confirmed identity even when the checkout later disappears.
      if (state) {
        const identity: RecoveryIdentity = { name, native, board: hostBoard, active: !!active,
          autoSyncOnTaskUpdate: (state.githubProject ?? state.rail)?.autoSyncOnTaskUpdate }
        const value = JSON.stringify(identity)
        for (const repo of hostBoard?.repo ? [undefined, hostBoard.repo] : [undefined]) {
          const key = identityKey(project.workspaceRoot, repo)
          if (this.db.getSetting(key, '') !== value) this.db.setSetting(key, value)
        }
      }
      if (hostBoard) hostBoard.accountLogin = this.db.getSetting(hostEntry(hostBoard), '') || undefined
      project = { ...project, name, hostBoard,
        native: !this.hidden(project.workspaceRoot) && (native || (project.source === 'local' && !project.known)) }
      if (!active) return project
      const path = paths[normalizeRepoKey(active.repo)]
      if (path && projectRoot(path) === project.workspaceRoot) return { ...project, board: { ...active, path } }
    } catch {
      // An unreadable state file must never replace the remote board.
    }
    return project
  }

  private registeredRoots(): Set<string> {
    const roots = new Set<string>()
    const add = (path: string | undefined) => {
      if (!path) return
      roots.add(path)
      try { roots.add(projectRoot(path)) } catch { /* a missing or invalid root still owns its registered path */ }
    }
    for (const path of this.known.keys()) add(path)
    for (const path of knownRoots(this.registries()).keys()) add(path)
    for (const project of this.db.listLocalWorkstreamProjects()) add(project.workspaceRoot)
    for (const path of Object.values(this.db.listRepoLocalPaths())) add(path)
    return roots
  }

  registeredWorkspaceRoots(): string[] {
    this.known = knownRoots(this.registries())
    return [...this.registeredRoots()]
  }

  private registeredProjects(paths = this.db.listRepoLocalPaths()): WorkstreamProject[] {
    const projects = new Map<string, WorkstreamProject>()
    const add = (project: WorkstreamProject) => {
      try {
        const workspaceRoot = projectRoot(project.workspaceRoot)
        if (!projects.has(workspaceRoot)) projects.set(workspaceRoot, { ...project, workspaceRoot })
      } catch {
        // A disconnected volume or invalid binding must not hide other projects.
      }
    }
    for (const project of this.db.listLocalWorkstreamProjects()) add({ ...project, source: 'local' })
    for (const [name, workspaceRoot] of Object.entries(paths)) {
      add({ workspaceRoot, name, source: 'github' })
    }
    for (const [path, name] of this.known) {
      try {
        const workspaceRoot = projectRoot(path)
        if (projects.has(workspaceRoot)) continue
        const state = localState(workspaceRoot)
        if (state && (!this.hidden(workspaceRoot) || localSources(workspaceRoot).hostBoard)) projects.set(workspaceRoot, {
          workspaceRoot, source: 'local', known: true, addedAt: '', lastOpenedAt: '',
          name: typeof state.title === 'string' && state.title.trim() || name
        })
      } catch { /* unavailable roots are handled by path recovery */ }
    }
    return [...projects.values()]
  }

  private registered(path: string, boardId?: string): WorkstreamProject {
    const root = projectRoot(path)
    const paths = this.db.listRepoLocalPaths()
    const project = this.registeredProjects(paths).find(p => p.workspaceRoot === root)
    if (!project) throw new Error('Unregistered workspace')
    // Recheck on IPC as a checkout may have been rebound since the last renderer snapshot.
    if (boardId !== undefined) {
      const scoped = this.withBoard(project, paths)
      if (scoped.hostBoard && boardId === hostEntry(scoped.hostBoard)) return scoped
      const board = this.db.listProjects().find(p => p.id === boardId)
      if (!board || !workspaceForBoard(board, paths, [scoped])) {
        throw new Error('Workspace board changed')
      }
    }
    return project
  }

  refreshProjects(): void {
    const roots = this.registeredProjects().map(p => p.workspaceRoot)
    if (this.active && !roots.includes(this.active)) this.watchProject(null)
    for (const root of this.tools.keys()) if (!roots.includes(root)) this.tools.delete(root)
    this.watcher.watchInbox(roots)
  }

  private hidden(path: string): boolean {
    return this.db.getSetting('hiddenLocal:' + path, '') === '1'
  }

  private identity(path: string, repo?: string): RecoveryIdentity | undefined {
    const saved = this.db.getSetting(identityKey(path, repo), '') ||
      (repo && this.db.getSetting(identityKey(path), ''))
    if (!saved) return
    try { return JSON.parse(saved) } catch { return undefined }
  }

  private missing(): Omit<PathRecovery, 'candidates'>[] {
    const missing: Omit<PathRecovery, 'candidates'>[] = []
    const roots = new Map(this.known)
    for (const p of this.db.listLocalWorkstreamProjects()) roots.set(p.workspaceRoot, p.name)
    for (const [path, name] of roots) {
      if (this.hidden(path)) continue
      try {
        const root = projectRoot(path)
        if (this.known.has(path) && !localState(root)) missing.push({ path, name })
      } catch { missing.push({ path, name }) }
    }
    for (const [repo, path] of Object.entries(this.db.listRepoLocalPaths())) {
      const previous = missing.find(p => p.path === path && !p.repo)
      if (previous) {
        previous.repo = repo
        continue
      }
      try {
        const root = projectRoot(path)
        // A legacy Git checkout alone has no Workstream entry until the user confirms it.
        if (!localState(root) || (!lstatSync(join(root, '.git'), { throwIfNoEntry: false }) &&
            localSources(root).hostBoard?.repo.toLowerCase() !== repo)) throw new Error('Missing checkout')
      } catch {
        missing.push({ path, name: this.identity(path, repo)?.name ?? repo, repo })
      }
    }
    for (const entry of missing) {
      entry.repo ??= this.identity(entry.path)?.board?.repo.toLowerCase() || undefined
    }
    return missing
  }

  private recoveryTarget({ path, repo }: Pick<PathRecovery, 'path' | 'repo'>) {
    const prior = this.identity(path, repo)?.board
    // Historical tasks identify a source, but not necessarily the board it came from.
    const reliable = prior && (prior.id?.trim() ||
      (prior.owner?.trim() && Number.isSafeInteger(prior.number) && prior.number > 0))
    const saved = reliable ? { ...prior, repo: prior.repo || repo || '' } : undefined
    const projects = this.db.listProjects()
    // Reject a path-only legacy identity or a board whose cached repository has since changed.
    const cachedRepo = saved && projects.find(p => saved.id ? p.id === saved.id :
      p.number === saved.number && boardOwner(p)?.toLowerCase() === saved.owner?.toLowerCase()
    )?.defaultRepoNameWithOwner
    if (repo && [prior?.repo, cachedRepo].some(name => name && name.toLowerCase() !== repo)) {
      return { board: undefined, cached: undefined, unresolved: true }
    }
    const cached = saved ? projects.find(p => !p.closed && matchesBoard(p, saved))
      : repo ? uniqueCachedBoard(projects, repo, prior?.number) : undefined
    // Without a cache, only an unchanged numbered record carrying its old root proves a move.
    const moved = cached === undefined && repo && prior?.number ? { ...prior, repo, originalRoot: path } : undefined
    const board = saved ?? (cached && repo ? {
      id: cached.id, number: cached.number, owner: boardOwner(cached), repo, fromCache: true
    } : moved)
    return { board, cached, unresolved: !!(repo || prior) && !board }
  }

  // Upgrades can have a cached board but no previous checkout. Scan once for all such repos.
  private unmappedBoards(paths = this.db.listRepoLocalPaths()) {
    return this.db.listProjects().filter(p => !p.closed && p.defaultRepoNameWithOwner &&
      !paths[p.defaultRepoNameWithOwner.toLowerCase()])
  }

  private firstBoard(directory: ProjectDirectory, projects: RailProject[]) {
    const { binding, repo } = directory
    if (!repo || (directory.initialized && !binding)) return
    const candidates = binding?.id || binding?.owner ? projects.filter(p => matchesBoard(p, binding)) : projects
    const board = uniqueCachedBoard(candidates, repo, binding?.number)
    if (board) return { path: '', repo, name: board.title, cached: board }
  }

  async recoveries(): Promise<PathRecovery[]> {
    const paths = this.db.listRepoLocalPaths()
    const knownSet = new Set(this.registeredWorkspaceRoots())
    for (const project of this.registeredProjects(paths)) {
      if (!this.identity(project.workspaceRoot)) this.withBoard(project, paths)
      knownSet.add(project.workspaceRoot)
    }
    const known = [...knownSet]
    const result: PathRecovery[] = []
    for (const entry of this.missing()) {
      const { board, unresolved } = this.recoveryTarget(entry)
      if (unresolved) entry.bindingConflict = true
      const candidates = unresolved ? [] : await recoveryCandidates(entry, known, undefined, board,
        () => { entry.bindingConflict = true })
      const accountLogin = board && 'accountLogin' in board ? board.accountLogin : undefined
      const publicBoard = board && (board.id || board.number || board.owner)
        ? {
            id: board.id,
            number: board.number,
            ...(board.owner ? { owner: board.owner } : {}),
            ...(accountLogin ? { accountLogin } : {}),
            repo: board.repo
          }
        : undefined
      result.push({ ...entry, candidates, ...(publicBoard ? { board: publicBoard } : {}) })
    }
    const unmapped = this.unmappedBoards(paths)
    if (unmapped.length) {
      for await (const directory of recoveryDirectories(known)) {
        const match = this.firstBoard(directory, unmapped)
        if (!match) continue
        const { repo } = match
        let entry = result.find(e => e.repo === repo)
        if (entry?.path) continue
        if (!entry) {
          entry = { path: '', repo, name: repo, candidates: [] }
          result.push(entry)
        }
        if (entry.candidates.length < 5) entry.candidates.push(directory.root)
      }
    }
    return result
  }

  async repair(path: string, replacement: string, repo?: string): Promise<void> {
    const directory = await inspectDirectory(replacement)
    const first = path === '' ? this.firstBoard(directory, this.unmappedBoards()) : undefined
    const entries = first ? [first] : this.missing().filter(p => p.path === path)
    const old = !repo && entries.length === 1 ? entries[0] : entries.find(p => p.repo === repo?.toLowerCase())
    repo = old?.repo
    if (!old || (directory.root === path && (!repo || directory.initialized))) throw new Error('Stale or mismatched path')
    const root = directory.root
    const local = this.db.listLocalWorkstreamProjects().find(p => p.workspaceRoot === path)
    const previous = this.identity(path, repo)
    const { board: saved, cached: board, unresolved } = first
      ? { board: undefined, cached: first.cached, unresolved: false } : this.recoveryTarget(old)
    if (unresolved || !recoveryBindingMatches(directory, saved)) throw new Error('Rebind required')
    if (repo && (directory.binding?.repo.toLowerCase() ?? directory.repo) !== repo) throw new Error('Stale or mismatched path')
    const title = previous?.name ?? local?.name ?? old.name
    const existing = localState(root)
    const freshClone = !lstatSync(join(root, DATA_DIR), { throwIfNoEntry: false })
    const store = this.openStore(root)
    if (!existing) {
      // Never replace unreadable state or guess between unrelated cached boards.
      if (store.isInitialized()) throw new Error('Rebind required')
      if (repo) {
        const config = board
          ? boardConfig(board, this.db.listProjectFields(), repo, board.accountLogin)
          : saved?.number && saved.repo.toLowerCase() === repo
            ? { enabled: true, owner: repo.split('/')[0], repo: repo.split('/')[1], projectOwner: saved.owner,
                projectId: saved.id || undefined, projectNumber: saved.number, autoSyncOnTaskUpdate: true }
            : undefined
        if (!config) throw new Error('Rebind required')
        config.autoSyncOnTaskUpdate = previous?.autoSyncOnTaskUpdate ?? config.autoSyncOnTaskUpdate
        store.bindGitHubProject(config, title === repo && board ? board.title : title)
        if (previous?.native) {
          store.saveState({ hasNativeSource: true, taskSource: previous.active ? 'github_project' : 'native',
            githubProject: { ...config, enabled: previous.active } })
        }
      } else if (previous?.native || local) {
        store.initializeProject(title)
      } else throw new Error('Rebind required')
    } else {
      if (repo && !directory.binding) throw new Error('Rebind required')
      store.saveState({})
    }

    const restored = store.getState()
    const boundRepo = repo || directory.binding?.repo.toLowerCase()
    const registeredPath = boundRepo && this.db.getRepoLocalPath(boundRepo)
    if (boundRepo && (!registeredPath || registeredPath === path || registeredPath === root)) {
      this.db.setRepoLocalPath(boundRepo, root)
      // A moved workspace can contain newer tasks and columns than the desktop cache.
      if (freshClone && board) publishBoardTasks(this.db, board)
    }
    if (local || !boundRepo) this.addLocalProject(root, local?.name ?? restored.title ?? title)
    if (path && path !== root && repo) this.db.setSetting(identityKey(path, repo), '')
    const lastRepo = this.identity(path)?.board?.repo?.toLowerCase()
    if (path && path !== root && (!lastRepo || lastRepo === boundRepo)) {
      for (const registry of this.registries()) {
        relocateKnownProject(registry, path, root, restored.title || title)
      }
      this.removeLocalProject(path)
      this.db.setSetting(identityKey(path), '')
    }
    this.known = knownRoots(this.registries())
    this.refreshProjects()
  }

  // Explicit relocation also accepts a still-valid original directory and never
  // rewrites known-project registrations or the DB until target identity checks pass.
  async relocate(input: LocalRelocationInput): Promise<string> {
    if (!input || typeof input !== 'object') throw new Error('Invalid relocation request')
    const replacement = typeof input.replacement === 'string' ? input.replacement.trim() : ''
    if (!replacement) throw new Error('Missing target directory')
    const directory = await inspectDirectory(replacement)
    const root = directory.root

    const rawCurrent = typeof input.currentPath === 'string' ? input.currentPath.trim() : ''
    let path = ''
    if (rawCurrent) {
      try { path = projectRoot(rawCurrent) } catch { path = rawCurrent }
    }
    if (path && path === root) throw new Error('Target is already the current directory')

    const registeredRoots = new Set(this.registeredWorkspaceRoots())
    if (root !== path && registeredRoots.has(root)) {
      throw new Error('Target belongs to another project')
    }
    const targetDataPath = join(root, DATA_DIR)
    let targetEmptyDataDir = false
    let targetHasData = false
    if (lstatSync(targetDataPath, { throwIfNoEntry: false })) {
      if (localState(root)) {
        targetHasData = true
      } else {
        if (readdirSync(targetDataPath).length > 0) throw new Error('Unreadable Workstream state')
        targetEmptyDataDir = true
      }
    }

    const requestedRepo = typeof input.repo === 'string' ? normalizeRepoKey(input.repo.trim()) : ''
    const boardRepo = typeof input.board?.repo === 'string' ? normalizeRepoKey(input.board.repo.trim()) : ''
    const explicitRepo = requestedRepo || boardRepo
    const requestedTitle = typeof input.title === 'string' ? input.title.trim() : ''

    let sourceDirectory: ProjectDirectory | undefined
    let sourceState: ReturnType<typeof localState>
    let targetState: ReturnType<typeof localState>
    if (path) {
      let sourceExists = false
      try {
        sourceExists = Boolean(lstatSync(path, { throwIfNoEntry: false }))
      } catch {
        sourceExists = true
      }
      if (sourceExists) {
        // A missing source directory is distinct from an unreadable one: never treat
        // a failed inspection (for example a feature branch checkout) as empty data.
        sourceDirectory = await inspectDirectory(path)
        if (sourceDirectory.initialized) {
          sourceState = localState(path)
          if (!sourceState) throw new Error('Unreadable Workstream state')
          if (!registeredRoots.has(path)) throw new Error('Source belongs to another project')
          if (explicitRepo && sourceDirectory.repo &&
              normalizeRepoKey(sourceDirectory.repo) !== explicitRepo) {
            throw new Error('Repository mismatch')
          }
        } else {
          const sourceData = join(path, DATA_DIR)
          const sourceDataStat = lstatSync(sourceData, { throwIfNoEntry: false })
          if (sourceDataStat &&
              (!sourceDataStat.isDirectory() || readdirSync(sourceData).length > 0)) {
            throw new Error('Unreadable Workstream state')
          }
        }
      }
    }

    const local = path
      ? this.db.listLocalWorkstreamProjects().find((project) => project.workspaceRoot === path)
      : undefined
    const previous = explicitRepo ? this.identity(path, explicitRepo) : undefined
    const previousAny = path ? this.identity(path) : undefined
    const title =
      sourceState?.title?.trim() ||
      requestedTitle ||
      sourceDirectory?.name?.trim() ||
      previous?.name ||
      local?.name ||
      basename(root)

    const sourceBoard = normalizeBoardInput(
      sourceDirectory?.binding ?? previous?.board ?? previousAny?.board,
      sourceDirectory?.repo ?? explicitRepo
    )
    const inputBoard = normalizeBoardInput(input.board, explicitRepo)
    const expectedBoard = hasBoardIdentity(inputBoard)
      ? inputBoard
      : hasBoardIdentity(sourceBoard)
        ? sourceBoard
        : inputBoard
    const sourceRepo = explicitRepo ||
      sourceDirectory?.repo?.toLowerCase() ||
      sourceBoard?.repo?.toLowerCase() ||
      ''

    if (sourceDirectory?.initialized && hasBoardIdentity(inputBoard) &&
        !recoveryBindingMatches(sourceDirectory, inputBoard)) {
      throw new Error('Board mismatch')
    }
    if (explicitRepo && sourceDirectory?.initialized && hasBoardIdentity(expectedBoard)) {
      if (!recoveryBindingMatches(sourceDirectory, expectedBoard)) throw new Error('Board mismatch')
    }
    if (path && sourceDirectory?.initialized && requestedTitle) {
      const aliases = new Set<string>()
      const addAlias = (value: unknown) => {
        if (typeof value === 'string' && value.trim()) aliases.add(value.trim())
      }
      addAlias(sourceState?.title)
      addAlias(sourceDirectory.name)
      addAlias(local?.name)
      addAlias(previous?.name)
      addAlias(previousAny?.name)
      addAlias(basename(path))
      for (const [knownPath, knownName] of this.known) {
        if (knownPath === path || knownPath === rawCurrent) {
          addAlias(knownName)
          continue
        }
        try {
          if (projectRoot(knownPath) === path) addAlias(knownName)
        } catch { /* Ignore stale registry paths for other workspaces */ }
      }
      const boardProvesSource =
        hasBoardIdentity(inputBoard) &&
        recoveryBindingMatches(sourceDirectory, inputBoard)
      const cachedTitleProvesSource =
        boardProvesSource &&
        Boolean(inputBoard) &&
        this.db.listProjects().some(
          (project) => project.title.trim() === requestedTitle && matchesBoard(project, inputBoard!)
        )
      if (!aliases.has(requestedTitle) && !boardProvesSource && !cachedTitleProvesSource) {
        throw new Error('Source belongs to another project')
      }
    }

    if (explicitRepo) {
      const targetRepo = directory.repo?.toLowerCase() || directory.binding?.repo?.toLowerCase() || ''
      if (targetRepo !== explicitRepo ||
          (directory.binding?.repo && directory.binding.repo.toLowerCase() !== explicitRepo)) {
        throw new Error('Repository mismatch')
      }
      if (targetHasData) {
        if (hasBoardIdentity(expectedBoard)) {
          if (!recoveryBindingMatches(directory, expectedBoard)) throw new Error('Board mismatch')
        } else if (!directory.binding || directory.binding.repo.toLowerCase() !== explicitRepo) {
          throw new Error('Board mismatch')
        }
      }
    } else if (targetHasData) {
      targetState = localState(directory.root)
      if (!targetState) throw new Error('Unreadable Workstream state')
      const targetRepo = directory.repo?.toLowerCase() || directory.binding?.repo?.toLowerCase() || ''
      if (sourceRepo && targetRepo && targetRepo !== sourceRepo) throw new Error('Repository mismatch')
      if (hasBoardIdentity(sourceBoard)) {
        if (!recoveryBindingMatches(directory, {
          ...sourceBoard,
          repo: sourceBoard.repo || sourceRepo
        })) {
          throw new Error('Board mismatch')
        }
      } else if (directory.binding) {
        throw new Error('Board mismatch')
      }
      const targetTitle = typeof targetState.title === 'string' ? targetState.title.trim() : ''
      if (targetTitle && title && targetTitle !== title) {
        throw new Error('Target belongs to another project')
      }
      const targetRoot = typeof targetState.workspaceRoot === 'string' ? targetState.workspaceRoot.trim() : ''
      if (targetRoot && targetRoot !== path) {
        throw new Error('Target belongs to another project')
      }
      if (root !== path && this.db.listLocalWorkstreamProjects().some((project) => project.workspaceRoot === root)) {
        throw new Error('Target belongs to another project')
      }
    } else {
      const targetRepo = directory.repo?.toLowerCase() || directory.binding?.repo?.toLowerCase() || ''
      if (sourceRepo && targetRepo && targetRepo !== sourceRepo) {
        throw new Error('Repository mismatch')
      }
    }

    // Verify task content, source and plans before touching the target or registering it.
    const sourceTasks = path && sourceDirectory?.initialized ? readTaskSnapshots(path, sourceState) : null
    if (sourceTasks?.unreadable.length) throw new Error('Unreadable Workstream state')
    if (targetHasData) {
      const targetTasks = readTaskSnapshots(root, targetState)
      if (targetTasks.unreadable.length) throw new Error('Unreadable Workstream state')
      if (sourceDirectory?.initialized) {
        if (!sourceTasks) throw new Error('Unreadable Workstream state')
        assertTaskSnapshotsMatch(sourceTasks.tasks, targetTasks.tasks)
      } else if (sourceDirectory && targetTasks.tasks.size > 0) {
        throw new Error('Workstream migration failed: task content conflict')
      }
    }

    const registeredPath = explicitRepo ? this.db.getRepoLocalPath(explicitRepo) : null
    if (explicitRepo && registeredPath && registeredPath !== path && registeredPath !== root) {
      throw new Error('Repository already bound to another directory')
    }
    if (explicitRepo) {
      const conflicting = Object.entries(this.db.listRepoLocalPaths()).some(
        ([repo, bound]) => bound === root && normalizeRepoKey(repo) !== explicitRepo
      )
      if (conflicting) throw new Error('Target directory is bound to another repository')
    }

    const projects = this.db.listProjects()
    const cachedBoard = explicitRepo
      ? (hasBoardIdentity(expectedBoard)
          ? projects.find((project) => !project.closed && matchesBoard(project, expectedBoard!))
          : uniqueCachedBoard(projects, explicitRepo) ?? undefined)
      : undefined
    const autoSync = (sourceState?.githubProject ?? sourceState?.rail)?.autoSyncOnTaskUpdate ??
      previous?.autoSyncOnTaskUpdate

    const copiedSource = !targetHasData && Boolean(path && sourceDirectory?.initialized)
    if (targetHasData && explicitRepo && !directory.binding) throw new Error('Rebind required')

    let freshExplicitConfig: GitHubProjectConfig | undefined
    if (!targetHasData && !copiedSource && explicitRepo) {
      if (cachedBoard) {
        freshExplicitConfig = boardConfig(cachedBoard, this.db.listProjectFields(), explicitRepo, cachedBoard.accountLogin)
      } else if (expectedBoard && (expectedBoard.id || expectedBoard.number)) {
        const [owner, repoName] = explicitRepo.split('/')
        freshExplicitConfig = {
          ...defaultGitHubProjectConfig(),
          enabled: true,
          owner,
          repo: repoName,
          projectOwner: expectedBoard.owner || owner,
          ...(expectedBoard.id ? { projectId: expectedBoard.id } : {}),
          ...(expectedBoard.number ? { projectNumber: expectedBoard.number } : {}),
          autoSyncOnTaskUpdate: false
        }
      }
      if (!freshExplicitConfig) throw new Error('Rebind required')
      freshExplicitConfig.autoSyncOnTaskUpdate = autoSync ?? freshExplicitConfig.autoSyncOnTaskUpdate
    }
    const bindTitle = title === explicitRepo && cachedBoard ? cachedBoard.title : title

    const store = this.openStore(root)
    const statePath = join(targetDataPath, 'state.json')
    const tasksPath = join(targetDataPath, 'tasks')
    const targetStateBefore = targetHasData ? readFileSync(statePath) : null
    const targetTasksBefore = targetHasData ? snapshotTree(tasksPath) : null
    const registryBefore = new Map<string, Buffer | null>()
    const relocationRegistries = [...new Set([...this.registries(), store.pluginDataDir])]
    for (const dir of relocationRegistries) {
      for (const name of ['projects.json', 'active-orchestrators.json', 'conversation-workspaces.json']) {
        const file = join(dir, name)
        try {
          registryBefore.set(
            file,
            lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : null
          )
        } catch {
          registryBefore.set(file, null)
        }
      }
    }
    const repoBindingsBefore = this.db.listRepoLocalPaths()
    const localProjectsBefore = this.db.listLocalWorkstreamProjects()
    const settingKeys = new Set<string>()
    if (path) {
      settingKeys.add('hiddenLocal:' + path)
      settingKeys.add(identityKey(path))
      if (explicitRepo) settingKeys.add(identityKey(path, explicitRepo))
    }
    settingKeys.add('hiddenLocal:' + root)
    const ABSENT_SETTING = '\u0000rail-absent'
    const settingsBefore = new Map<string, string | null>()
    for (const key of settingKeys) {
      const value = this.db.getSetting(key, ABSENT_SETTING)
      settingsBefore.set(key, value === ABSENT_SETTING ? null : value)
    }
    const knownBefore = new Map(this.known)
    const gitExcludeBefore = snapshotGitExclude(root)

    try {
      if (targetEmptyDataDir) rmSync(targetDataPath, { recursive: true, force: true })
      if (copiedSource) {
        cpSync(join(path, DATA_DIR), targetDataPath, { recursive: true })
        ensureWorkstreamGitExclude(root)
        if (!localState(root)) throw new Error('Unreadable Workstream state')
      }
      if (!targetHasData && !copiedSource) {
        if (explicitRepo) {
          if (!freshExplicitConfig) throw new Error('Rebind required')
          store.bindGitHubProject(freshExplicitConfig, bindTitle)
          if (previous?.native) {
            store.saveState({
              hasNativeSource: true,
              taskSource: previous.active ? 'github_project' : 'native',
              githubProject: { ...freshExplicitConfig, enabled: previous.active }
            })
          }
        } else {
          store.initializeProject(title)
        }
      } else {
        store.saveState({})
      }

      if (!store.isInitialized() || !localState(root)) throw new Error('Unreadable Workstream state')
      const nextState = store.getState()
      if (!nextState || nextState.initialized === false || nextState.workspaceRoot !== root) {
        throw new Error('Workstream migration failed')
      }
      if (path && sourceDirectory?.initialized) {
        const sourceBinding = sourceState
          ? boardIdentity(sourceState, explicitRepo || sourceDirectory.repo || undefined)
          : undefined
        const targetBinding = boardIdentity(nextState, explicitRepo || sourceDirectory.repo || undefined)
        if (sourceBinding && hasBoardIdentity(sourceBinding) && !targetBinding) {
          throw new Error('Workstream migration failed')
        }
        if (!sourceTasks) throw new Error('Workstream migration failed')
        const restoredSnapshots = readTaskSnapshots(root, nextState)
        if (restoredSnapshots.unreadable.length) throw new Error('Unreadable Workstream state')
        assertTaskSnapshotsMatch(sourceTasks.tasks, restoredSnapshots.tasks)
      }

      const restored = store.getState()
      const restoredBoard = boardIdentity(restored, explicitRepo || sourceDirectory?.repo || undefined)
      const boundRepo = explicitRepo ||
        directory.binding?.repo?.toLowerCase() ||
        restoredBoard?.repo?.toLowerCase() ||
        null
      const registered = boundRepo ? this.db.getRepoLocalPath(boundRepo) : null
      if (boundRepo && (!registered || registered === path || registered === root)) {
        this.db.setRepoLocalPath(boundRepo, root)
        if (!targetHasData && !copiedSource && cachedBoard) publishBoardTasks(this.db, cachedBoard)
      }
      if (local || !boundRepo) {
        this.addLocalProject(root, local?.name ?? restored.title ?? title)
      }
      if (path && path !== root) {
        if (explicitRepo) this.db.setSetting(identityKey(path, explicitRepo), '')
        const lastRepo = this.identity(path)?.board?.repo?.toLowerCase()
        if (!lastRepo || lastRepo === boundRepo) {
          for (const registry of relocationRegistries) {
            relocateKnownProject(registry, path, root, restored.title || title)
          }
          this.removeLocalProject(path)
          this.db.setSetting(identityKey(path), '')
        }
      }
      this.known = knownRoots(relocationRegistries)
      this.refreshProjects()
    } catch (error) {
      try {
        if (targetHasData) {
          if (targetStateBefore) writeFileSync(statePath, targetStateBefore)
          restoreTree(tasksPath, targetTasksBefore)
        } else {
          rmSync(targetDataPath, { recursive: true, force: true })
          if (targetEmptyDataDir) mkdirSync(targetDataPath, { recursive: true })
        }
      } catch { /* Preserve the original failure when rollback cannot restore target data */ }
      if (gitExcludeBefore) {
        try {
          if (gitExcludeBefore.content === null) rmSync(gitExcludeBefore.path, { force: true })
          else writeFileSync(gitExcludeBefore.path, gitExcludeBefore.content)
        } catch { /* Preserve the original failure when rollback cannot restore git exclude */ }
      }
      for (const [file, content] of registryBefore) {
        try {
          if (content) writeFileSync(file, content)
          else rmSync(file, { force: true })
        } catch { /* Preserve the original failure when rollback cannot restore registries */ }
      }
      try {
        const currentBindings = this.db.listRepoLocalPaths()
        for (const key of new Set([...Object.keys(repoBindingsBefore), ...Object.keys(currentBindings)])) {
          if (repoBindingsBefore[key] !== currentBindings[key]) {
            this.db.setRepoLocalPath(key, repoBindingsBefore[key] ?? null)
          }
        }
        this.db.restoreLocalWorkstreamProjects(localProjectsBefore)
        for (const [key, value] of settingsBefore) {
          if (value === null) this.db.deleteSetting(key)
          else this.db.setSetting(key, value)
        }
        this.known = knownBefore
        this.refreshProjects()
      } catch { /* Preserve the original failure when rollback cannot restore database state */ }
      throw error
    }
    return root
  }

  async createPrivate(path: string, title: string, description?: string): Promise<WorkstreamProject> {
    const { root, initialized } = await inspectDirectory(path)
    if (!title.trim()) throw new Error('Invalid name')
    const store = this.openStore(root)
    if (!initialized) {
      if (store.isInitialized()) throw new Error('Unreadable Workstream state')
      store.initializeProject(title.trim())
    }
    // Adding the private entry is independent of the host's selected source and remote settings.
    store.saveState({ hasNativeSource: true,
      ...(description !== undefined && { description: description.trim() || undefined }) })
    return this.addLocalProject(root, title)
  }

  addLocalProject(path: string, name?: string): WorkstreamProject & { source: 'local' } {
    const root = projectRoot(path)
    if (this.hidden(root)) this.db.setSetting('hiddenLocal:' + root, '')
    const project = this.db.upsertLocalWorkstreamProject(root, name?.trim() || basename(root))
    this.refreshProjects()
    return { ...project, source: 'local' }
  }

  removeLocalProject(root: string): void {
    this.db.setSetting('hiddenLocal:' + root, '1')
    this.db.removeLocalWorkstreamProject(root)
    this.refreshProjects()
  }

  getGlobalInbox(): GlobalInbox {
    const items: GlobalInbox['items'] = []
    for (const { workspaceRoot, name: projectName } of this.registeredProjects()) {
      try {
        const inbox = readLocalInbox(workspaceRoot)
        if (!inbox.pendingQuestions.length && !inbox.attentionItems.length) continue
        const { hostBoard, current } = localSources(workspaceRoot)
        const target = (id?: string | null) => {
          const source = (id && taskRecord(workspaceRoot, id)?.taskSource) || current
          return source === 'github_project' && hostBoard ? hostEntry(hostBoard) : undefined
        }
        for (const q of inbox.pendingQuestions) items.push({ ...q, boardId: target(q.taskId), workspaceRoot, projectName, kind: 'question' })
        for (const a of inbox.attentionItems) items.push({ ...a, boardId: target(a.taskId), workspaceRoot, projectName, kind: 'attention' })
      } catch {
        // The directory may disappear between discovery and reading.
      }
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    return { totalPending: items.length, items }
  }

  private openStore(workspaceRoot: string, sourceView?: 'native' | 'github_project'): WorkstreamStore {
    return new WorkstreamStore({ workspaceRoot, sourceView, createIfMissing: false, followProjectHost: true })
  }

  getProjectBrief(path: string, boardId?: string): WorkstreamBrief {
    let workspaceRoot: string
    try {
      workspaceRoot = this.registered(path, boardId).workspaceRoot
    } catch {
      return buildWorkstreamBrief(undefined, false, typeof path === 'string' ? path : '')
    }
    const store = this.openStore(workspaceRoot, boardId ? 'github_project' : 'native')
    return buildWorkstreamBrief(store, this.tools.get(workspaceRoot)?.get(boardId ?? '')?.isSyncing())
  }

  resolveLocalPath(path: string, file: string, boardId?: string): string {
    const root = this.registered(path, boardId).workspaceRoot
    return checkFile(root, localFile(root, file), boardId)
  }

  private boardLogin(board: LocalBoard): string {
    const key = hostEntry(board)
    const mapped = boardAccountLogin(board, this.db.listProjects()) || this.db.getSetting(key, '')
    const owner = board.owner || board.repo.split('/')[0]
    const account = this.db.boardAccount(mapped || owner)
    if (account) {
      if (!account.enabled || account.retryAt) throw new Error('GitHub account disabled or paused')
      return account.login
    }
    if (mapped) throw new Error('GitHub account no longer registered')
    const available = this.db.listAccounts().filter(a => a.enabled && !this.db.boardAccount(a.login)?.retryAt)
      .map(a => a.login)
    if (!available.length) throw new Error('No enabled GitHub account available')
    const login = available.length === 1 ? available[0] : this.chooseAccount?.(owner, available)
    if (!login || !available.includes(login)) throw new Error('Select a GitHub authentication account')
    this.db.setSetting(key, login)
    return login
  }

  // Project tools outlive a single refresh. Recheck the login on every request, including retries.
  private authentication(root: string) {
    return (owner?: string) => {
      const state = localState(root)
      const board = state && boardIdentity(state)
      const login = this.boardLogin(board ?? { id: '', number: 0, repo: '', owner })
      return { login, token: this.db.getPatToken(login), path: GH_EXEC_ENV.PATH }
    }
  }

  async callTool(path: string, name: string, args: Record<string, unknown>, boardId?: string): Promise<UiToolResult> {
    try {
      const root = this.registered(path, boardId).workspaceRoot
      if (name === 'app_merge_pr' && !isPullRequestHeadOid(args.expectedHeadOid)) {
        throw new Error('Missing or invalid reviewed commit')
      }
      if (args.workspaceRoot !== undefined && args.workspaceRoot !== root) throw new Error('Workspace mismatch')
      if (name === 'app_refresh_github_tasks') {
        // Host-only entries have no desktop catalog. A refresh is a pull, never a push.
        const active = localSources(root).active
        if (!active || hostEntry(active) !== boardId) throw new Error('Inactive GitHub Project binding')
        this.boardLogin(active)
        const key = JSON.stringify([root, boardId])
        if (!this.hostReads.isFresh(key, MANUAL_REFRESH_COOLDOWN_MS)) {
          await this.hostReads.read(key, async () => {
            this.boardLogin(active)
            const sync = new GitHubProjectSync(this.openStore(root), this.authentication(root))
            const items = await sync.pullFromProject()
            const { errors } = sync.applyRemoteItems(items)
            if (errors.length) throw new Error(errors[0].error)
          })
        }
        return { structuredContent: {} }
      }
      if (name === 'app_trigger_github_sync' || name === 'app_list_github_projects' || name === 'app_bind_github_project') {
        const board = localSources(root).hostBoard
        if (board) this.boardLogin(board)
        else {
          const repo = (await inspectDirectory(root)).repo
          if (repo) this.boardLogin({ id: '', number: 0, repo: '', owner: repo.split('/')[0] })
        }
      }
      if (name === 'app_read_file') {
        const input = args.path ?? args.relativePath
        if (typeof input !== 'string') throw new Error('Expected a shared file path')
        const shared = join(root, DATA_DIR, 'shared')
        const file = checkFile(root, localFile(shared, input), boardId)
        if (statSync(file).size > 1024 * 1024) throw new Error('Shared file exceeds 1 MiB')
        const content = readFileSync(file, 'utf8')
        return { text: content, structuredContent: { path: file, content } }
      }
      // Binding changes and their first sync follow the real state, never the initiating tab.
      const binding = name === 'app_bind_github_project' || name === 'app_unbind_github_project'
      const key = binding ? 'binding' : boardId ?? ''
      const sources = this.tools.get(root) ?? new Map<string, ReturnType<typeof createProjectTools>>()
      let tools = sources.get(key)
      if (!tools) {
        tools = createProjectTools(this.openStore(root, binding ? undefined : boardId ? 'github_project' : 'native'),
          this.authentication(root))
        sources.set(key, tools)
        this.tools.set(root, sources)
      }
      const result = await tools.callTool(name, args)
      if (name === 'app_init_workstream' && !result.isError) this.watcher.projectInitialized(root)
      return { structuredContent: result.structuredContent, text: result.content[0]?.text, isError: result.isError }
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) }
    }
  }

  watchProject(path: string | null, boardId?: string): void {
    const project = path === null ? null : this.registered(path, boardId)
    if (project?.source === 'local' && !project.known) this.db.upsertLocalWorkstreamProject(project.workspaceRoot, project.name)
    this.active = project?.workspaceRoot ?? null
    this.watcher.watchProject(this.active, boardId)
  }

  dispose(): void {
    this.active = null
    this.watcher.dispose()
    this.tools.clear()
  }
}
