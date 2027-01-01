import { currentHostEntry, retainedWorkspace } from '../../../shared/project-navigation'
import { isPullRequestHeadOid } from '../../../shared/helpers'
import {
  migrateProjectIconKey,
  statusJumpState,
  withWorkstreamStatusFilters,
  type WorkstreamStatusSelection
} from '../../../shared/project-views'
import type { WorkflowSyncErrorContext } from '../../../shared/error-messages'
import { create } from 'zustand'
import { makeWorktreeKey } from '../../../shared/agent-dispatch'
import type {
  CompletedIssuesWindow,
  FilterField,
  FilterOperator,
  IssueFilterCondition,
  SortDirection
} from '../../../shared/issue-filters'
import type { WorkerCli, WorkerCliId, GlobalWorkerProfilePatch } from '../../../shared/settings-api'
import type { WorkerProfilesConfig } from '@rail/core/types'
import { canSyncHostPlugin, type HostPluginStatus } from '../../../shared/host-plugins'
import type { IssueReadTrigger } from '../../../shared/sync-policy'
import type {
  BatchCleanupWorktreesResult,
  CreateIssueInput,
  CreateProjectInput,
  PathRecovery,
  DispatchEnvironment,
  DispatchIssueInput,
  DispatchIssueResult,
  DispatchPreferencesInput,
  DispatchTerminalId,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  InstallAgentCliInput,
  InstallAgentCliResult,
  IssueActivityPayload,
  LocalRelocationInput,
  LocalRelocationResult,
  LocalRepoValidation,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  ProjectWorkflowSyncStatus,
  RailComment,
  RailIssue,
  RailLinkedPR,
  RailPullRequest,
  RailSnapshot,
  RailTimelineEvent,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  RunningAppInfo,
  SetupWorkflowSyncInput,
  SyncRefreshResult,
  SyncNavMode,
  GlobalInbox,
  WorkstreamProject,
  ThemePreference,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput,
  WorktreeLockInput,
  WorktreePreflightResult,
  WorktreeRuntimeStatus
} from '../../../shared/types'
// From `core`, not `../i18n`: that file imports this store, and the cycle would run
// loadLanguagePreference() below before its storage key exists, losing the saved choice.
import {
  formatRecoveryTime,
  loadLanguagePreference,
  resolveLanguage,
  resolveUserErrorMessageKey,
  saveLanguagePreference,
  translate,
  type LanguagePreference
} from '../i18n/core'

/** `done` confirms something happened; `waiting` reports a pause such as a rate limit. */
export type ToastTone = 'done' | 'waiting'
export type NavMode = SyncNavMode
export type ActiveTab = import('../../../shared/project-navigation').ProjectView
export type ViewLayout = 'list' | 'board'
export type GroupingMode = 'status' | 'priority' | 'assignee' | 'agent' | 'repo' | 'none'
export type OrderingMode = 'priority' | 'updated' | 'number'
export type NestedSubIssuesMode = 'all' | 'matching'
export type ProjectHealth = 'on_track' | 'at_risk' | 'off_track'

export interface ProjectUpdateItem {
  id: string
  projectId: string
  health: ProjectHealth
  body: string
  authorLogin: string
  createdAt: string
}

export interface DisplayProperties {
  id: boolean
  status: boolean
  assignee: boolean
  priority: boolean
  labels: boolean
  timeInStatus: boolean
  repo: boolean
  comments: boolean
  updated: boolean
  amp: boolean
  pullRequests: boolean
}

const DISPLAY_PREFS_KEY = 'rail.display.v3'
const LEGACY_DISPLAY_PREFS_KEY = 'rail.display.v2'
const ACTIVITY_STORE_KEY = 'rail.activity.v1'

interface StoredDisplayPrefs {
  viewLayout: ViewLayout
  grouping: GroupingMode
  groupingDirection: SortDirection
  ordering: OrderingMode
  orderingDirection: SortDirection
  orderCompletedByRecency: boolean
  completedWindow: CompletedIssuesWindow
  showSubIssues: boolean
  nestedSubIssues: NestedSubIssuesMode
  showEmptyGroups: boolean
  displayProperties: DisplayProperties
}

const DEFAULT_DISPLAY_PROPERTIES: DisplayProperties = {
  id: true,
  status: true,
  assignee: true,
  priority: true,
  labels: false,
  timeInStatus: false,
  repo: false,
  comments: false,
  updated: true,
  amp: true,
  pullRequests: true
}

interface StoredActivityData {
  projectUpdates: Record<string, ProjectUpdateItem[]>
  projectNotes: Record<string, string>
}

function loadActivityData(): StoredActivityData {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ACTIVITY_STORE_KEY) : null
    if (!raw) return { projectUpdates: {}, projectNotes: {} }
    const parsed = JSON.parse(raw) as Partial<StoredActivityData>
    return {
      projectUpdates: parsed.projectUpdates ?? {},
      projectNotes: parsed.projectNotes ?? {}
    }
  } catch {
    return { projectUpdates: {}, projectNotes: {} }
  }
}

function saveActivityData(data: StoredActivityData): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(ACTIVITY_STORE_KEY, JSON.stringify(data))
  } catch {
    // ignore storage errors
  }
}

const initialActivityData = loadActivityData()

const DEFAULT_DISPLAY_PREFS: StoredDisplayPrefs = {
  viewLayout: 'list',
  grouping: 'status',
  groupingDirection: 'asc',
  ordering: 'priority',
  orderingDirection: 'asc',
  orderCompletedByRecency: false,
  completedWindow: 'all',
  showSubIssues: true,
  nestedSubIssues: 'matching',
  showEmptyGroups: false,
  displayProperties: DEFAULT_DISPLAY_PROPERTIES
}

function isGroupingMode(v: unknown): v is GroupingMode {
  return (
    v === 'status' ||
    v === 'priority' ||
    v === 'assignee' ||
    v === 'agent' ||
    v === 'repo' ||
    v === 'none'
  )
}

function isCompletedWindow(v: unknown): v is CompletedIssuesWindow {
  return v === 'all' || v === 'day' || v === 'week' || v === 'month' || v === 'hide'
}

