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
import type { AttentionItem, PendingQuestionSet, TaskPriority, TaskRecord, TaskStatus } from '@rail/core/types'
import type {
  CreateLocalMilestoneInput,
  CreateLocalTaskInput,
  GlobalInbox,
  GlobalInboxItem,
  LinkedTaskIssueRef,
  LocalLedgerRecord,
  LocalProjectData,
  LocalTaskRow,
  LocalThreadPost,
  SetTaskParentInput,
  TaskIssueRow,
  UpdateLocalTaskInput,
  WorkstreamUpdate
} from '../shared/types'
import type { RailDatabase } from './db'
import type { WorkspaceManager } from './workspace-manager'

function toTaskIssueRow(task: {
  id: string
  title: string
  status: string
  updatedAt: string
  githubIssue?: { owner: string; repo: string; number: number; url: string } | null
}): TaskIssueRow {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    updatedAt: task.updatedAt,
    githubIssue: task.githubIssue
      ? {
          owner: task.githubIssue.owner,
          repo: task.githubIssue.repo,
          number: task.githubIssue.number,
          url: task.githubIssue.url
        }
      : null
  }
}

const FORBIDDEN_GITHUB_PROJECT_TOOLS = new Set([
  'app_trigger_github_sync',
  'app_refresh_github_tasks',
  'app_list_github_projects',
  'app_bind_github_project',
  'app_unbind_github_project'
])

const LOCAL_PRIORITIES = new Set<TaskPriority>(['Urgent', 'High', 'Medium', 'Low'])
const LOCAL_STATUSES = new Set<TaskStatus>([
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'staging',
  'done',
  'canceled'
])

function requireObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`Invalid ${label} request`)
  }
  return input as Record<string, unknown>
}

function requireLocalWorkspaceRoot(input: Record<string, unknown>): string {
  if (typeof input.workspaceRoot !== 'string' || !input.workspaceRoot.trim()) {
    throw new Error('Invalid workspace path')
  }
  return input.workspaceRoot
}

function optionalWorkstreamId(input: Record<string, unknown>): string | undefined {
  if (input.workstreamId === undefined || input.workstreamId === null) return undefined
  if (typeof input.workstreamId !== 'string') throw new Error('Invalid workstream ID')
  const trimmed = input.workstreamId.trim()
  return trimmed || undefined
}

function requireLocalTitle(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Task title is required')
  const title = value.trim()
  if (title.length > 240) throw new Error('Task title is too long')
  return title
}

function optionalPriority(value: unknown): TaskPriority | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !LOCAL_PRIORITIES.has(value as TaskPriority)) {
    throw new Error(`Invalid task priority: ${String(value)}`)
  }
  return value as TaskPriority
}

function optionalStatus(value: unknown): TaskStatus | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || !LOCAL_STATUSES.has(value as TaskStatus)) {
    throw new Error(`Invalid task status: ${String(value)}`)
  }
  return value as TaskStatus
}

function optionalNotes(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error('Task notes must be text')
  return value
}

function optionalTargetDate(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('Target date must be text')
  const trimmed = value.trim()
  return trimmed || null
}

function requireTaskId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid task ID')
  return value.trim()
}

function toLocalTaskRow(task: TaskRecord): LocalTaskRow {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority ?? null,
    parentTaskId: task.parentTaskId ?? null,
    fields: { ...(task.fields ?? {}) },
    notes: task.notes ?? '',
    stage: task.stage ?? null,
    links: Array.isArray(task.links) ? [...task.links] : [],
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  }
}

function toLocalLedger(ledger: ReturnType<WorkstreamStore['getLedger']>): LocalLedgerRecord {
  return {
    progressEstimate: ledger.progressEstimate,
    current: ledger.current,
    history: Array.isArray(ledger.history)
      ? ledger.history.map((entry) => ({ ts: entry.ts, text: entry.text }))
      : [],
    updatedAt: ledger.updatedAt
  }
}

function toLocalThread(post: ReturnType<WorkstreamStore['listThreadPosts']>[number]): LocalThreadPost {
  return {
    id: post.id,
    threadId: post.threadId,
    author: post.author,
    text: post.text,
    taskIds: Array.isArray(post.taskIds) ? [...post.taskIds] : [],
    createdAt: post.createdAt
  }
}

