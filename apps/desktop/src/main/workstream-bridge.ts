import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  statSync,
  watch,
  type FSWatcher
} from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { createProjectTools } from '@rail/core/app-tools'
import { buildWorkstreamBrief, type WorkstreamBrief } from '@rail/core/brief'
import { INBOX_FILES, WorkstreamStore } from '@rail/core/storage'
import { readWorkspaceManifest, streamDirFor, workspaceDataDir } from '@rail/core/workstreams'
import type { UiToolResult } from '@rail/ui/bridge/types'
import type { AttentionItem, PendingQuestionSet } from '@rail/core/types'
import type { GlobalInbox, GlobalInboxItem, WorkstreamUpdate } from '../shared/types'
import type { RailDatabase } from './db'
import type { WorkspaceManager } from './workspace-manager'

const FORBIDDEN_GITHUB_PROJECT_TOOLS = new Set([
  'app_trigger_github_sync',
  'app_refresh_github_tasks',
  'app_list_github_projects',
  'app_bind_github_project',
  'app_unbind_github_project'
])

interface Subscription {
  close(): void
  checkInitialized?(): void
}

function readJsonFile<T>(file: string, fallback: T): T {
  try {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return fallback
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

function attentionPath(dir: string): string {
  const current = join(dir, 'attention-requests.json')
  return lstatSync(current, { throwIfNoEntry: false })?.isFile() ? current : join(dir, 'attention.json')
}

function streamDataDir(root: string, workstreamId?: string | null): string {
  const manifest = readWorkspaceManifest(root)
  if (!manifest) return workspaceDataDir(root)
  const id = workstreamId && manifest.streams.some((stream) => stream.id === workstreamId)
    ? workstreamId
    : manifest.activeWorkstreamId
  return streamDirFor(root, id)
}

/** Watches one local Workstream stream directory; no board queue concepts remain. */
export class WorkstreamWatcher {
  private inbox = new Map<string, Subscription>()
  private active?: Subscription

  constructor(private readonly emit: (event: WorkstreamUpdate) => void, private readonly delay = 150) {}

  private subscribe(
    workspaceRoot: string,
    scope: WorkstreamUpdate['scope'],
    workstreamId?: string
  ): Subscription | undefined {
    let timer: ReturnType<typeof setTimeout> | undefined
    let watcher: FSWatcher | undefined
    const close = () => {
      if (timer) clearTimeout(timer)
      watcher?.close()
      watcher = undefined
    }
    const notify = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        this.emit({
          workspaceRoot,
          scope,
          ...(workstreamId ? { workstreamId } : {}),
          changedAt: new Date().toISOString()
        })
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
      const dir = streamDataDir(workspaceRoot, workstreamId)
      const shouldKeep = (file: string | null): boolean => {
        if (!file) return true
        const normalized = file.replaceAll('\\', '/')
        if (/^(worktrees|locks)(\/|$)/.test(normalized)) return false
        if (scope === 'global_inbox') {
          const name = normalized.split('/').pop() ?? ''
          return normalized === 'state.json' || INBOX_FILES.includes(name)
        }
        return true
      }
      const attach = (): boolean => {
        if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false
        const next = watch(dir, { recursive: true, persistent: false }, (_, file) => {
          if (watcher !== next) return
          if (!shouldKeep(file ?? null)) return
          notify()
        })
        replace(next)
        return true
      }
      if (attach()) return { close }

      const checkInitialized = () => {
        try {
          if (watcher === parent && attach()) notify()
        } catch {
          // Keep the parent watch if the stream directory appears later.
        }
      }
      const parentDir = readWorkspaceManifest(workspaceRoot) ? workspaceDataDir(workspaceRoot) : workspaceRoot
      const parent = watch(parentDir, { persistent: false }, (_, file) => {
        if (!file || file === 'workstreams.json' || file === 'streams' || file === 'state.json') checkInitialized()
      })
      replace(parent)
      timer = setTimeout(checkInitialized, this.delay)
      return { close, checkInitialized }
    } catch {
      close()
      return undefined
    }
  }

  watchProject(root: string | null, workstreamId?: string): void {
    this.active?.close()
    this.active = root ? this.subscribe(root, 'project', workstreamId) : undefined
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
      try {
        const manifest = readWorkspaceManifest(root)
        const streams = manifest
          ? manifest.streams.filter((stream) => !stream.archived).map((stream) => stream.id)
          : [undefined]
        // Watch workspace data root once: it covers every stream's inbox queues.
        if (streams.length > 0) {
          const subscription = this.subscribeInboxWorkspace(root)
          if (subscription) this.inbox.set(root, subscription)
        }
      } catch {
        // Directory may disappear between discovery and watcher setup.
      }
    }
  }

  private subscribeInboxWorkspace(workspaceRoot: string): Subscription | undefined {
    let timer: ReturnType<typeof setTimeout> | undefined
    let watcher: FSWatcher | undefined
    const close = () => {
      if (timer) clearTimeout(timer)
      watcher?.close()
      watcher = undefined
    }
    const notify = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        this.emit({ workspaceRoot, scope: 'global_inbox', changedAt: new Date().toISOString() })
      }, this.delay)
    }
    const attach = (): boolean => {
      const dataDir = workspaceDataDir(workspaceRoot)
      if (!lstatSync(dataDir, { throwIfNoEntry: false })?.isDirectory()) return false
      const next = watch(dataDir, { recursive: true, persistent: false }, (_, file) => {
        if (watcher !== next) return
        if (!file) {
          notify()
          return
        }
        const normalized = file.replaceAll('\\', '/')
        if (/^(worktrees|locks)(\/|$)/.test(normalized)) return
        const name = normalized.split('/').pop() ?? ''
        if (name === 'state.json' || INBOX_FILES.includes(name) || normalized.endsWith('workstreams.json')) notify()
      })
      watcher?.close()
      watcher = next
      next.on('error', () => {
        if (watcher !== next) return
        close()
        this.inbox.delete(workspaceRoot)
      })
      return true
    }
    try {
      if (attach()) return { close }
      const parent = watch(workspaceRoot, { persistent: false }, (_, file) => {
        if (!file || file === '.workstream') attach()
      })
      watcher = parent
      timer = setTimeout(() => {
        if (watcher === parent) attach()
      }, this.delay)
      return { close }
    } catch {
      close()
      return undefined
    }
  }

  projectInitialized(root: string): void {
    this.inbox.get(root)?.checkInitialized?.()
    this.active?.checkInitialized?.()
  }

  dispose(): void {
    this.watchProject(null)
    for (const subscription of this.inbox.values()) subscription.close()
    this.inbox.clear()
  }
}