function loadDisplayPrefs(): StoredDisplayPrefs {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_DISPLAY_PREFS
    const raw =
      localStorage.getItem(DISPLAY_PREFS_KEY) ?? localStorage.getItem(LEGACY_DISPLAY_PREFS_KEY)
    if (!raw) return DEFAULT_DISPLAY_PREFS
    const parsed = JSON.parse(raw) as Partial<StoredDisplayPrefs>
    return {
      viewLayout: parsed.viewLayout === 'board' ? 'board' : 'list',
      grouping: isGroupingMode(parsed.grouping) ? parsed.grouping : 'status',
      groupingDirection: parsed.groupingDirection === 'desc' ? 'desc' : 'asc',
      ordering:
        parsed.ordering === 'updated' || parsed.ordering === 'number' ? parsed.ordering : 'priority',
      orderingDirection: parsed.orderingDirection === 'desc' ? 'desc' : 'asc',
      orderCompletedByRecency: parsed.orderCompletedByRecency ?? false,
      completedWindow: isCompletedWindow(parsed.completedWindow) ? parsed.completedWindow : 'all',
      showSubIssues: parsed.showSubIssues ?? true,
      nestedSubIssues: parsed.nestedSubIssues === 'all' ? 'all' : 'matching',
      showEmptyGroups: parsed.showEmptyGroups ?? false,
      displayProperties: {
        ...DEFAULT_DISPLAY_PROPERTIES,
        ...(parsed.displayProperties ?? {})
      }
    }
  } catch {
    return DEFAULT_DISPLAY_PREFS
  }
}

function saveDisplayPrefs(state: Pick<RailState, keyof StoredDisplayPrefs>): void {
  try {
    if (typeof localStorage === 'undefined') return
    const payload: StoredDisplayPrefs = {
      viewLayout: state.viewLayout,
      grouping: state.grouping,
      groupingDirection: state.groupingDirection,
      ordering: state.ordering,
      orderingDirection: state.orderingDirection,
      orderCompletedByRecency: state.orderCompletedByRecency,
      completedWindow: state.completedWindow,
      showSubIssues: state.showSubIssues,
      nestedSubIssues: state.nestedSubIssues,
      showEmptyGroups: state.showEmptyGroups,
      displayProperties: state.displayProperties
    }
    localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify(payload))
  } catch {
    // ignore storage errors
  }
}

const initialDisplayPrefs = loadDisplayPrefs()

/** How the last read of an issue's comments and activity went. */
interface IssueActivityState {
  readAt: number | null
  status: SyncRefreshResult['status']
}

interface RailState {
  snapshot: RailSnapshot | null
  activeNav: NavMode
  localBoardId?: string
  localRoot: string | null
  recoveries: PathRecovery[]
  workspaces: WorkstreamProject[]
  globalInbox: GlobalInbox
  localRevision: number
  refreshLocal: () => Promise<void>
  selectLocal: (root: string, tab?: ActiveTab, boardId?: string) => void
  selectedProjectId: string | null
  selectedIssueItemId: string | null
  activeTab: ActiveTab
  viewLayout: ViewLayout
  grouping: GroupingMode
  groupingDirection: SortDirection
  ordering: OrderingMode
  orderingDirection: SortDirection
  orderCompletedByRecency: boolean
  completedWindow: CompletedIssuesWindow
  showSubIssues: boolean
  nestedSubIssues: NestedSubIssuesMode
  showEmptyGroups: boolean
  displayProperties: DisplayProperties
  showRightPanel: boolean
  filters: IssueFilterCondition[]
  filterMenuOpen: boolean
  commentsByIssueId: Record<string, RailComment[]>
  timelineByIssueId: Record<string, RailTimelineEvent[]>
  linkedPrsByIssueId: Record<string, RailLinkedPR[]>
  loadingCommentsFor: string | null
  activityStateByIssueId: Record<string, IssueActivityState>
  projectUpdates: Record<string, ProjectUpdateItem[]>
  projectNotes: Record<string, string>
  dockState: DockState | null
  runningApps: RunningAppInfo[]
  loadingRunningApps: boolean
  language: LanguagePreference
  workflowSyncByProjectId: Record<string, ProjectWorkflowSyncStatus>
  workflowSyncBusyByProjectId: Record<string, 'checking' | 'setting_up' | undefined>
  workflowSyncErrorByProjectId: Record<
    string,
    { raw: string; context: WorkflowSyncErrorContext } | null
  >
  toastMessage: string | null
  toastTone: ToastTone
  dispatchModalIssue: RailIssue | null
  workerClis: WorkerCli[] | null
  workerBusy: boolean
  refreshWorkers: (install?: WorkerCliId) => Promise<void>
  hostPlugins: HostPluginStatus[]
  hostPluginBusy: 'list' | HostPluginStatus['id'] | null
  hostPluginFailed: boolean
  loadHostPlugins: () => Promise<void>
  syncHostPlugin: (id: HostPluginStatus['id']) => Promise<HostPluginStatus | undefined>
  dispatchEnv: DispatchEnvironment | null
  worktreeStatusByKey: Record<string, WorktreeRuntimeStatus>

  // Modals
  createIssueOpen: boolean
  createIssueDefaultStatus: string | null
  createIssueParentId: string | null
  createProjectOpen: boolean
  settingsOpen: boolean
  commandPaletteOpen: boolean

  // Actions
  setSnapshot: (snapshot: RailSnapshot) => void
  init: () => Promise<void>
  refreshCurrentView: () => Promise<SyncRefreshResult>
  syncAccount: (login: string) => Promise<SyncRefreshResult>
  syncProject: (projectId: string) => Promise<SyncRefreshResult>
  setActiveNav: (nav: 'inbox' | 'pull_requests') => void
  selectProject: (projectId: string | null) => void
  selectIssue: (projectItemId: string | null) => void
  setActiveTab: (tab: ActiveTab) => void
  addProjectUpdate: (
    projectId: string,
    health: ProjectHealth,
    body: string,
    authorLogin: string
  ) => void
  setProjectNote: (projectId: string, note: string) => void
  setViewLayout: (layout: ViewLayout) => void
  setGrouping: (grouping: GroupingMode) => void
  toggleGroupingDirection: () => void
  setOrdering: (ordering: OrderingMode) => void
  toggleOrderingDirection: () => void
  setOrderCompletedByRecency: (val: boolean) => void
  setCompletedWindow: (window: CompletedIssuesWindow) => void
  setShowSubIssues: (show: boolean) => void
  setNestedSubIssues: (mode: NestedSubIssuesMode) => void
  setShowEmptyGroups: (show: boolean) => void
  toggleDisplayProperty: (key: keyof DisplayProperties) => void
  setShowRightPanel: (show: boolean) => void
  setFilterMenuOpen: (open: boolean) => void
  addFilter: (filter: {
    field: FilterField
    operator?: FilterOperator
    value: string
    label?: string
    color?: string
    avatarUrl?: string
  }) => void
  removeFilter: (id: string) => void
  toggleFilterOperator: (id: string) => void
  clearFilters: () => void
  loadComments: (
    accountLogin: string,
    issueId: string,
    trigger?: IssueReadTrigger
  ) => Promise<void>