function readLocalProject(store: WorkstreamStore): LocalProjectData {
  const tasks = store.listTasks().tasks.map(toLocalTaskRow)
  const ledger = toLocalLedger(store.getLedger())
  const profile = store.getProfiles().defaultProfile
  const threads = store.readActiveSourceView(undefined, { brief: false }).threads.map(toLocalThread)
  return {
    tasks,
    ledger,
    threads,
    profile: profile
      ? {
          provider: profile.provider ?? null,
          model: profile.model ?? null,
          reasoningEffort: profile.reasoningEffort ?? null
        }
      : null
  }
}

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
  private activeTarget?: { root: string; workstreamId?: string }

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
    const normalizedWorkstreamId = workstreamId?.trim() || undefined
    if (root === null) {
      this.active?.close()
      this.active = undefined
      this.activeTarget = undefined
      return
    }
    if (
      this.active &&
      this.activeTarget?.root === root &&
      this.activeTarget.workstreamId === normalizedWorkstreamId
    ) {
      return
    }
    this.active?.close()
    this.activeTarget = { root, workstreamId: normalizedWorkstreamId }
    this.active = this.subscribe(root, 'project', normalizedWorkstreamId)
    if (!this.active) this.activeTarget = undefined
  }

  refreshProject(): void {
    const target = this.activeTarget
    if (!target) return
    this.active?.close()
    this.active = this.subscribe(target.root, 'project', target.workstreamId)
    if (!this.active) this.activeTarget = undefined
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
  private tools = new Map<string, {
    tools: ReturnType<typeof createProjectTools>
    signature: string
  }>()
  private layouts = new Map<string, string>()
  private activeWatch?: { root: string; workstreamId?: string }
  private readonly unsubscribeLayout: () => void

  constructor(
    private readonly db: RailDatabase,
    emit: (event: WorkstreamUpdate) => void,
    readonly manager: WorkspaceManager
  ) {
    this.watcher = new WorkstreamWatcher(emit)
    this.unsubscribeLayout = this.manager.onWorkspaceLayoutChanged((root) => {
      this.syncWorkspaceLayout(root)
    })
  }

  listWorkspaces() {
    const workspaces = this.manager.listWorkspaces()
    this.watcher.watchInbox(workspaces.filter((workspace) => !workspace.missing).map((workspace) => workspace.root))
    return workspaces
  }

  private canonicalRoot(input: string): string {
    const root = resolve(input)
    try {
      return realpathSync.native(root)
    } catch {
      return root
    }
  }

  private root(input: string): string {
    if (typeof input !== 'string' || !input.trim()) throw new Error('Invalid workspace path')
    const root = resolve(input)
    if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error('Workspace directory does not exist')
    return realpathSync.native(root)
  }

  private layoutSignature(root: string): string {
    try {
      const manifest = readWorkspaceManifest(root)
      if (!manifest) return 'legacy'
      return `multi:${manifest.activeWorkstreamId}:${manifest.streams
        .map((stream) => `${stream.id}:${stream.archived ? '1' : '0'}`)
        .join(',')}`
    } catch {
      return 'unreadable'
    }
  }

  private clearToolsForRoot(root: string): void {
    const prefix = `${root}\u0000`
    for (const key of [...this.tools.keys()]) {
      if (key.startsWith(prefix)) this.tools.delete(key)
    }
  }

  /**
   * Rebuild cached project tools and the active file watcher whenever the
   * workspace layout or active stream changes. Returns true when a change was
   * observed after the initial layout registration.
   */
  syncWorkspaceLayout(path: string, _workstreamId?: string): boolean {
    const root = this.canonicalRoot(path)
    const signature = this.layoutSignature(root)
    const previous = this.layouts.get(root)
    if (previous === signature) return false
    this.layouts.set(root, signature)
    this.clearToolsForRoot(root)
    if (previous !== undefined && this.activeWatch?.root === root) {
      this.watcher.refreshProject()
    }
    return previous !== undefined
  }

  private openStore(root: string, workstreamId?: string): WorkstreamStore {
    let manifest = (() => {
      try {
        return readWorkspaceManifest(root)
      } catch {
        return null
      }
    })()
    if (manifest) {
      // Existing multi-stream layouts still may contain old github_project tasks.
      // Normalize them before opening a native-source view so snapshots, activity,
      // and Issue linking all see the same task set as the workspace tree.
      manifest = this.manager.ensureLegacyLayoutMigrated(root) ?? manifest
    }
    const store = new WorkstreamStore({
      workspaceRoot: root,
      ...(workstreamId && workstreamId.trim() ? { workstreamId: workstreamId.trim() } : {}),
      createIfMissing: false,
      followProjectHost: true,
      // Legacy flat workspaces have a single source; keep their stored source
      // visible until the complete single-source migration normalizes it.
      ...(manifest ? { sourceView: 'native' as const } : {})
    })
    return store
  }

  private toolsFor(root: string, workstreamId?: string): ReturnType<typeof createProjectTools> {
    this.syncWorkspaceLayout(root, workstreamId)
    const key = `${root}\u0000${workstreamId ?? ''}`
    const signature = this.layouts.get(root) ?? this.layoutSignature(root)
    let entry = this.tools.get(key)
    if (!entry || entry.signature !== signature) {
      entry = {
        tools: createProjectTools(this.openStore(root, workstreamId)),
        signature
      }
      this.tools.set(key, entry)
    }
    return entry.tools
  }

  getProjectBrief(path: string, workstreamId?: string): WorkstreamBrief {
    let root: string
    try {
      root = this.root(path)
    } catch {
      return buildWorkstreamBrief(undefined, false, typeof path === 'string' ? path : '')
    }
    try {
      this.syncWorkspaceLayout(root, workstreamId)
      const store = this.openStore(root, workstreamId)
      const key = `${root}\u0000${workstreamId ?? ''}`
      return buildWorkstreamBrief(store, this.tools.get(key)?.tools.isSyncing())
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
      if (!result.isError) {
        if (name === 'app_init_workstream') this.watcher.projectInitialized(root)
        this.syncWorkspaceLayout(root, workstreamId)
      }
      return {
        structuredContent: result.structuredContent,
        text: result.content[0]?.text,
        isError: result.isError
      }
    } catch (error) {
      return { isError: true, text: error instanceof Error ? error.message : String(error) }
    }
  }

  private taskStore(root: string, workstreamId?: string): WorkstreamStore {
    this.manager.ensureLegacyLayoutMigrated(root)
    this.syncWorkspaceLayout(root, workstreamId)
    return this.openStore(root, workstreamId)
  }

  listTaskIssueRows(rootInput: string, workstreamId?: string): TaskIssueRow[] {
    const root = this.root(rootInput)
    const store = this.taskStore(root, workstreamId)
    return store.listTasks().tasks.map(toTaskIssueRow)
  }

  linkTaskIssue(
    rootInput: string,
    workstreamId: string | undefined,
    taskId: string,
    issue: LinkedTaskIssueRef
  ): TaskIssueRow {
    if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('Invalid task ID')
    if (!issue || typeof issue.owner !== 'string' || typeof issue.repo !== 'string' ||
        !Number.isSafeInteger(issue.number) || issue.number <= 0 ||
        typeof issue.url !== 'string' || !issue.url.startsWith('https://github.com/')) {
      throw new Error('Invalid GitHub Issue reference')
    }
    const root = this.root(rootInput)
    const store = this.taskStore(root, workstreamId)
    const updated = store.updateTask(taskId.trim(), {
      githubIssue: {
        owner: issue.owner,
        repo: issue.repo,
        number: issue.number,
        url: issue.url
      }
    })
    return toTaskIssueRow(updated)
  }

  unlinkTaskIssue(
    rootInput: string,
    workstreamId: string | undefined,
    taskId: string
  ): TaskIssueRow {
    if (typeof taskId !== 'string' || !taskId.trim()) throw new Error('Invalid task ID')
    const root = this.root(rootInput)
    const store = this.taskStore(root, workstreamId)
    const updated = store.updateTask(taskId.trim(), { githubIssue: null })
    return toTaskIssueRow(updated)
  }

  getLocalProject(rootInput: string, workstreamId?: string): LocalProjectData {
    const root = this.root(rootInput)
    const store = this.taskStore(root, workstreamId)
    return readLocalProject(store)
  }

  createLocalMilestone(input: CreateLocalMilestoneInput): LocalTaskRow {
    const raw = requireObject(input, 'milestone')
    const root = this.root(requireLocalWorkspaceRoot(raw))
    const store = this.taskStore(root, optionalWorkstreamId(raw))
    const title = requireLocalTitle(raw.title)
    const notes = optionalNotes(raw.notes) ?? ''
    const targetDate = optionalTargetDate(raw.targetDate)
    const priority = optionalPriority(raw.priority)
    const fields: Record<string, string | number | boolean | string[]> = { milestone: true }
    if (targetDate) fields.targetDate = targetDate
    const created = store.createTask({
      title,
      notes,
      status: 'backlog',
      ...(priority ? { priority } : {}),
      fields
    })
    return toLocalTaskRow(created)
  }

  createLocalTask(input: CreateLocalTaskInput): LocalTaskRow {
    const raw = requireObject(input, 'task')
    const root = this.root(requireLocalWorkspaceRoot(raw))
    const store = this.taskStore(root, optionalWorkstreamId(raw))
    const title = requireLocalTitle(raw.title)
    const notes = optionalNotes(raw.notes) ?? ''
    const priority = optionalPriority(raw.priority)
    const status = optionalStatus(raw.status) ?? 'todo'
    let parentTaskId: string | null = null
    if (raw.parentTaskId !== undefined && raw.parentTaskId !== null) {
      parentTaskId = requireTaskId(raw.parentTaskId)
    }
    const created = store.createTask({
      title,
      notes,
      status,
      ...(priority ? { priority } : {}),
      parentTaskId
    })
    return toLocalTaskRow(created)
  }

  updateLocalTask(input: UpdateLocalTaskInput): LocalTaskRow {
    const raw = requireObject(input, 'task update')
    const root = this.root(requireLocalWorkspaceRoot(raw))
    const store = this.taskStore(root, optionalWorkstreamId(raw))
    const taskId = requireTaskId(raw.taskId)
    const patch: Parameters<WorkstreamStore['updateTask']>[1] = {}
    if (raw.title !== undefined) patch.title = requireLocalTitle(raw.title)
    if (raw.notes !== undefined) patch.notes = optionalNotes(raw.notes) ?? ''
    if (raw.status !== undefined) patch.status = optionalStatus(raw.status)
    if (raw.priority !== undefined) patch.priority = optionalPriority(raw.priority)
    if (raw.parentTaskId !== undefined) {
      patch.parentTaskId = raw.parentTaskId === null ? null : requireTaskId(raw.parentTaskId)
    }
    const fields: Record<string, string | number | boolean | string[] | null> = {}
    if (raw.targetDate !== undefined) {
      fields.targetDate = optionalTargetDate(raw.targetDate) ?? null
    }
    if (raw.milestone !== undefined) {
      if (typeof raw.milestone !== 'boolean') throw new Error('Invalid milestone flag')
      fields.milestone = raw.milestone ? true : null
    }
    if (Object.keys(fields).length > 0) patch.fields = fields
    if (Object.keys(patch).length === 0) {
      const existing = store.readTask(taskId)
      if (!existing) throw new Error(`Task ${taskId} not found`)
      return toLocalTaskRow(existing)
    }
    return toLocalTaskRow(store.updateTask(taskId, patch))
  }

  setTaskParent(input: SetTaskParentInput): LocalTaskRow {
    const raw = requireObject(input, 'task parent')
    const root = this.root(requireLocalWorkspaceRoot(raw))
    const store = this.taskStore(root, optionalWorkstreamId(raw))
    const taskId = requireTaskId(raw.taskId)
    let parentTaskId: string | null
    if (raw.parentTaskId === null) {
      parentTaskId = null
    } else {
      parentTaskId = requireTaskId(raw.parentTaskId)
    }
    const updated = store.updateTask(taskId, { parentTaskId })
    return toLocalTaskRow(updated)
  }

  resolveLocalPath(path: string, file: string, workstreamId?: string): string {
    const root = this.root(path)
    return this.localFile(root, file, workstreamId)
  }

  watchProject(path: string | null, workstreamId?: string): void {
    if (path === null) {
      this.activeWatch = undefined
      this.watcher.watchProject(null)
      return
    }
    try {
      const root = this.root(path)
      const normalizedWorkstreamId = workstreamId?.trim() || undefined
      if (
        this.activeWatch?.root !== root ||
        this.activeWatch.workstreamId !== normalizedWorkstreamId
      ) {
        this.activeWatch = { root, workstreamId: normalizedWorkstreamId }
      }
      this.syncWorkspaceLayout(root, normalizedWorkstreamId)
      this.toolsFor(root, normalizedWorkstreamId)
      this.watcher.watchProject(root, normalizedWorkstreamId)
    } catch {
      this.activeWatch = undefined
      this.watcher.watchProject(null)
    }
  }

  dispose(): void {
    this.unsubscribeLayout()
    this.watcher.dispose()
    this.tools.clear()
    this.layouts.clear()
    this.activeWatch = undefined
  }
}
