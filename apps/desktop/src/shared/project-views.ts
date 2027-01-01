import { isCompletedStatus, normalizeStatusKey } from './helpers'
import { boardAccountLogin, type KnownAccountRef } from './project-navigation'
import type {
  CompletedIssuesWindow,
  FilterOperator,
  IssueFilterCondition
} from './issue-filters'
import type {
  LocalBoard,
  ProjectFieldOption,
  ProjectViewMode,
  RailIssue,
  RailProject,
  WorkstreamProject
} from './types'

// M5.4 Views: pure view models shared by the desktop components and Node-safe tests.

export const PROJECT_ICON_IDS = [
  'cube',
  'terminal',
  'branch',
  'rocket',
  'layers',
  'compass',
  'chip',
  'star',
  'file',
  'bolt',
  'shield',
  'gear'
] as const

export type ProjectIconId = (typeof PROJECT_ICON_IDS)[number]

export const DEFAULT_PROJECT_ICON: ProjectIconId = 'cube'

export function isProjectIconId(value: unknown): value is ProjectIconId {
  return typeof value === 'string' && (PROJECT_ICON_IDS as readonly string[]).includes(value)
}

export function normalizeProjectIconId(value: unknown): ProjectIconId {
  return isProjectIconId(value) ? value : DEFAULT_PROJECT_ICON
}

export function parseProjectIcons(raw: string | null | undefined): Record<string, ProjectIconId> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, ProjectIconId> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key || !isProjectIconId(value)) continue
      out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

export function withProjectIcon(
  icons: Record<string, ProjectIconId>,
  projectId: string,
  iconId: ProjectIconId
): Record<string, ProjectIconId> {
  return { ...icons, [projectId]: iconId }
}

export function migrateProjectIconKey<T extends string>(
  icons: Record<string, T>,
  fromKey: string,
  toKey: string
): Record<string, T> {
  if (!fromKey || !toKey || fromKey === toKey || !(fromKey in icons)) return icons
  const next = { ...icons }
  if (!(toKey in next)) next[toKey] = next[fromKey]
  delete next[fromKey]
  return next
}

export function projectIconFor(
  icons: Record<string, string | undefined> | null | undefined,
  projectKey: string
): ProjectIconId {
  return normalizeProjectIconId(icons?.[projectKey])
}

const PROJECT_ACCENT_COLORS = ['#E5A00D', '#3E63DD', '#22A06B', '#E5484D', '#4B6E9B', '#F76B15']

export function projectAccentColor(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) | 0
  }
  return PROJECT_ACCENT_COLORS[Math.abs(hash) % PROJECT_ACCENT_COLORS.length]
}

type CachedProjectRef = Pick<RailProject, 'url' | 'accountLogin' | 'defaultRepoNameWithOwner'> &
  Partial<Pick<RailProject, 'id' | 'number'>>

type WorkspaceBoardRef = Pick<WorkstreamProject, 'hostBoard' | 'board'>

function boardOwnerFromUrl(url: string | undefined): string | null {
  const match = (url ?? '').trim().match(/github\.com\/(?:users|orgs)\/([^/]+)\/projects\/\d+/i)
  return match?.[1] ?? null
}

function workspaceBoard(workspace: WorkspaceBoardRef | null | undefined): LocalBoard | null {
  if (!workspace) return null
  return (workspace.hostBoard ?? workspace.board ?? null) as LocalBoard | null
}

