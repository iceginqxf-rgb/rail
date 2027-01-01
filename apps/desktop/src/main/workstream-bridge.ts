import { lstatSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { createProjectTools } from '@rail/core/app-tools'
import { buildWorkstreamBrief, type WorkstreamBrief } from '@rail/core/brief'
import { DATA_DIR } from '@rail/core/data-dir'
import { INBOX_FILES, readLocalBoardBinding, readLocalInbox, WorkstreamStore } from '@rail/core/storage'
import type { UiToolResult } from '@rail/ui/bridge/types'
import type { GlobalInbox, PathRecovery, WorkstreamProject, WorkstreamUpdate } from '../shared/types'
import { normalizeRepoKey } from '../shared/agent-dispatch'
import { workspaceForBoard } from '../shared/project-navigation'
import { isPullRequestHeadOid } from '../shared/helpers'
import type { RailDatabase } from './db'
import { inspectDirectory, knownRoots, localState, projectRoot, recoveryCandidates, registryDirs } from './local-projects'

function localFile(root: string, path: string): string {
  const file = realpathSync.native(resolve(root, path))
  if (!file.startsWith(root + sep) || !statSync(file).isFile()) throw new Error('Invalid project file')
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

  private subscribe(workspaceRoot: string, scope: WorkstreamUpdate['scope']): Subscription | undefined {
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
        this.emit({ workspaceRoot, scope, changedAt: new Date().toISOString() })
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
        const data = watch(dir, { recursive: scope === 'project', persistent: false }, (_, file) => {
          if (watcher !== data) return
          if (file && scope === 'global_inbox' && file !== 'state.json' && !INBOX_FILES.includes(file)) return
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

  watchProject(root: string | null): void {
    this.active?.close()
    this.active = root ? this.subscribe(root, 'project') : undefined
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

export class WorkstreamBridge {
  private readonly tools = new Map<string, ReturnType<typeof createProjectTools>>()
  private readonly watcher: WorkstreamWatcher
  private active: string | null = null

  private known = new Map<string, string>()

  constructor(private readonly db: RailDatabase, emit: (event: WorkstreamUpdate) => void,
    private readonly registries = registryDirs) {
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
      const board = readLocalBoardBinding(project.workspaceRoot)
      if (!board) {
        const state = localState(project.workspaceRoot)
        return state && !this.hidden(project.workspaceRoot)
          ? { ...project, native: true, name: project.source === 'github' && typeof state.title === 'string'
              ? state.title : project.name }
          : project
      }
      project = { ...project, hostBoard: board }
      // The registered path can be an alias of the canonical root (e.g. macOS temp directories).
      const path = paths[normalizeRepoKey(board.repo)]
      if (path && projectRoot(path) === project.workspaceRoot) return { ...project, board: { ...board, path } }
    } catch {
      // An unreadable state file must never replace the remote board.
    }
    return project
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
        if (projects.has(workspaceRoot) || this.hidden(workspaceRoot)) continue
        const state = localState(workspaceRoot)
        if (state) projects.set(workspaceRoot, {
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
      const board = this.db.listProjects().find(p => p.id === boardId)
      if (!board || !workspaceForBoard(board, paths, [this.withBoard(project, paths)])) {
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
      try {
        const root = projectRoot(path)
        if (!lstatSync(join(root, '.git'), { throwIfNoEntry: false })) throw new Error('Missing checkout')
      } catch { missing.push({ path, name: repo, repo }) }
    }
    return missing
  }

  async recoveries(): Promise<PathRecovery[]> {
    const known = this.registeredProjects().map(p => p.workspaceRoot)
    const result: PathRecovery[] = []
    for (const entry of this.missing()) {
      result.push({ ...entry, candidates: await recoveryCandidates(entry, known) })
    }
    return result
  }

  async repair(path: string, replacement: string, repo?: string): Promise<void> {
    const directory = await inspectDirectory(replacement)
    const old = this.missing().find(p => p.path === path && p.repo === repo)
    if (!old || directory.root === path || (repo && directory.repo !== repo)) throw new Error('Stale or mismatched path')
    if (repo) this.db.setRepoLocalPath(repo, directory.root)
    else {
      if (!localState(directory.root)) throw new Error('Missing Workstream state')
      this.addLocalProject(directory.root, old.name)
      this.removeLocalProject(path)
    }
    this.refreshProjects()
  }

  async createPrivate(path: string, title: string): Promise<WorkstreamProject> {
    const { root } = await inspectDirectory(path)
    if (!title.trim()) throw new Error('Invalid name')
    const store = this.openStore(root)
    if (!store.isInitialized()) store.initializeProject(title.trim())
    else if (store.getTaskSource() !== 'native') throw new Error('Active GitHub workspace')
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
        for (const q of inbox.pendingQuestions) items.push({ ...q, workspaceRoot, projectName, kind: 'question' })
        for (const a of inbox.attentionItems) items.push({ ...a, workspaceRoot, projectName, kind: 'attention' })
      } catch {
        // The directory may disappear between discovery and reading.
      }
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    return { totalPending: items.length, items }
  }

  private openStore(workspaceRoot: string): WorkstreamStore {
    return new WorkstreamStore({ workspaceRoot, createIfMissing: false, followProjectHost: true })
  }

  getProjectBrief(path: string, boardId?: string): WorkstreamBrief {
    let workspaceRoot: string
    try {
      workspaceRoot = this.registered(path, boardId).workspaceRoot
    } catch {
      return buildWorkstreamBrief(undefined, false, typeof path === 'string' ? path : '')
    }
    const store = this.openStore(workspaceRoot)
    return buildWorkstreamBrief(store, this.tools.get(workspaceRoot)?.isSyncing())
  }

  resolveLocalPath(path: string, file: string): string {
    return localFile(this.registered(path).workspaceRoot, file)
  }

  async callTool(path: string, name: string, args: Record<string, unknown>, boardId?: string): Promise<UiToolResult> {
    try {
      const root = this.registered(path, boardId).workspaceRoot
      if (name === 'app_merge_pr' && !isPullRequestHeadOid(args.expectedHeadOid)) {
        throw new Error('Missing or invalid reviewed commit')
      }
      if (args.workspaceRoot !== undefined && args.workspaceRoot !== root) throw new Error('Workspace mismatch')
      if (name === 'app_read_file') {
        const input = args.path ?? args.relativePath
        if (typeof input !== 'string') throw new Error('Expected a shared file path')
        const shared = join(root, DATA_DIR, 'shared')
        const file = localFile(shared, input)
        if (statSync(file).size > 1024 * 1024) throw new Error('Shared file exceeds 1 MiB')
        const content = readFileSync(file, 'utf8')
        return { text: content, structuredContent: { path: file, content } }
      }
      let tools = this.tools.get(root)
      if (!tools) {
        tools = createProjectTools(this.openStore(root))
        this.tools.set(root, tools)
      }
      const result = await tools.callTool(name, args)
      if (name === 'app_init_workstream' && !result.isError) this.watcher.projectInitialized(root)
      return { structuredContent: result.structuredContent, text: result.content[0]?.text, isError: result.isError }
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) }
    }
  }

  watchProject(path: string | null): void {
    const project = path === null ? null : this.registered(path)
    if (project?.source === 'local' && !project.known) this.db.upsertLocalWorkstreamProject(project.workspaceRoot, project.name)
    this.active = project?.workspaceRoot ?? null
    this.watcher.watchProject(this.active)
  }

  dispose(): void {
    this.active = null
    this.watcher.dispose()
    this.tools.clear()
  }
}