export class WorkstreamBridge {
  private watcher: WorkstreamWatcher
  private tools = new Map<string, ReturnType<typeof createProjectTools>>()

  constructor(
    private readonly db: RailDatabase,
    emit: (event: WorkstreamUpdate) => void,
    readonly manager: WorkspaceManager
  ) {
    this.watcher = new WorkstreamWatcher(emit)
  }

  listWorkspaces() {
    const workspaces = this.manager.listWorkspaces()
    this.watcher.watchInbox(workspaces.filter((workspace) => !workspace.missing).map((workspace) => workspace.root))
    return workspaces
  }

  private root(input: string): string {
    if (typeof input !== 'string' || !input.trim()) throw new Error('Invalid workspace path')
    const root = resolve(input)
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('Workspace directory does not exist')
    return realpathSync.native(root)
  }

  private openStore(root: string, workstreamId?: string): WorkstreamStore {
    const store = new WorkstreamStore({
      workspaceRoot: root,
      ...(workstreamId && workstreamId.trim() ? { workstreamId: workstreamId.trim() } : {}),
      createIfMissing: false,
      followProjectHost: true,
      sourceView: 'native'
    })
    return store
  }

  private toolsFor(root: string, workstreamId?: string): ReturnType<typeof createProjectTools> {
    const key = `${root}\u0000${workstreamId ?? ''}`
    let tools = this.tools.get(key)
    if (!tools) {
      tools = createProjectTools(this.openStore(root, workstreamId))
      this.tools.set(key, tools)
    }
    return tools
  }

  getProjectBrief(path: string, workstreamId?: string): WorkstreamBrief {
    let root: string
    try {
      root = this.root(path)
    } catch {
      return buildWorkstreamBrief(undefined, false, typeof path === 'string' ? path : '')
    }
    try {
      const store = this.openStore(root, workstreamId)
      const key = `${root}\u0000${workstreamId ?? ''}`
      return buildWorkstreamBrief(store, this.tools.get(key)?.isSyncing())
    } catch {
      return buildWorkstreamBrief(undefined, false, root)
    }
  }