function findCachedWorkspaceProject(
  workspace: WorkspaceBoardRef | null | undefined,
  projects: readonly CachedProjectRef[] = []
): CachedProjectRef | undefined {
  const board = workspaceBoard(workspace)
  if (!board) return undefined
  const boardId = board.id?.trim() ?? ''
  const boardNumber = Number.isFinite(board.number) ? board.number : 0
  const boardRepo = board.repo?.trim().toLowerCase() ?? ''
  const boardOwner = board.owner?.trim() || board.repo?.trim().split('/')[0]?.trim() || ''
  return projects.find((project) => {
    const projectUrl = project.url?.trim() ?? ''
    if (boardId && project.id?.trim() === boardId) return true
    if (!projectUrl) return false
    if (boardNumber > 0 && project.number !== boardNumber) return false
    if (boardRepo) {
      const repo = project.defaultRepoNameWithOwner?.trim().toLowerCase() ?? ''
      if (repo && repo !== boardRepo) return false
    }
    if (boardOwner) {
      const owner = (boardOwnerFromUrl(projectUrl) ?? project.accountLogin ?? '').trim().toLowerCase()
      if (owner && owner !== boardOwner.toLowerCase()) return false
    }
    return true
  })
}

function cachedWorkspaceProjectUrl(
  workspace: WorkspaceBoardRef | null | undefined,
  projects: readonly CachedProjectRef[] = []
): string | null {
  return findCachedWorkspaceProject(workspace, projects)?.url?.trim() || null
}

export function workspaceBoardUrl(
  workspace: WorkspaceBoardRef | null | undefined,
  projects: readonly CachedProjectRef[] = [],
  knownAccounts: readonly (KnownAccountRef | null | undefined)[] = []
): string | null {
  const board = workspaceBoard(workspace)
  if (!board) return null
  const cachedUrl = cachedWorkspaceProjectUrl(workspace, projects)
  if (cachedUrl) return cachedUrl
  const boardNumber = Number.isFinite(board.number) ? board.number : 0
  const boardOwner = board.owner?.trim() || board.repo?.trim().split('/')[0]?.trim() || ''
  if (!boardOwner || boardNumber <= 0) return null
  const account = (boardAccountLogin(board, projects, knownAccounts) ?? '').trim().toLowerCase()
  const ownerKind = account && account === boardOwner.toLowerCase() ? 'users' : 'orgs'
  return `https://github.com/${ownerKind}/${encodeURIComponent(boardOwner)}/projects/${boardNumber}`
}

export function localWorkspaceProject(
  workspace: WorkstreamProject,
  projects: readonly CachedProjectRef[] = [],
  knownAccounts: readonly (KnownAccountRef | null | undefined)[] = []
): RailProject {
  const local = workspace as { lastOpenedAt?: string; addedAt?: string }
  const url = workspaceBoardUrl(workspace, projects, knownAccounts) ?? ''
  const cached = findCachedWorkspaceProject(workspace, projects)
  const board = workspaceBoard(workspace)
  const boardNumber =
    typeof board?.number === 'number' && Number.isFinite(board.number) && board.number > 0
      ? board.number
      : 0
  const cachedNumber =
    typeof cached?.number === 'number' && Number.isFinite(cached.number) && cached.number > 0
      ? cached.number
      : 0
  const number = boardNumber || cachedNumber || 0
  const accountLogin =
    (board ? boardAccountLogin(board, projects, knownAccounts)?.trim() : undefined) ||
    cached?.accountLogin?.trim() ||
    ''
  return {
    id: workspace.workspaceRoot,
    accountLogin,
    number,
    title: workspace.name,
    shortDescription: '',
    url,
    closed: false,
    defaultRepoId: null,
    defaultRepoNameWithOwner: workspace.board?.repo ?? workspace.hostBoard?.repo ?? null,
    statusFieldId: null,
    priorityFieldId: null,
    updatedAt: local.lastOpenedAt || local.addedAt || '',
    itemCount: 0,
    syncedAt: null
  }
}

function resolvedWorkspaceProjectUrl(
  workspace: WorkspaceBoardRef | null | undefined,
  projects: readonly CachedProjectRef[],
  knownAccounts: readonly (KnownAccountRef | null | undefined)[],
  projectUrl: string | undefined
): string | null {
  const cached = cachedWorkspaceProjectUrl(workspace, projects)
  if (cached) return cached
  const board = workspaceBoard(workspace)
  const derived = workspaceBoardUrl(workspace, projects, knownAccounts)
  if (board && derived) {
    const owner = board.owner?.trim() || board.repo?.trim().split('/')[0]?.trim() || ''
    const account = (boardAccountLogin(board, projects, knownAccounts) ?? '').trim()
    if (owner && account && account.toLowerCase() === owner.toLowerCase()) return derived
  }
  return projectUrl?.trim() || derived
}