  updateStatus: (input: UpdateIssueStatusInput) => Promise<void>
  updatePriority: (input: UpdateIssuePriorityInput) => Promise<void>
  updateAssignees: (input: UpdateIssueAssigneesInput) => Promise<void>
  updateIssueContent: (input: UpdateIssueContentInput) => Promise<void>
  mergePullRequest: (input: MergePullRequestInput) => Promise<void>
  markPullRequestReady: (
    accountLogin: string,
    issueId: string,
    pullRequestId: string
  ) => Promise<void>
  mergePrFromList: (pr: RailPullRequest, mergeMethod: MergePullRequestInput['mergeMethod']) => Promise<void>
  markPrReadyFromList: (pr: RailPullRequest) => Promise<void>
  syncPullRequests: (projectId?: string | null) => Promise<SyncRefreshResult>
  createIssue: (input: CreateIssueInput) => Promise<void>
  addComment: (accountLogin: string, issueId: string, body: string) => Promise<void>
  createProject: (input: CreateProjectInput) => Promise<{ projectId: string; url: string }>

  setAccountEnabled: (login: string, enabled: boolean) => Promise<void>
  setAccountTemplate: (login: string, projectId: string | null) => Promise<void>
  setProjectDefaultRepo: (
    projectId: string,
    repoId: string | null,
    repoName: string | null
  ) => Promise<void>
  checkProjectWorkflowSync: (
    projectId: string,
    opts?: { force?: boolean; expectedRepo?: string | null }
  ) => Promise<void>
  setupProjectWorkflowSync: (
    input: SetupWorkflowSyncInput
  ) => Promise<ProjectWorkflowSyncStatus | null>
  addPatAccount: (token: string) => Promise<void>
  removeAccount: (login: string) => Promise<void>
  resolveStuckWrite: (id: number, action: 'retry' | 'discard') => Promise<void>
  setTheme: (theme: ThemePreference) => Promise<void>
  setFontSize: (fontSize: FontSizePreference) => Promise<void>
  setLanguage: (language: LanguagePreference) => void
  toggleFavorite: (projectId: string) => Promise<void>
  toggleAlwaysOnTop: () => Promise<void>
  toggleCompactWidth: () => Promise<void>

  initDock: () => Promise<void>
  setDockState: (state: DockState) => void
  refreshRunningApps: () => Promise<void>
  attachToApp: (input: DockAttachInput) => Promise<void>
  detachFromApp: () => Promise<void>
  updateDockOptions: (opts: DockOptionsInput) => Promise<void>
  requestDockAccessibility: () => Promise<void>