  getGlobalInbox(): GlobalInbox {
    const items: GlobalInboxItem[] = []
    for (const workspace of this.listWorkspaces()) {
      if (workspace.missing) continue
      for (const stream of workspace.workstreams) {
        try {
          const dir = streamDataDir(workspace.root, stream.id)
          const questions = readJsonFile<PendingQuestionSet[]>(join(dir, 'pending-questions.json'), [])
          const attention = readJsonFile<AttentionItem[]>(attentionPath(dir), [])
          for (const question of questions) {
            if (question?.status !== 'pending') continue
            items.push({
              ...question,
              kind: 'question',
              workspaceRoot: workspace.root,
              workstreamId: stream.id,
              projectName: workspace.name
            })
          }
          for (const item of attention) {
            if (!item || item.dismissed) continue
            items.push({
              ...item,
              kind: 'attention',
              workspaceRoot: workspace.root,
              workstreamId: stream.id,
              projectName: workspace.name
            })
          }
        } catch {
          // A root can disappear between discovery and reading.
        }
      }
    }
    items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    return { totalPending: items.length, items }
  }

  private localFile(root: string, file: string, workstreamId?: string): string {
    if (typeof file !== 'string' || !file.trim()) throw new Error('Invalid local file path')
    const dir = streamDataDir(root, workstreamId)
    const candidate = resolve(root, file)
    if (!existsSync(candidate)) throw new Error('File not found')
    const real = realpathSync.native(candidate)
    if (!real.startsWith(root + sep) || !statSync(real).isFile()) throw new Error('Invalid local file path')
    // Never expose another stream's files through the active stream.
    const relativeToRoot = relative(root, real).replaceAll('\\', '/')
    const streamsMatch = /^\.workstream\/streams\/([^/]+)/.exec(relativeToRoot)
    if (streamsMatch) {
      const manifest = readWorkspaceManifest(root)
      const expectedDir = manifest ? streamDirFor(root, manifest.streams.some((s) => s.id === workstreamId)
        ? workstreamId!
        : manifest.activeWorkstreamId) : workspaceDataDir(root)
      if (!real.startsWith(realpathSync.native(expectedDir) + sep) && real !== realpathSync.native(expectedDir)) {
        throw new Error('File belongs to another workstream')
      }
    }
    if (!real.startsWith(realpathSync.native(dir) + sep) && real !== realpathSync.native(dir)) {
      // Shared root-level files inside the workspace are allowed only when not in another stream.
      if (streamsMatch && streamsMatch[1] !== (readWorkspaceManifest(root)?.streams.some((s) => s.id === workstreamId)
        ? workstreamId
        : readWorkspaceManifest(root)?.activeWorkstreamId)) {
        throw new Error('File belongs to another workstream')
      }
    }
    return real
  }

  async callTool(
    path: string,
    name: string,
    args: Record<string, unknown>,
    workstreamId?: string
  ): Promise<UiToolResult> {
    try {
      if (FORBIDDEN_GITHUB_PROJECT_TOOLS.has(name)) {
        throw new Error('GitHub project boards are not supported in Rail 2.0')
      }
      const root = this.root(path)
      if (name === 'app_merge_pr' && typeof args.expectedHeadOid !== 'string') {
        throw new Error('Missing reviewed commit')
      }
      if (args.workspaceRoot !== undefined && typeof args.workspaceRoot === 'string' &&
          resolve(args.workspaceRoot) !== root) {
        throw new Error('Workspace mismatch')
      }
      if (name === 'app_read_file') {
        const input = args.path ?? args.relativePath
        if (typeof input !== 'string') throw new Error('Expected a shared file path')
        const file = this.localFile(root, input, workstreamId)
        if (statSync(file).size > 1024 * 1024) throw new Error('Shared file exceeds 1 MiB')
        const fd = openSync(file, 'r')
        try {
          const buffer = Buffer.alloc(statSync(file).size)
          readSync(fd, buffer, 0, buffer.length, 0)
          const content = buffer.toString('utf8')
          return { text: content, structuredContent: { path: file, content } }
        } finally {
          closeSync(fd)
        }
      }
      const tools = this.toolsFor(root, workstreamId)
      const result = await tools.callTool(name, args)
      if (name === 'app_init_workstream' && !result.isError) this.watcher.projectInitialized(root)
      return {
        structuredContent: result.structuredContent,
        text: result.content[0]?.text,
        isError: result.isError
      }
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) }
    }
  }

  resolveLocalPath(path: string, file: string, workstreamId?: string): string {
    const root = this.root(path)
    return this.localFile(root, file, workstreamId)
  }

  watchProject(path: string | null, workstreamId?: string): void {
    if (path === null) {
      this.watcher.watchProject(null)
      return
    }
    try {
      const root = this.root(path)
      this.toolsFor(root, workstreamId)
      this.watcher.watchProject(root, workstreamId)
    } catch {
      this.watcher.watchProject(null)
    }
  }

  dispose(): void {
    this.watcher.dispose()
    this.tools.clear()
  }
}