export function resolveProjectViewMode(input: {
  explicit?: ProjectViewMode | null
  taskSource?: string | null
  project?: Pick<RailProject, 'url' | 'accountLogin' | 'defaultRepoNameWithOwner'> | null
  workspace?: Pick<WorkstreamProject, 'source' | 'hostBoard' | 'board'> | null
}): ProjectViewMode {
  if (input.explicit === 'github' || input.explicit === 'private') return input.explicit
  if (input.taskSource === 'native') return 'private'
  if (input.taskSource === 'github_project') return 'github'
  if (
    input.workspace?.source === 'local' &&
    !input.workspace.hostBoard &&
    !input.workspace.board &&
    !input.project?.url
  ) {
    return 'private'
  }
  if (input.project?.url) return 'github'
  if (input.project?.accountLogin || input.project?.defaultRepoNameWithOwner) return 'github'
  return 'private'
}

export type ProjectModeLabelKey = 'overview.modeGitHub' | 'overview.modePrivate'

export function projectModeLabelKey(mode: ProjectViewMode): ProjectModeLabelKey {
  return mode === 'github' ? 'overview.modeGitHub' : 'overview.modePrivate'
}

export const ORCHESTRATOR_HOST_LABELS: Record<string, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'grok-bot': 'Grok Bot'
}

export function orchestratorHostLabel(host: string | null | undefined): string | null {
  const id = host?.trim()
  if (!id) return null
  return ORCHESTRATOR_HOST_LABELS[id] ?? id
}

export const WORKER_CLI_LABELS: Record<string, string> = {
  codex: 'Codex',
  droid: 'Factory Droid',
  pi: 'Pi',
  claude: 'Claude Code',
  antigravity: 'Antigravity'
}

export function workerCliLabel(provider: string | null | undefined): string | null {
  const id = provider?.trim()
  if (!id) return null
  return WORKER_CLI_LABELS[id] ?? id
}

export interface WorkerProfileLike {
  provider?: string | null
  model?: string | null
  reasoningEffort?: string | null
}

export interface WorkerProfileSummary {
  cli: string
  model: string
  text: string
}

export function formatWorkerProfileSummary(
  profile: WorkerProfileLike | null | undefined
): WorkerProfileSummary | null {
  if (!profile) return null
  const cli = workerCliLabel(profile.provider)
  if (!cli) return null
  const rawModel = (profile.model ?? '').trim()
  const model = rawModel && rawModel.toLowerCase() !== 'inherit' ? rawModel : ''
  return { cli, model, text: model ? `${cli} · ${model}` : cli }
}

export interface AutoSyncStatusLike {
  ready?: boolean
  hasWorkflow?: boolean
  projectNumberMatches?: boolean
}

export type AutoSyncState = 'off' | 'checking' | 'active' | 'enabling' | 'update' | 'enable'

export function resolveAutoSyncState(input: {
  repo?: string | null
  busy?: string | null
  status?: AutoSyncStatusLike | null
}): AutoSyncState {
  if (!input.repo) return 'off'
  if (input.busy === 'setting_up') return 'enabling'
  if (input.busy === 'checking' && !input.status) return 'checking'
  if (input.status?.ready) return 'active'
  if (input.status?.hasWorkflow && !input.status.projectNumberMatches) return 'update'
  return 'enable'
}

export function resolveHostAutoSyncState(input: {
  showGithub?: boolean
  enabled?: boolean
  autoSyncOnTaskUpdate?: boolean | null
  syncing?: boolean
}): AutoSyncState {
  if (!input.showGithub || !input.enabled) return 'off'
  if (input.autoSyncOnTaskUpdate === false) return 'off'
  return input.syncing ? 'checking' : 'active'
}