  openCreateIssueModal: (opts?: { defaultStatus?: string | null; parentId?: string | null }) => void
  closeCreateIssueModal: () => void
  setCreateProjectOpen: (open: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setCommandPaletteOpen: (open: boolean) => void
  showToast: (message: string, tone?: ToastTone) => void

  loadDispatchEnv: (forceRefresh?: boolean) => Promise<DispatchEnvironment>
  installAgentCli: (input: InstallAgentCliInput) => Promise<InstallAgentCliResult>
  openDispatchModal: (issue: RailIssue) => void
  closeDispatchModal: () => void
  pickAndBindLocalRepo: (
    repoNameWithOwner: string
  ) => Promise<{ canceled: boolean; validation?: LocalRepoValidation }>
  setRepoLocalPath: (
    repoNameWithOwner: string,
    localPath: string | null
  ) => Promise<LocalRepoValidation | undefined>
  setDispatchPrefs: (prefs: DispatchPreferencesInput) => Promise<void>
  dispatchIssue: (input: DispatchIssueInput) => Promise<DispatchIssueResult>
  refreshWorktreeStatuses: () => Promise<void>
  setWorktreeLock: (input: WorktreeLockInput) => Promise<WorktreeRuntimeStatus>
  preflightWorktree: (
    repoNameWithOwner: string,
    issueNumber: number,
    fetchOrigin?: boolean
  ) => Promise<WorktreePreflightResult>
  removeWorktree: (input: RemoveWorktreeInput) => Promise<RemoveWorktreeResult>
  cleanupCompletedWorktrees: () => Promise<BatchCleanupWorktreesResult>
  openWorktreePath: (
    worktreePath: string,
    action: 'finder' | 'terminal',
    terminalApp?: DispatchTerminalId
  ) => Promise<boolean>

  // M5.4 Views
  projectIcons: Record<string, string>
  osUsername: string
  loadProjectIcons: () => Promise<void>
  loadOsIdentity: () => Promise<void>
  setProjectIcon: (projectKey: string, iconId: string) => Promise<void>
  jumpToStatusFilter: (statusName: string, statusKey?: string, containsClosed?: boolean) => void
  setWorkstreamStatusFilters: (selection: WorkstreamStatusSelection[]) => void
  relocateWorkspace: (input: LocalRelocationInput) => Promise<LocalRelocationResult>
  // M5.3 Settings
  workerProfiles: WorkerProfilesConfig | null
  workerProfileBusy: boolean
  workerProfilesLoaded: boolean
  workerProfilesError: boolean
  loadWorkerProfiles: () => Promise<void>
  saveWorkerProfiles: (patch: GlobalWorkerProfilePatch) => Promise<WorkerProfilesConfig>
}

let localRequest = 0
let toastTimer: number | null = null

function notifyRefreshGuard(
  result: SyncRefreshResult,
  language: LanguagePreference,
  showToast: (msg: string, tone?: ToastTone) => void
): void {
  const lang = resolveLanguage(language)
  if (result.status === 'cooldown') {
    showToast(translate(lang, 'toast.syncCooldown', { sec: result.cooldownRemainingSec ?? 10 }))
  } else if (result.status === 'rate_limited') {
    const time = result.retryAt ? formatRecoveryTime(result.retryAt, lang) : '—'
    showToast(translate(lang, 'toast.syncRateLimited', { time }), 'waiting')
  } else if (result.boardsSkipped) {
    showToast(translate(lang, 'toast.syncListOnly'), 'waiting')
  }
}

function withActivity(
  s: RailState,
  issueId: string,
  activity: IssueActivityPayload
): Partial<RailState> {
  return {
    commentsByIssueId: { ...s.commentsByIssueId, [issueId]: activity.comments },
    timelineByIssueId: { ...s.timelineByIssueId, [issueId]: activity.events },
    linkedPrsByIssueId: { ...s.linkedPrsByIssueId, [issueId]: activity.linkedPrs },
    activityStateByIssueId: {
      ...s.activityStateByIssueId,
      [issueId]: { readAt: activity.readAt, status: activity.result.status }
    }
  }
}

export const useRailStore = create<RailState>((set, get) => ({
  snapshot: null,
  activeNav: 'inbox',
  localRoot: null,
  recoveries: [],
  workspaces: [],
  globalInbox: { totalPending: 0, items: [] },
  localRevision: 0,
  // M5.4 Views
  projectIcons: {},
  osUsername: '',
  refreshLocal: async () => {
    const request = ++localRequest
    try {
      const [workspaces, globalInbox] = await Promise.all([
        window.rail.workstream.listLocalProjects(),
        window.rail.workstream.getGlobalInbox()
      ])
      if (request !== localRequest) return
      const current = get()
      const project = current.activeNav === 'project'
        ? current.snapshot?.projects.find(p => p.id === current.selectedProjectId) : undefined
      const retained = project && current.snapshot
        ? retainedWorkspace(project, current.snapshot.repoLocalPaths, current.workspaces, workspaces, current.snapshot.projects)
        : undefined
      // Publish both together. The changed entry key remounts WorkstreamViews and its file subscription.
      const localBoardId = current.activeNav === 'local' && current.localBoardId
        ? currentHostEntry(workspaces, current.localRoot) : current.localBoardId
      set({ workspaces, globalInbox, localBoardId, ...retained })
      if (retained) void window.rail.setActiveContext({
        activeNav: retained.activeNav, projectId: retained.selectedProjectId
      }, false)
      void window.rail.workstream.recoveries().then(recoveries => {
        if (request === localRequest) set({ recoveries })
      }).catch(() => {})
      if (get().activeNav === 'local' && !workspaces.some(w => w.workspaceRoot === get().localRoot)) {
        get().setActiveNav('inbox')
      }
    } catch {
      get().showToast(translate(resolveLanguage(get().language), 'workspace.error'), 'waiting')
    }
  },
  selectLocal: (localRoot, activeTab = 'tasks', localBoardId) => {
    set({ activeNav: 'local', localRoot, localBoardId, activeTab, selectedProjectId: null,
      selectedIssueItemId: null, filters: [], filterMenuOpen: false })
    void window.rail.setActiveContext({ activeNav: 'local', projectId: null }, false)
  },
  selectedProjectId: null,
  selectedIssueItemId: null,
  activeTab: 'tasks',
  viewLayout: initialDisplayPrefs.viewLayout,
  grouping: initialDisplayPrefs.grouping,
  groupingDirection: initialDisplayPrefs.groupingDirection,
  ordering: initialDisplayPrefs.ordering,
  orderingDirection: initialDisplayPrefs.orderingDirection,
  orderCompletedByRecency: initialDisplayPrefs.orderCompletedByRecency,
  completedWindow: initialDisplayPrefs.completedWindow,
  showSubIssues: initialDisplayPrefs.showSubIssues,
  nestedSubIssues: initialDisplayPrefs.nestedSubIssues,
  showEmptyGroups: initialDisplayPrefs.showEmptyGroups,
  displayProperties: initialDisplayPrefs.displayProperties,
  showRightPanel: true,
  filters: [],
  filterMenuOpen: false,
  commentsByIssueId: {},
  timelineByIssueId: {},
  linkedPrsByIssueId: {},
  loadingCommentsFor: null,
  activityStateByIssueId: {},
  projectUpdates: initialActivityData.projectUpdates,
  projectNotes: initialActivityData.projectNotes,
  dockState: null,
  runningApps: [],
  loadingRunningApps: false,
  language: loadLanguagePreference(),
  workflowSyncByProjectId: {},
  workflowSyncBusyByProjectId: {},
  workflowSyncErrorByProjectId: {},
  toastMessage: null,
  toastTone: 'done',
  dispatchModalIssue: null,
  workerClis: null,
  workerBusy: false,
  hostPlugins: [],
  hostPluginBusy: null,
  hostPluginFailed: false,
  dispatchEnv: null,
  worktreeStatusByKey: {},
  // M5.3 Settings
  workerProfiles: null,
  workerProfileBusy: false,
  workerProfilesLoaded: false,
  workerProfilesError: false,

  createIssueOpen: false,
  createIssueDefaultStatus: null,
  createIssueParentId: null,
  createProjectOpen: false,
  settingsOpen: false,
  commandPaletteOpen: false,

  setSnapshot: (snapshot) => {
    const prevSnapshot = get().snapshot
    set({ snapshot })
    if (get().activeNav === 'project' && !snapshot.projects.some(p => p.id === get().selectedProjectId)) {
      get().setActiveNav('inbox')
    }
    if (JSON.stringify(snapshot.repoLocalPaths) !== JSON.stringify(prevSnapshot?.repoLocalPaths)) {
      void get().refreshLocal()
    }
    if (
      prevSnapshot !== null &&
      snapshot.syncStatus.stuckWrites.length > prevSnapshot.syncStatus.stuckWrites.length
    ) {
      get().showToast(translate(resolveLanguage(get().language), 'toast.writeStuck'), 'waiting')
    }
  },

  init: async () => {
    const snap = await window.rail.getSnapshot()
    get().setSnapshot(snap)
    const { activeNav, selectedProjectId } = get()
    void window.rail.setActiveContext({ activeNav, projectId: selectedProjectId }, false)
  },

  refreshCurrentView: async () => {
    const { activeNav, localRoot, localBoardId, selectedProjectId } = get()
    if (activeNav === 'local' || activeNav === 'inbox') {
      if (activeNav === 'local' && localRoot && localBoardId) {
        const sync = await window.rail.workstream.callTool(localRoot, 'app_refresh_github_tasks', {}, localBoardId)
        if (sync.isError) {
          get().showToast(translate(resolveLanguage(get().language), 'workspace.hostRefreshFailed'), 'waiting')
          return { status: 'error' }
        }
      }
      await get().refreshLocal()
      set(s => ({ localRevision: s.localRevision + 1 }))
      return { status: 'refreshed' }
    }
    const res = await window.rail.refreshCurrentView()
    get().setSnapshot(res.snapshot)
    if (activeNav === 'project' && selectedProjectId === get().selectedProjectId && res.result.status === 'refreshed') {
      await get().refreshLocal()
      set(s => ({ localRevision: s.localRevision + 1 }))
    }
    notifyRefreshGuard(res.result, get().language, get().showToast)
    return res.result
  },

  syncAccount: async (login) => {
    const res = await window.rail.syncAccount(login)
    get().setSnapshot(res.snapshot)
    notifyRefreshGuard(res.result, get().language, get().showToast)
    if (res.result.status === 'error') {
      const error = res.snapshot.syncStatus.accountErrors[login] ?? ''
      const lang = resolveLanguage(get().language)
      get().showToast(translate(lang, resolveUserErrorMessageKey(error, 'account_sync')), 'waiting')
    }
    return res.result
  },

  syncProject: async (projectId) => {
    const res = await window.rail.syncProject(projectId)
    get().setSnapshot(res.snapshot)
    notifyRefreshGuard(res.result, get().language, get().showToast)
    return res.result
  },

  setActiveNav: (activeNav) => {
    set({
      activeNav,
      selectedIssueItemId: null,
      filters: [],
      filterMenuOpen: false,
      selectedProjectId: null,
      localRoot: null,
      localBoardId: undefined,
      activeTab: 'tasks'
    })
    void window.rail.setActiveContext(
      { activeNav, projectId: null },
      false
    )
  },

  selectProject: (projectId) => {
    set({
      activeNav: 'project',
      selectedProjectId: projectId,
      activeTab: 'tasks',
      localRoot: null,
      localBoardId: undefined,
      selectedIssueItemId: null,
      filters: [],
      filterMenuOpen: false
    })
    void window.rail.setActiveContext({ activeNav: 'project', projectId }, true)
  },

  selectIssue: (projectItemId) => {
    set({ selectedIssueItemId: projectItemId })
    if (projectItemId) {
      const issue = get().snapshot?.issues.find((i) => i.projectItemId === projectItemId)
      if (issue) {
        void get().loadComments(issue.accountLogin, issue.issueId)
      }
    }
  },

  setActiveTab: (activeTab) => set({ activeTab, filterMenuOpen: false }),
  addProjectUpdate: (projectId, health, body, authorLogin) =>
    set((s) => {
      const trimmed = body.trim()
      if (!trimmed) return s
      const item: ProjectUpdateItem = {
        id: `upd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        projectId,
        health,
        body: trimmed,
        authorLogin,
        createdAt: new Date().toISOString()
      }
      const nextUpdates = {
        ...s.projectUpdates,
        [projectId]: [item, ...(s.projectUpdates[projectId] ?? [])]
      }
      saveActivityData({ projectUpdates: nextUpdates, projectNotes: s.projectNotes })
      return { projectUpdates: nextUpdates }
    }),
  setProjectNote: (projectId, note) =>
    set((s) => {
      const nextNotes = { ...s.projectNotes, [projectId]: note }
      saveActivityData({ projectUpdates: s.projectUpdates, projectNotes: nextNotes })
      return { projectNotes: nextNotes }
    }),
  setViewLayout: (viewLayout) =>
    set((s) => {
      const next = { ...s, viewLayout }
      saveDisplayPrefs(next)
      return { viewLayout }
    }),
  setGrouping: (grouping) =>
    set((s) => {
      const next = { ...s, grouping }
      saveDisplayPrefs(next)
      return { grouping }
    }),
  toggleGroupingDirection: () =>
    set((s) => {
      const groupingDirection: SortDirection = s.groupingDirection === 'asc' ? 'desc' : 'asc'
      saveDisplayPrefs({ ...s, groupingDirection })
      return { groupingDirection }
    }),
  setOrdering: (ordering) =>
    set((s) => {
      const next = { ...s, ordering }
      saveDisplayPrefs(next)
      return { ordering }
    }),
  toggleOrderingDirection: () =>
    set((s) => {
      const orderingDirection: SortDirection = s.orderingDirection === 'asc' ? 'desc' : 'asc'
      saveDisplayPrefs({ ...s, orderingDirection })
      return { orderingDirection }
    }),
  setOrderCompletedByRecency: (orderCompletedByRecency) =>
    set((s) => {
      saveDisplayPrefs({ ...s, orderCompletedByRecency })
      return { orderCompletedByRecency }
    }),
  setCompletedWindow: (completedWindow) =>
    set((s) => {
      saveDisplayPrefs({ ...s, completedWindow })
      return { completedWindow }
    }),
  setShowSubIssues: (showSubIssues) =>
    set((s) => {
      const next = { ...s, showSubIssues }
      saveDisplayPrefs(next)
      return { showSubIssues }
    }),
  setNestedSubIssues: (nestedSubIssues) =>
    set((s) => {
      const next = { ...s, nestedSubIssues }
      saveDisplayPrefs(next)
      return { nestedSubIssues }
    }),
  setShowEmptyGroups: (showEmptyGroups) =>
    set((s) => {
      const next = { ...s, showEmptyGroups }
      saveDisplayPrefs(next)
      return { showEmptyGroups }
    }),
  toggleDisplayProperty: (key) =>
    set((s) => {
      const displayProperties = {
        ...s.displayProperties,
        [key]: !s.displayProperties[key]
      }
      const next = { ...s, displayProperties }
      saveDisplayPrefs(next)
      return { displayProperties }
    }),
  setShowRightPanel: (showRightPanel) => set({ showRightPanel }),
  setFilterMenuOpen: (filterMenuOpen) => set({ filterMenuOpen }),
  addFilter: ({ field, operator = 'is', value, label, color, avatarUrl }) =>
    set((s) => {
      const normVal = value.trim().toLowerCase()
      const dupIdx = s.filters.findIndex(
        (f) => f.field === field && f.value.toLowerCase() === normVal
      )
      if (dupIdx >= 0) {
        const updated = [...s.filters]
        updated[dupIdx] = {
          ...updated[dupIdx],
          operator,
          label: label ?? updated[dupIdx].label,
          color: color ?? updated[dupIdx].color,
          avatarUrl: avatarUrl ?? updated[dupIdx].avatarUrl
        }
        return { filters: updated }
      }
      const id = `flt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      return {
        filters: [...s.filters, { id, field, operator, value, label, color, avatarUrl }]
      }
    }),
  removeFilter: (id) =>
    set((s) => ({
      filters: s.filters.filter((f) => f.id !== id)
    })),
  toggleFilterOperator: (id) =>
    set((s) => ({
      filters: s.filters.map((f) =>
        f.id === id ? { ...f, operator: f.operator === 'is' ? 'is_not' : 'is' } : f
      )
    })),
  clearFilters: () => set({ filters: [] }),

  loadComments: async (accountLogin, issueId, trigger = 'open') => {
    const show = (payload: IssueActivityPayload): void => set((s) => withActivity(s, issueId, payload))
    set({ loadingCommentsFor: issueId })
    try {
      // What Rail already has is on screen at once; GitHub only adds to it.
      if (trigger === 'open') show(await window.rail.getIssueActivity(issueId))
      const payload = await window.rail.loadComments(accountLogin, issueId, trigger)
      show(payload)
      if (trigger === 'manual') notifyRefreshGuard(payload.result, get().language, get().showToast)
    } catch {
      // The drawer keeps showing what it has.
    } finally {
      set((s) => ({
        loadingCommentsFor: s.loadingCommentsFor === issueId ? null : s.loadingCommentsFor
      }))
    }
  },

  mergePullRequest: async (input) => {
    const res = await window.rail.mergePullRequest(input).catch(async (error) => {
      if (input.issueId) await get().loadComments(input.accountLogin, input.issueId)
      throw error
    })
    get().setSnapshot(res.snapshot)
    const activity = res.activity
    const issueId = input.issueId
    if (activity && issueId) {
      set((s) => withActivity(s, issueId, activity))
    }
  },

  markPullRequestReady: async (accountLogin, issueId, pullRequestId) => {
    const res = await window.rail.markPullRequestReady({ accountLogin, issueId, pullRequestId })
    get().setSnapshot(res.snapshot)
    const activity = res.activity
    if (activity) {
      set((s) => withActivity(s, issueId, activity))
    }
  },

  mergePrFromList: async (pr, mergeMethod) => {
    const expectedHeadOid = pr.headRefOid
    if (!isPullRequestHeadOid(expectedHeadOid)) return
    const firstIssueId = pr.closingIssues[0]?.id ?? null
    const matchingIssue = firstIssueId
      ? get().snapshot?.issues.find((i) => i.issueId === firstIssueId)
      : null
    const res = await window.rail.mergePullRequest({
      accountLogin: pr.accountLogin,
      projectId: matchingIssue?.projectId ?? null,
      issueId: firstIssueId,
      pullRequestId: pr.id,
      expectedHeadOid,
      mergeMethod
    })
    get().setSnapshot(res.snapshot)
  },

  markPrReadyFromList: async (pr) => {
    const firstIssueId = pr.closingIssues[0]?.id ?? null
    const res = await window.rail.markPullRequestReady({
      accountLogin: pr.accountLogin,
      pullRequestId: pr.id,
      issueId: firstIssueId
    })
    get().setSnapshot(res.snapshot)
  },

  syncPullRequests: async (projectId) => {
    const res = await window.rail.syncPullRequests(projectId)
    get().setSnapshot(res.snapshot)
    notifyRefreshGuard(res.result, get().language, get().showToast)
    return res.result
  },

  updateStatus: async (input) => {
    const snap = await window.rail.updateStatus(input)
    get().setSnapshot(snap)
  },

  updatePriority: async (input) => {
    const snap = await window.rail.updatePriority(input)
    get().setSnapshot(snap)
  },

  updateAssignees: async (input) => {
    const snap = await window.rail.updateAssignees(input)
    get().setSnapshot(snap)
  },

  updateIssueContent: async (input) => {
    const snap = await window.rail.updateIssueContent(input)
    get().setSnapshot(snap)
  },

  createIssue: async (input) => {
    const res = await window.rail.createIssue(input)
    get().setSnapshot(res.snapshot)
  },

  addComment: async (accountLogin, issueId, body) => {
    const res = await window.rail.addComment(accountLogin, issueId, body)
    get().setSnapshot(res.snapshot)
    set((s) => ({
      commentsByIssueId: {
        ...s.commentsByIssueId,
        [issueId]: [...(s.commentsByIssueId[issueId] ?? []), res.comment]
      }
    }))
  },

  createProject: async (input) => {
    const res = await window.rail.createProject(input)
    get().setSnapshot(res.snapshot)
    await get().refreshLocal()
    get().selectProject(res.projectId)
    if (res.workflowFailed || res.setupFailed) {
      get().showToast(translate(resolveLanguage(get().language), 'createProject.partial'), 'waiting')
    }
    return { projectId: res.projectId, url: res.url }
  },

  setAccountEnabled: async (login, enabled) => {
    const snap = await window.rail.setAccountEnabled(login, enabled)
    get().setSnapshot(snap)
  },

  setAccountTemplate: async (login, projectId) => {
    const snap = await window.rail.setAccountTemplate(login, projectId)
    get().setSnapshot(snap)
  },

  setProjectDefaultRepo: async (projectId, repoId, repoName) => {
    set((s) => {
      const nextStatus = { ...s.workflowSyncByProjectId }
      const nextErr = { ...s.workflowSyncErrorByProjectId }
      delete nextStatus[projectId]
      delete nextErr[projectId]
      return { workflowSyncByProjectId: nextStatus, workflowSyncErrorByProjectId: nextErr }
    })
    const snap = await window.rail.setProjectDefaultRepo(projectId, repoId, repoName)
    get().setSnapshot(snap)
  },

  checkProjectWorkflowSync: async (projectId, opts) => {
    const expectedRepo = opts?.expectedRepo ?? null
    if (!expectedRepo) {
      set((s) => {
        if (!s.workflowSyncByProjectId[projectId] && !s.workflowSyncErrorByProjectId[projectId]) {
          return s
        }
        const nextStatus = { ...s.workflowSyncByProjectId }
        const nextErr = { ...s.workflowSyncErrorByProjectId }
        delete nextStatus[projectId]
        delete nextErr[projectId]
        return { workflowSyncByProjectId: nextStatus, workflowSyncErrorByProjectId: nextErr }
      })
      return
    }
    const curState = get()
    if (!opts?.force) {
      if (curState.workflowSyncBusyByProjectId[projectId]) return
      const cached = curState.workflowSyncByProjectId[projectId]
      if (cached && !cached.error && cached.repoNameWithOwner === expectedRepo) return
    }
    set((s) => ({
      workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: 'checking' },
      workflowSyncErrorByProjectId: { ...s.workflowSyncErrorByProjectId, [projectId]: null }
    }))
    try {
      const res = await window.rail.checkProjectWorkflowSync(projectId, opts?.force)
      if (res.error) {
        set((s) => {
          const nextStatus = { ...s.workflowSyncByProjectId }
          if (nextStatus[projectId]?.error) {
            delete nextStatus[projectId]
          }
          return {
            workflowSyncByProjectId: nextStatus,
            workflowSyncErrorByProjectId: {
              ...s.workflowSyncErrorByProjectId,
              [projectId]: { raw: res.error!, context: 'workflow_check' }
            },
            workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
          }
        })
      } else {
        set((s) => ({
          workflowSyncByProjectId: { ...s.workflowSyncByProjectId, [projectId]: res },
          workflowSyncErrorByProjectId: {
            ...s.workflowSyncErrorByProjectId,
            [projectId]: null
          },
          workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
        }))
      }
    } catch (err) {
      set((s) => ({
        workflowSyncErrorByProjectId: {
          ...s.workflowSyncErrorByProjectId,
          [projectId]: {
            raw: err instanceof Error ? err.message : String(err),
            context: 'workflow_check'
          }
        },
        workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
      }))
    }
  },

  setupProjectWorkflowSync: async (input) => {
    const { projectId } = input
    set((s) => ({
      workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: 'setting_up' },
      workflowSyncErrorByProjectId: { ...s.workflowSyncErrorByProjectId, [projectId]: null }
    }))
    try {
      const res = await window.rail.setupProjectWorkflowSync(input)
      if (res.error) {
        set((s) => ({
          workflowSyncErrorByProjectId: {
            ...s.workflowSyncErrorByProjectId,
            [projectId]: { raw: res.error!, context: 'workflow_setup' }
          },
          workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
        }))
      } else {
        set((s) => ({
          workflowSyncByProjectId: { ...s.workflowSyncByProjectId, [projectId]: res },
          workflowSyncErrorByProjectId: {
            ...s.workflowSyncErrorByProjectId,
            [projectId]: null
          },
          workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
        }))
      }
      return res
    } catch (err) {
      set((s) => ({
        workflowSyncErrorByProjectId: {
          ...s.workflowSyncErrorByProjectId,
          [projectId]: {
            raw: err instanceof Error ? err.message : String(err),
            context: 'workflow_setup'
          }
        },
        workflowSyncBusyByProjectId: { ...s.workflowSyncBusyByProjectId, [projectId]: undefined }
      }))
      return null
    }
  },

  addPatAccount: async (token) => {
    const snap = await window.rail.addPatAccount(token)
    get().setSnapshot(snap)
  },

  resolveStuckWrite: async (id, action) => {
    get().setSnapshot(await window.rail.resolveStuckWrite(id, action))
  },

  removeAccount: async (login) => {
    const snap = await window.rail.removeAccount(login)
    get().setSnapshot(snap)
  },

  setTheme: async (theme) => {
    const snap = await window.rail.setTheme(theme)
    get().setSnapshot(snap)
  },

  setFontSize: async (fontSize) => {
    const snap = await window.rail.setFontSize(fontSize)
    get().setSnapshot(snap)
  },

  setLanguage: (language) => {
    saveLanguagePreference(language)
    set({ language })
  },

  showToast: (message, tone = 'done') => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer)
    }
    set({ toastMessage: message, toastTone: tone })
    toastTimer = window.setTimeout(() => {
      toastTimer = null
      set({ toastMessage: null })
    }, 1800)
  },

  toggleFavorite: async (projectId) => {
    const snap = await window.rail.toggleFavorite(projectId)
    get().setSnapshot(snap)
  },

  toggleAlwaysOnTop: async () => {
    const current = get().snapshot?.settings.alwaysOnTop ?? false
    const snap = await window.rail.setAlwaysOnTop(!current)
    get().setSnapshot(snap)
  },

  toggleCompactWidth: async () => {
    const snap = await window.rail.toggleCompactWidth()
    get().setSnapshot(snap)
  },

  initDock: async () => {
    const dockState = await window.rail.getDockState()
    if (dockState) {
      set({ dockState })
    }
  },

  setDockState: (dockState) => set({ dockState }),

  refreshRunningApps: async () => {
    set({ loadingRunningApps: true })
    try {
      const resp = await window.rail.listRunningApps()
      set((state) => ({
        runningApps: resp.apps,
        dockState: state.dockState ? { ...state.dockState, axTrusted: resp.axTrusted } : state.dockState
      }))
    } finally {
      set({ loadingRunningApps: false })
    }
  },

  attachToApp: async (input) => {
    const dockState = await window.rail.attachDock(input)
    if (dockState) {
      set({ dockState })
    }
  },

  detachFromApp: async () => {
    const dockState = await window.rail.detachDock()
    if (dockState) {
      set({ dockState })
    }
  },

  updateDockOptions: async (opts) => {
    const dockState = await window.rail.updateDockOptions(opts)
    if (dockState) {
      set({ dockState })
    }
  },

  requestDockAccessibility: async () => {
    const dockState = await window.rail.requestDockAccessibility()
    if (dockState) {
      set({ dockState })
    }
  },

  openCreateIssueModal: (opts) =>
    set({
      createIssueOpen: true,
      createIssueDefaultStatus: opts?.defaultStatus ?? null,
      createIssueParentId: opts?.parentId ?? null
    }),

  closeCreateIssueModal: () =>
    set({
      createIssueOpen: false,
      createIssueDefaultStatus: null,
      createIssueParentId: null
    }),

  setCreateProjectOpen: (createProjectOpen) => set({ createProjectOpen }),
  // Reopening settings starts a fresh CLI detection round, so drop the previous
  // cache instead of resolving the Worker template against stale availability.
  setSettingsOpen: (settingsOpen) => set(
    settingsOpen ? { settingsOpen, workerClis: null } : { settingsOpen }
  ),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

  refreshWorkers: async (install) => {
    if (get().workerBusy) return
    set({ workerBusy: true })
    try {
      const workerClis = install
        ? await window.rail.workerClis.install(install)
        : await window.rail.workerClis.list()
      set({ workerClis })
    } catch {
      get().showToast(translate(resolveLanguage(get().language), 'settings.workerFailed'), 'waiting')
    } finally {
      set({ workerBusy: false })
    }
  },

  loadHostPlugins: async () => {
    if (get().hostPluginBusy) return
    set({ hostPluginBusy: 'list', hostPluginFailed: false })
    try {
      set({ hostPlugins: await window.rail.hostPlugins.listStatuses() })
    } catch {
      set({ hostPluginFailed: true })
    } finally {
      set({ hostPluginBusy: null })
    }
  },

  syncHostPlugin: async (id) => {
    if (get().hostPluginBusy) return
    set({ hostPluginBusy: id, hostPluginFailed: false })
    try {
      const status = canSyncHostPlugin(id)
        ? await window.rail.hostPlugins.syncHost(id)
        : await window.rail.hostPlugins.getGrokBotConnector()
      set((state) => ({
        hostPlugins: state.hostPlugins.map((host) => host.id === id ? status : host)
      }))
      if (canSyncHostPlugin(id) && status.installState === 'synced') {
        get().showToast(translate(resolveLanguage(get().language), 'settings.hostReady', {
          host: status.displayName
        }))
      }
      return status
    } catch {
      set({ hostPluginFailed: true })
    } finally {
      set({ hostPluginBusy: null })
    }
  },

  loadDispatchEnv: async (forceRefresh) => {
    const env = await window.rail.getDispatchEnvironment(forceRefresh)
    set({ dispatchEnv: env })
    return env
  },

  installAgentCli: async (input) => {
    return await window.rail.installAgentCli(input)
  },

  openDispatchModal: (issue) => {
    set({ dispatchModalIssue: issue })
    void get().loadDispatchEnv()
  },

  closeDispatchModal: () => set({ dispatchModalIssue: null }),

  pickAndBindLocalRepo: async (repoNameWithOwner) => {
    const picked = await window.rail.pickLocalRepoDir(repoNameWithOwner)
    if (picked.canceled || !picked.path) {
      return { canceled: true }
    }
    const failedValidation = (
      validation: LocalRepoValidation | undefined
    ): LocalRepoValidation | undefined =>
      validation
        ? {
            ...validation,
            valid: false,
            repoRoot: null,
            error: validation.error ??
              (validation.remoteMatches === false ? 'Repository does not match' : undefined)
          }
        : validation
    if (!picked.validation?.valid || picked.validation.remoteMatches === false) {
      return {
        canceled: false,
        validation: failedValidation(picked.validation)
      }
    }
    const res = await window.rail.setRepoLocalPath(repoNameWithOwner, picked.path)
    get().setSnapshot(res.snapshot)
    const validation = res.validation ?? picked.validation
    if (validation && (!validation.valid || validation.remoteMatches === false)) {
      return { canceled: false, validation: failedValidation(validation) }
    }
    return { canceled: false, validation }
  },

  setRepoLocalPath: async (repoNameWithOwner, localPath) => {
    const res = await window.rail.setRepoLocalPath(repoNameWithOwner, localPath)
    get().setSnapshot(res.snapshot)
    return res.validation
  },

  setDispatchPrefs: async (prefs) => {
    const snap = await window.rail.setDispatchPreferences(prefs)
    get().setSnapshot(snap)
  },

  dispatchIssue: async (input) => {
    const res = await window.rail.dispatchIssue(input)
    get().setSnapshot(res.snapshot)
    const key = makeWorktreeKey(res.result.worktree.repoNameWithOwner, res.result.worktree.issueNumber)
    set((s) => ({
      worktreeStatusByKey: { ...s.worktreeStatusByKey, [key]: res.result.worktree }
    }))
    return res.result
  },

  refreshWorktreeStatuses: async () => {
    const list = await window.rail.listWorktreeStatuses()
    const next: Record<string, WorktreeRuntimeStatus> = {}
    for (const item of list) {
      next[makeWorktreeKey(item.repoNameWithOwner, item.issueNumber)] = item
    }
    set({ worktreeStatusByKey: next })
  },

  setWorktreeLock: async (input) => {
    const res = await window.rail.setWorktreeLock(input)
    get().setSnapshot(res.snapshot)
    const key = makeWorktreeKey(res.status.repoNameWithOwner, res.status.issueNumber)
    set((s) => ({
      worktreeStatusByKey: { ...s.worktreeStatusByKey, [key]: res.status }
    }))
    return res.status
  },

  preflightWorktree: async (repoNameWithOwner, issueNumber, fetchOrigin = true) => {
    return await window.rail.preflightWorktree(repoNameWithOwner, issueNumber, fetchOrigin)
  },

  removeWorktree: async (input) => {
    const res = await window.rail.removeWorktree(input)
    get().setSnapshot(res.snapshot)
    if (res.result.removed) {
      const key = makeWorktreeKey(input.repoNameWithOwner, input.issueNumber)
      set((s) => {
        const next = { ...s.worktreeStatusByKey }
        delete next[key]
        return { worktreeStatusByKey: next }
      })
    } else {
      void get().refreshWorktreeStatuses()
    }
    return res.result
  },

  cleanupCompletedWorktrees: async () => {
    const res = await window.rail.cleanupCompletedWorktrees()
    get().setSnapshot(res.snapshot)
    await get().refreshWorktreeStatuses()
    return res.result
  },

  openWorktreePath: async (worktreePath, action, terminalApp) => {
    return await window.rail.openWorktreePath(worktreePath, action, terminalApp)
  },

  // M5.4 Views
  loadProjectIcons: async () => {
    try {
      const projectIcons = await window.rail.getProjectIcons()
      set({ projectIcons })
    } catch {
      // Keep existing icons if the IPC read fails.
    }
  },

  loadOsIdentity: async () => {
    try {
      const osUsername = await window.rail.getOsUsername()
      set({ osUsername })
    } catch {
      set({ osUsername: '' })
    }
  },

  setProjectIcon: async (projectKey, iconId) => {
    const previous = get().projectIcons
    set({ projectIcons: { ...previous, [projectKey]: iconId } })
    try {
      const next = await window.rail.setProjectIcon(projectKey, iconId)
      set({ projectIcons: next })
    } catch {
      set({ projectIcons: previous })
    }
  },

  jumpToStatusFilter: (statusName, statusKey, containsClosed) => {
    set((s) => {
      const next = statusJumpState(statusName, statusKey, s.completedWindow, containsClosed === true)
      const completedWindow = next.completedWindow ?? s.completedWindow
      if (completedWindow !== s.completedWindow) {
        saveDisplayPrefs({ ...s, completedWindow })
      }
      return {
        activeTab: next.activeTab,
        filters: next.filters,
        filterMenuOpen: next.filterMenuOpen,
        selectedIssueItemId: next.selectedIssueItemId,
        ...(completedWindow !== s.completedWindow ? { completedWindow } : {})
      }
    })
  },

  setWorkstreamStatusFilters: (selection) => {
    set((s) => ({ filters: withWorkstreamStatusFilters(s.filters, selection) }))
  },

  relocateWorkspace: async (input) => {
    const res = await window.rail.workstream.relocate(input)
    const oldPath = input.currentPath?.trim()
    if (oldPath && oldPath !== res.root) {
      const icons = get().projectIcons
      const migrated = migrateProjectIconKey(icons, oldPath, res.root)
      if (migrated !== icons) set({ projectIcons: migrated })
    }
    if (oldPath && get().activeNav === 'local' && get().localRoot === oldPath) {
      set({ localRoot: res.root })
    }
    get().setSnapshot(res.snapshot)
    await get().refreshLocal()
    await get().loadProjectIcons()
    return res
  },

  // M5.3 Settings
  loadWorkerProfiles: async () => {
    set({ workerProfilesLoaded: false, workerProfilesError: false })
    try {
      const profiles = await window.rail.workerProfiles.get()
      set({ workerProfiles: profiles, workerProfilesLoaded: true })
    } catch (error) {
      set({ workerProfilesError: true })
      throw error
    }
  },

  saveWorkerProfiles: async (patch) => {
    set({ workerProfileBusy: true })
    try {
      const profiles = await window.rail.workerProfiles.update(patch)
      set({ workerProfiles: profiles, workerProfilesLoaded: true, workerProfilesError: false })
      return profiles
    } finally {
      set({ workerProfileBusy: false })
    }
  }
}))