export interface OverviewConfigModel {
  mode: ProjectViewMode
  modeLabelKey: ProjectModeLabelKey
  orchestratorHost: string | null
  worker: WorkerProfileSummary | null
  showGithub: boolean
  repoNameWithOwner: string | null
  projectUrl: string | null
}

export function buildOverviewConfigModel(input: {
  project: Pick<RailProject, 'url' | 'accountLogin' | 'defaultRepoNameWithOwner'> &
    Partial<Pick<RailProject, 'id'>>
  workspace?: Pick<WorkstreamProject, 'source' | 'hostBoard' | 'board'> | null
  projects?: readonly CachedProjectRef[] | null
  knownAccounts?: readonly (KnownAccountRef | null | undefined)[] | null
  mode?: ProjectViewMode | null
  taskSource?: string | null
  orchestratorHost?: string | null
  profile?: WorkerProfileLike | null
}): OverviewConfigModel {
  const mode = resolveProjectViewMode({
    explicit: input.mode,
    taskSource: input.taskSource,
    project: input.project,
    workspace: input.workspace
  })
  const repoName =
    input.project.defaultRepoNameWithOwner ??
    input.workspace?.board?.repo ??
    input.workspace?.hostBoard?.repo ??
    null
  const showGithub = mode === 'github'
  const projectUrl = resolvedWorkspaceProjectUrl(
    input.workspace,
    input.projects ?? [],
    input.knownAccounts ?? [],
    input.project.url
  )
  return {
    mode,
    modeLabelKey: projectModeLabelKey(mode),
    orchestratorHost: orchestratorHostLabel(input.orchestratorHost),
    worker: formatWorkerProfileSummary(input.profile),
    showGithub,
    repoNameWithOwner: showGithub ? repoName || null : null,
    projectUrl: showGithub && projectUrl ? projectUrl : null
  }
}

export interface ViewerIdentity {
  mode: ProjectViewMode
  kind: 'github' | 'local'
  isLocal: boolean
  login: string | null
  avatarUrl: string | null
  username: string
  platform: string
  display: string
}

export function cleanLocalUsername(raw: string | null | undefined): string {
  return (raw ?? '').trim()
}

export function resolveViewerIdentity(input: {
  mode: ProjectViewMode
  login?: string | null
  avatarUrl?: string | null
  localUsername?: string | null
  platform?: string | null
}): ViewerIdentity {
  const platform = (input.platform ?? '').trim()
  if (input.mode === 'github') {
    const login = (input.login ?? '').trim()
    return {
      mode: 'github',
      kind: 'github',
      isLocal: false,
      login: login || null,
      avatarUrl: input.avatarUrl?.trim() || null,
      username: '',
      platform,
      display: login ? `@${login}` : ''
    }
  }
  const username = cleanLocalUsername(input.localUsername)
  return {
    mode: 'private',
    kind: 'local',
    isLocal: true,
    login: null,
    avatarUrl: null,
    username,
    platform,
    display: username
  }
}

export const STANDARD_STATUS_LABELS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  staging: 'Staging',
  done: 'Done',
  canceled: 'Canceled',
  duplicate: 'Duplicate'
}

export const STATUS_DISPLAY_ORDER = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'staging',
  'done',
  'canceled',
  'duplicate'
]

function displayOrderKey(entry: { key: string; label: string }): string {
  const fromKey = normalizeStatusKey(entry.key)
  if (STATUS_DISPLAY_ORDER.includes(fromKey)) return fromKey
  const fromLabel = normalizeStatusKey(entry.label)
  if (STATUS_DISPLAY_ORDER.includes(fromLabel)) return fromLabel
  return fromKey
}

export function statusDisplayLabel(statusName: string): string {
  const trimmed = statusName.trim()
  if (!trimmed) return STANDARD_STATUS_LABELS.todo
  const key = normalizeStatusKey(trimmed)
  return STANDARD_STATUS_LABELS[key] ?? trimmed
}

export function statusColorFor(key: string, label?: string): string {
  const candidates = [normalizeStatusKey(key), normalizeStatusKey(label ?? '')]
  for (const keyName of candidates) {
    if (keyName === 'backlog') return 'var(--status-backlog)'
    if (keyName === 'todo') return 'var(--status-todo)'
    if (keyName === 'in_progress') return 'var(--status-progress)'
    if (keyName === 'in_review') return 'var(--status-review)'
    if (keyName === 'staging') return 'var(--accent)'
    if (keyName === 'done') return 'var(--status-done)'
    if (keyName === 'canceled' || keyName === 'duplicate') return 'var(--status-canceled)'
  }
  return 'var(--status-todo)'
}

export interface ActivityStatusEntry {
  key: string
  label: string
  count: number
  hasClosed?: boolean
}

export interface ActivityStatusSegment extends ActivityStatusEntry {
  share: number
  percent: number
  color: string
  completed: boolean
}

export interface ActivityProgress {
  total: number
  completed: number
  completedPercent: number
  segments: ActivityStatusSegment[]
}

function githubStatusOptionKey(projectId: string, optionId: string): string {
  return `gh:${encodeURIComponent(projectId.trim())}:${encodeURIComponent(optionId.trim())}`
}

export function statusEntriesFromIssues(
  issues: Array<
    Pick<RailIssue, 'statusName' | 'state'> &
      Partial<Pick<RailIssue, 'statusOptionId' | 'projectId'>>
  >,
  statusOptions: Array<
    Pick<ProjectFieldOption, 'name'> & Partial<Pick<ProjectFieldOption, 'id'>>
  > = []
): ActivityStatusEntry[] {
  const map = new Map<string, ActivityStatusEntry>()
  const order: string[] = []
  const keyByOptionId = new Map<string, string>()
  const keysByStatusName = new Map<string, string[]>()
  const projectId =
    issues.find((issue) => typeof issue.projectId === 'string' && issue.projectId.trim())?.projectId?.trim() ??
    ''
  for (const option of statusOptions) {
    const raw = option.name.trim()
    if (!raw) continue
    const normalized = normalizeStatusKey(raw)
    const optionId = typeof option.id === 'string' ? option.id.trim() : ''
    const key =
      !optionId || optionId === normalized
        ? normalized
        : githubStatusOptionKey(projectId, optionId)
    if (optionId) keyByOptionId.set(optionId, key)
    const named = keysByStatusName.get(normalized) ?? []
    if (!named.includes(key)) named.push(key)
    keysByStatusName.set(normalized, named)
    if (!map.has(key)) {
      map.set(key, { key, label: raw, count: 0 })
      order.push(key)
    }
  }
  for (const issue of issues) {
    const raw =
      issue.statusName?.trim() || (issue.state === 'CLOSED' ? 'Done' : 'Todo')
    const normalized = normalizeStatusKey(raw)
    const optionId = issue.statusOptionId?.trim() ?? ''
    const issueProjectId =
      issue.projectId?.trim() || projectId
    const key = optionId
      ? keyByOptionId.get(optionId) ?? githubStatusOptionKey(issueProjectId, optionId)
      : (() => {
          const named = keysByStatusName.get(normalized) ?? []
          return named.length === 1 ? named[0] : normalized
        })()
    const existing = map.get(key)
    const closed = issue.state === 'CLOSED'
    if (existing) {
      existing.count += 1
      if (closed) existing.hasClosed = true
    } else {
      map.set(key, {
        key,
        label: statusDisplayLabel(raw),
        count: 1,
        ...(closed ? { hasClosed: true } : {})
      })
      order.push(key)
    }
  }
  return order.map((key) => map.get(key)!).filter(Boolean)
}

export interface BriefBoardLike {
  countsByStatus?: Record<string, number> | null
  columns?: Array<{ key: string; label: string }> | null
}

export function statusEntriesFromBrief(board: BriefBoardLike | null | undefined): ActivityStatusEntry[] {
  if (!board) return []
  const counts = board.countsByStatus ?? {}
  const map = new Map<string, ActivityStatusEntry>()
  const order: string[] = []
  for (const column of board.columns ?? []) {
    const key = column.key.trim()
    if (!key) continue
    map.set(key, {
      key,
      label: statusDisplayLabel(column.label),
      count: counts[key] ?? 0
    })
    order.push(key)
  }
  for (const [key, rawCount] of Object.entries(counts)) {
    if (map.has(key)) continue
    map.set(key, { key, label: statusDisplayLabel(key), count: rawCount ?? 0 })
    order.push(key)
  }
  return order.map((key) => map.get(key)!).filter(Boolean)
}

export function buildActivityProgress(entries: ActivityStatusEntry[]): ActivityProgress {
  const isCompletedEntry = (entry: ActivityStatusEntry): boolean =>
    isCompletedStatus(entry.label) || isCompletedStatus(entry.key) || entry.hasClosed === true
  const total = entries.reduce((sum, entry) => sum + Math.max(0, entry.count), 0)
  const completed = entries
    .filter(isCompletedEntry)
    .reduce((sum, entry) => sum + Math.max(0, entry.count), 0)
  const seen = new Set<string>()
  const unique = entries.filter((entry) => {
    const id = `${displayOrderKey(entry)}:${entry.key.toLowerCase()}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  const ordered = [...unique].sort((a, b) => {
    const ia = STATUS_DISPLAY_ORDER.indexOf(displayOrderKey(a))
    const ib = STATUS_DISPLAY_ORDER.indexOf(displayOrderKey(b))
    if (ia === -1 && ib === -1) return 0
    if (ia === -1) return 1
    if (ib === -1) return -1
    return ia - ib
  })
  const segments: ActivityStatusSegment[] = ordered
    .filter((entry) => entry.count > 0)
    .map((entry) => {
      const share = total > 0 ? entry.count / total : 0
      return {
        ...entry,
        share,
        percent: Math.round(share * 100),
        color: statusColorFor(entry.key, entry.label),
        completed: isCompletedEntry(entry)
      }
    })
  return {
    total,
    completed,
    completedPercent: total > 0 ? Math.round((completed / total) * 100) : 0,
    segments
  }
}

function statusConditionId(stableKey: string): string {
  const encoded = encodeURIComponent(stableKey).replace(/%/g, '_').replace(/[^A-Za-z0-9_.-]/g, '_')
  return `flt_status_${encoded || 'status'}`
}

function stableStatusKey(filter: Pick<IssueFilterCondition, 'value' | 'statusKey'>): string {
  const explicit = filter.statusKey?.trim()
  if (explicit) return explicit
  const value = filter.value.trim()
  if (!value) return ''
  return value.toLowerCase().startsWith('gh:') ? value : normalizeStatusKey(value)
}

export function statusFilterCondition(statusName: string, statusKey?: string): IssueFilterCondition {
  const label = statusName.trim()
  const key = statusKey?.trim()
  const value = key || (label ? (label.toLowerCase().startsWith('gh:') ? label : normalizeStatusKey(label)) : '')
  return {
    id: statusConditionId(value),
    field: 'status',
    operator: 'is',
    value: value || label,
    label: label || value,
    ...(key ? { statusKey: key } : {})
  }
}

export interface StatusJumpState {
  activeTab: 'tasks'
  filters: IssueFilterCondition[]
  filterMenuOpen: false
  selectedIssueItemId: null
  completedWindow?: CompletedIssuesWindow
}

export function statusJumpState(
  statusName: string,
  statusKey?: string,
  completedWindow?: CompletedIssuesWindow,
  containsClosed = false
): StatusJumpState {
  const completed =
    containsClosed || isCompletedStatus(statusName) || isCompletedStatus(statusKey ?? '')
  const nextCompletedWindow =
    completed && completedWindow && completedWindow !== 'all' ? 'all' : completedWindow
  return {
    activeTab: 'tasks',
    filters: [statusFilterCondition(statusName, statusKey)],
    filterMenuOpen: false,
    selectedIssueItemId: null,
    ...(nextCompletedWindow !== undefined ? { completedWindow: nextCompletedWindow } : {})
  }
}

export interface WorkstreamStatusSelection {
  key: string
  label: string
  operator?: FilterOperator
}

// Workstream task filters use canonical column keys (including gh:project:option), while the
// desktop chip label remains the human status name.
export function workstreamStatusSelections(
  filters: readonly IssueFilterCondition[]
): WorkstreamStatusSelection[] {
  const out: WorkstreamStatusSelection[] = []
  const seen = new Set<string>()
  for (const filter of filters) {
    if (filter.field !== 'status') continue
    const label = (filter.label ?? filter.value).trim()
    const key = stableStatusKey(filter)
    if (!key || seen.has(`${filter.operator}:${key}`)) continue
    seen.add(`${filter.operator}:${key}`)
    out.push({
      key,
      label: label || key,
      ...(filter.operator === 'is_not' ? { operator: 'is_not' as const } : {})
    })
  }
  return out
}

export function withWorkstreamStatusFilters(
  filters: readonly IssueFilterCondition[],
  selection: readonly WorkstreamStatusSelection[]
): IssueFilterCondition[] {
  const previous = filters.filter((filter) => filter.field === 'status')
  const others = filters.filter((filter) => filter.field !== 'status')
  const usedIds = new Set<string>()
  const status = selection.map(({ key, label, operator }, index) => {
    const normalizedLabel = label.trim() || key
    const desiredOperator = operator === 'is_not' ? 'is_not' : 'is'
    const existing =
      previous.find(
        (filter) => stableStatusKey(filter) === key && filter.operator === desiredOperator
      ) ?? previous.find((filter) => stableStatusKey(filter) === key)
    let condition: IssueFilterCondition = existing
      ? {
          ...existing,
          operator: desiredOperator,
          value: key,
          label: normalizedLabel,
          statusKey: key
        }
      : { ...statusFilterCondition(normalizedLabel, key), operator: desiredOperator }
    if (usedIds.has(condition.id)) {
      condition = { ...condition, id: `${condition.id}_${index}` }
    }
    usedIds.add(condition.id)
    return condition
  })
  return [...status, ...others]
}

export interface ProjectPropertiesModel {
  mode: ProjectViewMode
  taskSourceKey: ProjectModeLabelKey
  lead: ViewerIdentity
  showRepo: boolean
  repoNameWithOwner: string | null
  githubUrl: string | null
  localPath: string | null
  canOpenDir: boolean
  canRelocate: boolean
}

export function buildProjectPropertiesModel(input: {
  project: Pick<RailProject, 'url' | 'accountLogin' | 'defaultRepoNameWithOwner'> &
    Partial<Pick<RailProject, 'id'>>
  workspace?: Pick<WorkstreamProject, 'source' | 'hostBoard' | 'board' | 'workspaceRoot'> | null
  projects?: readonly CachedProjectRef[] | null
  knownAccounts?: readonly (KnownAccountRef | null | undefined)[] | null
  mode?: ProjectViewMode | null
  taskSource?: string | null
  login?: string | null
  avatarUrl?: string | null
  localUsername?: string | null
  platform?: string | null
  localPath?: string | null
}): ProjectPropertiesModel {
  const mode = resolveProjectViewMode({
    explicit: input.mode,
    taskSource: input.taskSource,
    project: input.project,
    workspace: input.workspace
  })
  const repoName =
    input.project.defaultRepoNameWithOwner ??
    input.workspace?.board?.repo ??
    input.workspace?.hostBoard?.repo ??
    null
  const board = workspaceBoard(input.workspace)
  const workspaceAccount = board
    ? boardAccountLogin(board, input.projects ?? [], input.knownAccounts ?? [])
    : undefined
  const lead = resolveViewerIdentity({
    mode,
    login: input.login?.trim() || input.project.accountLogin?.trim() || workspaceAccount,
    avatarUrl: input.avatarUrl,
    localUsername: input.localUsername,
    platform: input.platform
  })
  // The selected workspace is the project identity. A global repository binding can
  // point at another checkout when two workspaces share one repository.
  const localPath =
    input.workspace?.workspaceRoot?.trim() ||
    input.localPath?.trim() ||
    null
  const showRepo = mode === 'github'
  return {
    mode,
    taskSourceKey: projectModeLabelKey(mode),
    lead,
    showRepo,
    repoNameWithOwner: showRepo ? repoName || null : null,
    githubUrl: showRepo
      ? resolvedWorkspaceProjectUrl(
          input.workspace,
          input.projects ?? [],
          input.knownAccounts ?? [],
          input.project.url
        )
      : null,
    localPath,
    canOpenDir: Boolean(localPath),
    canRelocate: Boolean(localPath || repoName)
  }
}

export function buildRelocationCandidates(input: {
  currentPath?: string | null
  candidates?: string[] | null
  scanned?: string[] | null
  limit?: number
}): string[] {
  const current = input.currentPath?.trim() ?? ''
  const seen = new Set<string>()
  const out: string[] = []
  const limit = input.limit ?? 8
  for (const raw of [...(input.candidates ?? []), ...(input.scanned ?? [])]) {
    const value = raw.trim()
    if (!value || value === current || seen.has(value)) continue
    if (!value.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= limit) break
  }
  return out
}

export interface RecoveryLike {
  path?: string
  name?: string
  repo?: string
  board?: LocalBoard | null
  bindingConflict?: boolean
  candidates: string[]
}

export function boardIdentityMatches(
  expected: Pick<LocalBoard, 'id' | 'number' | 'owner' | 'repo'> | null | undefined,
  actual: Pick<LocalBoard, 'id' | 'number' | 'owner' | 'repo'> | null | undefined
): boolean {
  if (!expected || !actual) return false
  if (expected.repo && actual.repo.toLowerCase() !== expected.repo.toLowerCase()) return false
  if (expected.id?.trim() && actual.id?.trim() !== expected.id.trim()) return false
  if (expected.number > 0 && actual.number !== expected.number) return false
  if (expected.owner?.trim() &&
      actual.owner?.trim().toLowerCase() !== expected.owner.trim().toLowerCase()) return false
  return true
}

export function recoveryCandidatesFor(
  recoveries: RecoveryLike[],
  opts: {
    repo?: string | null
    path?: string | null
    title?: string | null
    board?: Pick<LocalBoard, 'id' | 'number' | 'owner' | 'repo'> | null
  }
): string[] {
  const repo = opts.repo?.trim().toLowerCase() ?? ''
  const path = opts.path?.trim() ?? ''
  const title = opts.title?.trim() ?? ''
  const board = opts.board
  const hasBoardIdentity = Boolean(board && (board.id?.trim() || board.number > 0 || board.owner?.trim()))
  const out: string[] = []
  for (const entry of recoveries) {
    if (entry.bindingConflict) continue
    const entryRepo = entry.repo?.trim().toLowerCase() ?? ''
    let matches = false
    if (repo) {
      // Never fall back to path or title for a repository project: a same-name
      // directory from another repository is not evidence of this project.
      matches = entryRepo === repo
      if (matches && hasBoardIdentity) {
        matches = Boolean(entry.board && boardIdentityMatches(board, entry.board))
      }
    } else if (path) {
      matches = entry.path?.trim() === path && !entryRepo
    } else if (title) {
      matches = !entryRepo && entry.name?.trim() === title
    }
    if (!matches) continue
    for (const candidate of entry.candidates) {
      if (!out.includes(candidate)) out.push(candidate)
    }
  }
  return out
}
