import { create } from 'zustand'
import type { GlobalWorkerProfilePatch, WorkerCli, WorkerCliId } from '../../../shared/settings-api'
import type { WorkerProfilesConfig } from '@rail/core/types'
import { canSyncHostPlugin, type HostPluginStatus } from '../../../shared/host-plugins'
import type { IssueFilterCondition } from '../../../shared/issue-filters'
import type {
  AddWorkspaceRepoInput,
  CreateLocalMilestoneInput,
  CreateLocalTaskInput,
  DispatchEnvironment,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  GlobalInbox,
  LocalTaskRow,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  OneStepCreateWorkspaceInput,
  OneStepCreateWorkspaceResult,
  PullRequestSyncScope,
  RailSnapshot,
  RailWorkspace,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  RunningAppInfo,
  SetTaskParentInput,
  SyncRefreshResult,
  ThemePreference,
  UpdateLocalTaskInput,
  WorkstreamIdentityPatch,
  WorkspaceIdentityPatch,
  WorkspaceRelocationResult
} from '../../../shared/types'
import {
  loadLanguagePreference,
  resolveLanguage,
  resolveUserErrorMessageKey,
  saveLanguagePreference,
  translate,
  type LanguagePreference
} from '../i18n/core'
import type { ProjectView as ActiveTab } from '../../../shared/project-navigation'
import { refreshSharedProjectData } from '../../../shared/project-workspace'
import { workspaceRepoAccountBindings } from '../../../shared/workspace-model'

export type ToastTone = 'done' | 'waiting'
export type NavMode = 'inbox' | 'pull_requests' | 'workspace'

const COLLAPSED_KEY = 'rail.workspaces.collapsed.v1'
const LAST_KEY = 'rail.workspaces.last.v1'

function loadCollapsed(): Record<string, boolean> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(COLLAPSED_KEY) : null
    return raw ? JSON.parse(raw) as Record<string, boolean> : {}
  } catch {
    return {}
  }
}

function saveCollapsed(value: Record<string, boolean>): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(COLLAPSED_KEY, JSON.stringify(value))
  } catch {
    // ignore storage errors
  }
}

function loadLastSelection(): { root: string | null; workstreamId: string | null; tab: ActiveTab } {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_KEY) : null
    if (!raw) return { root: null, workstreamId: null, tab: 'overview' }
    const parsed = JSON.parse(raw) as { root?: unknown; workstreamId?: unknown; tab?: unknown }
    return {
      root: typeof parsed.root === 'string' && parsed.root ? parsed.root : null,
      workstreamId: typeof parsed.workstreamId === 'string' && parsed.workstreamId ? parsed.workstreamId : null,
      tab: isActiveTab(parsed.tab) ? parsed.tab : 'overview'
    }
  } catch {
    return { root: null, workstreamId: null, tab: 'overview' }
  }
}

function isActiveTab(value: unknown): value is ActiveTab {
  return value === 'overview' || value === 'activity' || value === 'tasks' ||
    value === 'agents' || value === 'inbox' || value === 'prs' || value === 'files'
}

function saveLastSelection(root: string | null, workstreamId: string | null, tab: ActiveTab): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_KEY, JSON.stringify({ root, workstreamId, tab }))
    }
  } catch {
    // ignore storage errors
  }
}

let toastTimer: number | null = null

interface RailState {
  snapshot: RailSnapshot | null
  workspaces: RailWorkspace[]
  globalInbox: GlobalInbox
  activeNav: NavMode
  selectedWorkspaceRoot: string | null
  selectedWorkstreamId: string | null
  selectedIssueItemId: string | null
  activeTab: ActiveTab
  showRightPanel: boolean
  collapsedWorkspaces: Record<string, boolean>
  localRevision: number
  prRepoFilter: string | null
  filters: IssueFilterCondition[]
  osUsername: string

  // Settings
  createProjectOpen: boolean
  createProjectInitialRoot: string | null
  workspaceSettingsRoot: string | null
  settingsOpen: boolean
  commandPaletteOpen: boolean
  language: LanguagePreference
  toastMessage: string | null
  toastTone: ToastTone

  // Dock
  dockState: DockState | null
  runningApps: RunningAppInfo[]
  loadingRunningApps: boolean

  // Workers & hosts
  workerClis: WorkerCli[] | null
  workerBusy: boolean
  workerProfiles: WorkerProfilesConfig | null
  workerProfilesLoaded: boolean | null
  workerProfilesError: boolean
  workerProfileBusy: boolean
  hostPlugins: HostPluginStatus[]
  hostPluginBusy: 'list' | HostPluginStatus['id'] | null
  hostPluginFailed: boolean
  dispatchEnv: DispatchEnvironment | null

  // Actions
  setSnapshot: (snapshot: RailSnapshot) => void
  init: () => Promise<void>
  refreshWorkspaces: () => Promise<RailWorkspace[]>
  refreshCurrentView: () => Promise<SyncRefreshResult>
  loadGlobalInbox: () => Promise<void>
  setActiveNav: (nav: NavMode) => void
  selectWorkspace: (root: string) => void
  selectWorkstream: (root: string, workstreamId?: string | null, tab?: ActiveTab) => void
  clearSelection: () => void
  setActiveTab: (tab: ActiveTab) => void
  setShowRightPanel: (show: boolean) => void
  toggleWorkspaceCollapsed: (root: string) => void
  setPrRepoFilter: (repo: string | null) => void
  setFilters: (filters: IssueFilterCondition[]) => void
  selectIssue: (itemId: string | null) => void
  bumpLocalRevision: () => void

  setWorkspaceIdentity: (root: string, patch: WorkspaceIdentityPatch) => Promise<void>
  setWorkstreamIdentity: (root: string, workstreamId: string, patch: WorkstreamIdentityPatch) => Promise<void>
  createLocalMilestone: (input: CreateLocalMilestoneInput) => Promise<LocalTaskRow>
  createLocalTask: (input: CreateLocalTaskInput) => Promise<LocalTaskRow>
  updateLocalTask: (input: UpdateLocalTaskInput) => Promise<LocalTaskRow>
  setTaskParent: (input: SetTaskParentInput) => Promise<LocalTaskRow>
  createWorkspaceOneStep: (input: OneStepCreateWorkspaceInput) => Promise<OneStepCreateWorkspaceResult>
  adoptWorkstreams: (root: string, ids: string[]) => Promise<void>
  removeWorkstream: (root: string, workstreamId: string) => Promise<void>
  renameWorkspace: (root: string, name: string) => Promise<void>
  renameWorkstream: (root: string, workstreamId: string, name: string) => Promise<void>
  addWorkspaceRepo: (root: string, input: AddWorkspaceRepoInput) => Promise<void>
  removeWorkspaceRepo: (root: string, target: string) => Promise<void>
  removeWorkspace: (root: string) => Promise<void>
  relocateWorkspace: (root: string, replacement: string) => Promise<WorkspaceRelocationResult>
  relocationCandidates: (root: string) => Promise<string[]>

  // Sync / PRs / accounts
  syncAccount: (login: string) => Promise<SyncRefreshResult>
  syncPullRequests: (scope?: PullRequestSyncScope) => Promise<SyncRefreshResult>
  refreshAccounts: () => Promise<void>
  refreshAccountRepos: (login: string) => Promise<void>
  setAccountEnabled: (login: string, enabled: boolean) => Promise<void>
  addPatAccount: (token: string) => Promise<void>
  removeAccount: (login: string) => Promise<void>
  mergePullRequest: (input: MergePullRequestInput) => Promise<RailSnapshot>
  markPullRequestReady: (input: MarkPullRequestReadyInput) => Promise<RailSnapshot>
  mergePrFromList: (pr: { id: string; accountLogin: string; repoNameWithOwner?: string; headRefOid?: string | null; state?: string; isDraft?: boolean }, method: 'MERGE' | 'SQUASH' | 'REBASE') => Promise<void>
  markPrReadyFromList: (pr: { id: string; accountLogin: string; repoNameWithOwner?: string; isDraft?: boolean }) => Promise<void>
  setTheme: (theme: ThemePreference) => Promise<void>
  setFontSize: (fontSize: FontSizePreference) => Promise<void>
  setLanguage: (language: LanguagePreference) => void
  showToast: (message: string, tone?: ToastTone) => void
  toggleAlwaysOnTop: () => Promise<void>
  toggleCompactWidth: () => Promise<void>

  // Settings / workers / hosts / dock
  setCreateProjectOpen: (open: boolean, initialRoot?: string | null) => void
  setWorkspaceSettingsRoot: (root: string | null) => void
  setSettingsOpen: (open: boolean) => void
  setCommandPaletteOpen: (open: boolean) => void
  loadOsIdentity: () => Promise<void>
  loadDispatchEnv: (forceRefresh?: boolean) => Promise<DispatchEnvironment>
  refreshWorkers: (install?: WorkerCliId) => Promise<void>
  loadWorkerProfiles: () => Promise<void>
  saveWorkerProfiles: (patch: GlobalWorkerProfilePatch) => Promise<WorkerProfilesConfig>
  loadHostPlugins: () => Promise<void>
  syncHostPlugin: (id: HostPluginStatus['id']) => Promise<HostPluginStatus | undefined>
  initDock: () => Promise<void>
  setDockState: (dockState: DockState) => void
  refreshRunningApps: () => Promise<void>
  attachToApp: (input: DockAttachInput) => Promise<void>
  detachFromApp: () => Promise<void>
  updateDockOptions: (opts: DockOptionsInput) => Promise<void>
  requestDockAccessibility: () => Promise<void>
  removeWorktree: (input: RemoveWorktreeInput) => Promise<RemoveWorktreeResult>
}

const EMPTY_INBOX: GlobalInbox = { totalPending: 0, items: [] }
const language = loadLanguagePreference()
const lastSelection = loadLastSelection()

function translateError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function findEnabledAccount(
  accounts: RailSnapshot['accounts'] | undefined,
  login: string | null | undefined
): RailSnapshot['accounts'][number] | null {
  const needle = login?.trim().toLowerCase()
  if (!accounts || !needle) return null
  return accounts.find(
    (account) => account.enabled !== false && account.login.trim().toLowerCase() === needle
  ) ?? null
}

function fallbackEnabledPullRequestAccount(
  state: Pick<RailState, 'snapshot'>,
  pr: { accountLogin: string },
  repoKey: string | undefined
): string {
  const accounts = state.snapshot?.accounts
  if (!accounts) return pr.accountLogin
  const enabled = accounts.filter((account) => account.enabled !== false)
  const direct = findEnabledAccount(enabled, pr.accountLogin)
  if (direct) return direct.login
  if (repoKey) {
    const row = state.snapshot?.pullRequests.find((candidate) =>
      candidate.repoNameWithOwner.trim().toLowerCase() === repoKey &&
      Boolean(findEnabledAccount(enabled, candidate.accountLogin))
    )
    if (row) return findEnabledAccount(enabled, row.accountLogin)!.login
    const cached = state.snapshot?.repos.find((candidate) =>
      candidate.nameWithOwner.trim().toLowerCase() === repoKey &&
      Boolean(findEnabledAccount(enabled, candidate.accountLogin))
    )
    if (cached) return findEnabledAccount(enabled, cached.accountLogin)!.login
  }
  return enabled[0]?.login ?? pr.accountLogin
}

function preferredPullRequestAccount(
  state: Pick<RailState, 'workspaces' | 'selectedWorkspaceRoot' | 'snapshot'>,
  pr: { id: string; accountLogin: string; repoNameWithOwner?: string }
): string {
  const accounts = state.snapshot?.accounts
  const workspace = state.workspaces.find((item) => item.root === state.selectedWorkspaceRoot)
  let repoKey = pr.repoNameWithOwner?.trim().toLowerCase()
  if (!repoKey) {
    const candidates = state.snapshot?.pullRequests.filter((candidate) => candidate.id === pr.id) ?? []
    const matched = candidates.find(
      (candidate) => candidate.accountLogin.trim().toLowerCase() === pr.accountLogin.trim().toLowerCase()
    ) ?? candidates[0]
    repoKey = matched?.repoNameWithOwner.trim().toLowerCase()
  }
  if (workspace) {
    const bindings = workspaceRepoAccountBindings(workspace.repos, accounts)
    const linked = repoKey ? bindings[repoKey] : undefined
    if (linked) {
      if (!accounts) return linked
      const bound = findEnabledAccount(accounts, linked)
      if (!bound) return fallbackEnabledPullRequestAccount(state, pr, repoKey)
      const boundHasCachedRows = Boolean(repoKey) && (state.snapshot?.pullRequests ?? []).some(
        (row) =>
          row.repoNameWithOwner.trim().toLowerCase() === repoKey &&
          row.accountLogin.trim().toLowerCase() === bound.login.trim().toLowerCase()
      )
      if (boundHasCachedRows) return bound.login
      // A fallback account may have synced this repository while the bound
      // account failed, so follow the PR's actual enabled account.
      const syncedRows = repoKey
        ? (state.snapshot?.pullRequests ?? []).filter(
            (row) => row.repoNameWithOwner.trim().toLowerCase() === repoKey
          )
        : []
      const syncedRow = syncedRows.find((row) => row.id === pr.id &&
        Boolean(findEnabledAccount(accounts, row.accountLogin))) ??
        syncedRows.find((row) => Boolean(findEnabledAccount(accounts, row.accountLogin)))
      if (syncedRow) return findEnabledAccount(accounts, syncedRow.accountLogin)!.login
      return fallbackEnabledPullRequestAccount(state, pr, repoKey)
    }
  }
  return fallbackEnabledPullRequestAccount(state, pr, repoKey)
}

export const useRailStore = create<RailState>((set, get) => {
  const notifyRefresh = (result: SyncRefreshResult): void => {
    const { language: lang, showToast: toast } = get()
    const resolved = resolveLanguage(lang)
    if (result.status === 'cooldown' && result.cooldownRemainingSec) {
      toast(translate(resolved, 'toast.syncCooldown', { sec: result.cooldownRemainingSec }))
    } else if (result.status === 'rate_limited') {
      toast(translate(resolved, 'toast.syncRateLimited', {
        time: result.retryAt ? new Date(result.retryAt).toLocaleTimeString() : ''
      }), 'waiting')
    } else if (result.status === 'error') {
      toast(translate(resolved, 'toast.syncListOnly'), 'waiting')
    }
  }

  const selectResolved = (workspaces: RailWorkspace[], root: string | null, streamId: string | null): {
    root: string | null
    workstreamId: string | null
  } => {
    const workspace = root ? workspaces.find((item) => item.root === root) : undefined
    if (!workspace) return { root: null, workstreamId: null }
    const stream = (streamId ? workspace.workstreams.find((item) => item.id === streamId) : undefined) ??
      workspace.workstreams.find((item) => item.id === workspace.activeWorkstreamId) ??
      workspace.workstreams.find((item) => !item.archived) ??
      workspace.workstreams[0]
    return { root: workspace.root, workstreamId: stream?.id ?? null }
  }

  return {
    snapshot: null,
    workspaces: [],
    globalInbox: EMPTY_INBOX,
    activeNav: 'workspace',
    selectedWorkspaceRoot: lastSelection.root,
    selectedWorkstreamId: lastSelection.workstreamId,
    selectedIssueItemId: null,
    activeTab: lastSelection.tab,
    showRightPanel: true,
    collapsedWorkspaces: loadCollapsed(),
    localRevision: 0,
    prRepoFilter: null,
    filters: [],
    osUsername: '',

    createProjectOpen: false,
    createProjectInitialRoot: null,
    workspaceSettingsRoot: null,
    settingsOpen: false,
    commandPaletteOpen: false,
    language,
    toastMessage: null,
    toastTone: 'done',

    dockState: null,
    runningApps: [],
    loadingRunningApps: false,

    workerClis: null,
    workerBusy: false,
    workerProfiles: null,
    workerProfilesLoaded: null,
    workerProfilesError: false,
    workerProfileBusy: false,
    hostPlugins: [],
    hostPluginBusy: null,
    hostPluginFailed: false,
    dispatchEnv: null,

    setSnapshot: (snapshot) => set({ snapshot }),

    init: async () => {
      const [snapshot, workspaces, inbox, osUsername] = await Promise.all([
        window.rail.getSnapshot().catch(() => null),
        window.rail.workspaces.list().catch(() => [] as RailWorkspace[]),
        window.rail.workstream.getGlobalInbox().catch(() => EMPTY_INBOX),
        window.rail.getOsUsername().catch(() => '')
      ])
      const current = get()
      let activeNav = current.activeNav
      let selected = selectResolved(workspaces, current.selectedWorkspaceRoot, current.selectedWorkstreamId)
      if (!selected.root) {
        const first = workspaces[0]
        if (first) {
          selected = selectResolved(workspaces, first.root, first.activeWorkstreamId)
          if (activeNav === 'workspace') activeNav = 'workspace'
        } else {
          activeNav = 'inbox'
        }
      }
      set({
        snapshot,
        workspaces,
        globalInbox: inbox,
        osUsername,
        activeNav,
        selectedWorkspaceRoot: selected.root,
        selectedWorkstreamId: selected.workstreamId
      })
      if (selected.root) {
        void window.rail.workstream.watchProject(selected.root, selected.workstreamId ?? undefined).catch(() => {})
      }
      void get().initDock()
      if (snapshot) {
        const root = document.documentElement
        root.classList.toggle('dark', snapshot.settings.resolvedTheme === 'dark')
        root.dataset.fontSize = snapshot.settings.fontSize
      }
    },

    refreshWorkspaces: async () => {
      const workspaces = await window.rail.workspaces.list()
      const current = get()
      const selected = selectResolved(workspaces, current.selectedWorkspaceRoot, current.selectedWorkstreamId)
      set({
        workspaces,
        selectedWorkspaceRoot: selected.root,
        selectedWorkstreamId: selected.workstreamId,
        ...(selected.root ? {} : { activeNav: current.activeNav === 'workspace' ? 'inbox' : current.activeNav })
      })
      return workspaces
    },

    refreshCurrentView: async () => {
      const { activeNav, selectedWorkspaceRoot, selectedWorkstreamId, workspaces } = get()
      let scope: PullRequestSyncScope | undefined
      if (activeNav === 'workspace' && selectedWorkspaceRoot) {
        scope = { workspaceRoot: selectedWorkspaceRoot, workstreamId: selectedWorkstreamId ?? undefined }
      } else if (activeNav === 'pull_requests') {
        scope = { repos: workspaces.flatMap((item) => item.githubRepos) }
      }
      if (!scope) {
        const workspaceList = await window.rail.workspaces.list()
        const inbox = await window.rail.workstream.getGlobalInbox().catch(() => EMPTY_INBOX)
        set({ workspaces: workspaceList, globalInbox: inbox })
        return { status: 'refreshed' }
      }
      const res = await window.rail.syncPullRequests(scope)
      set({ snapshot: res.snapshot })
      notifyRefresh(res.result)
      return res.result
    },

    loadGlobalInbox: async () => {
      try {
        const globalInbox = await window.rail.workstream.getGlobalInbox()
        set({ globalInbox })
      } catch {
        // keep existing inbox on transient read failures
      }
    },

    setActiveNav: (activeNav) => {
      const current = get()
      set({ activeNav })
      saveLastSelection(current.selectedWorkspaceRoot, current.selectedWorkstreamId, current.activeTab)
      if (activeNav === 'inbox') void get().loadGlobalInbox()
    },

    selectWorkspace: (root) => {
      const workspace = get().workspaces.find((item) => item.root === root)
      if (!workspace) return
      const streamId = workspace.activeWorkstreamId ?? workspace.workstreams[0]?.id ?? null
      get().selectWorkstream(root, streamId)
    },

    selectWorkstream: (root, workstreamId, tab) => {
      const workspace = get().workspaces.find((item) => item.root === root)
      if (!workspace) return
      const stream = (workstreamId ? workspace.workstreams.find((item) => item.id === workstreamId) : undefined) ??
        workspace.workstreams.find((item) => item.id === workspace.activeWorkstreamId) ??
        workspace.workstreams[0]
      const nextTab = tab ?? get().activeTab
      set((state) => ({
        activeNav: 'workspace',
        selectedWorkspaceRoot: workspace.root,
        selectedWorkstreamId: stream?.id ?? null,
        activeTab: nextTab,
        selectedIssueItemId: null,
        prRepoFilter: null,
        filters: [],
        collapsedWorkspaces: state.collapsedWorkspaces[workspace.root]
          ? (() => {
              const next = { ...state.collapsedWorkspaces, [workspace.root]: false }
              saveCollapsed(next)
              return next
            })()
          : state.collapsedWorkspaces
      }))
      saveLastSelection(workspace.root, stream?.id ?? null, nextTab)
      void window.rail.workstream.watchProject(workspace.root, stream?.id ?? undefined).catch(() => {})
    },

    clearSelection: () => {
      set({ selectedWorkspaceRoot: null, selectedWorkstreamId: null, selectedIssueItemId: null })
      saveLastSelection(null, null, get().activeTab)
    },

    setActiveTab: (activeTab) => {
      set({ activeTab, selectedIssueItemId: null })
      const { selectedWorkspaceRoot, selectedWorkstreamId } = get()
      saveLastSelection(selectedWorkspaceRoot, selectedWorkstreamId, activeTab)
      if (activeTab === 'prs' && selectedWorkspaceRoot) {
        const workspace = get().workspaces.find((item) => item.root === selectedWorkspaceRoot)
        if (workspace && workspace.githubRepos.length > 0) {
          void window.rail.syncPullRequests({ workspaceRoot: selectedWorkspaceRoot, workstreamId: selectedWorkstreamId ?? undefined })
            .then((res) => set({ snapshot: res.snapshot }))
            .catch(() => {})
        }
      }
    },

    setShowRightPanel: (showRightPanel) => set({ showRightPanel }),
    toggleWorkspaceCollapsed: (root) => set((state) => {
      const next = { ...state.collapsedWorkspaces, [root]: !state.collapsedWorkspaces[root] }
      saveCollapsed(next)
      return { collapsedWorkspaces: next }
    }),
    setPrRepoFilter: (prRepoFilter) => set({ prRepoFilter }),
    setFilters: (filters) => set({ filters }),
    selectIssue: (selectedIssueItemId) => set({ selectedIssueItemId }),
    bumpLocalRevision: () => set((state) => ({ localRevision: state.localRevision + 1 })),

    setWorkspaceIdentity: async (root, patch) => {
      const workspaces = await window.rail.workspaces.setWorkspaceIdentity(root, patch)
      set({ workspaces })
    },

    setWorkstreamIdentity: async (root, workstreamId, patch) => {
      const workspaces = await window.rail.workspaces.setWorkstreamIdentity(root, workstreamId, patch)
      set({ workspaces })
    },

    createLocalMilestone: async (input) => {
      const task = await window.rail.workstream.createLocalMilestone(input)
      set((state) => ({ localRevision: state.localRevision + 1 }))
      refreshSharedProjectData()
      return task
    },

    createLocalTask: async (input) => {
      const task = await window.rail.workstream.createLocalTask(input)
      set((state) => ({ localRevision: state.localRevision + 1 }))
      refreshSharedProjectData()
      return task
    },

    updateLocalTask: async (input) => {
      const task = await window.rail.workstream.updateLocalTask(input)
      set((state) => ({ localRevision: state.localRevision + 1 }))
      refreshSharedProjectData()
      return task
    },

    setTaskParent: async (input) => {
      const task = await window.rail.workstream.setTaskParent(input)
      set((state) => ({ localRevision: state.localRevision + 1 }))
      refreshSharedProjectData()
      return task
    },

    createWorkspaceOneStep: async (input) => {
      const result = await window.rail.workspaces.createOneStep(input)
      set({ workspaces: result.workspaces, createProjectOpen: false, createProjectInitialRoot: null })
      get().selectWorkstream(result.workspace.root, result.workstream.id, 'overview')
      return result
    },

    adoptWorkstreams: async (root, ids) => {
      const workspaces = await window.rail.workspaces.adoptWorkstreams(root, ids)
      set({ workspaces })
      if (ids[0]) get().selectWorkstream(root, ids[0], 'overview')
    },

    removeWorkstream: async (root, workstreamId) => {
      const workspaces = await window.rail.workspaces.removeWorkstream(root, workstreamId)
      const current = get()
      const removedSelected = current.selectedWorkspaceRoot === root && current.selectedWorkstreamId === workstreamId
      const selected = selectResolved(
        workspaces,
        removedSelected ? root : current.selectedWorkspaceRoot,
        removedSelected ? null : current.selectedWorkstreamId
      )
      set({
        workspaces,
        selectedWorkspaceRoot: selected.root,
        selectedWorkstreamId: selected.workstreamId
      })
      if (selected.root) {
        void window.rail.workstream.watchProject(selected.root, selected.workstreamId ?? undefined).catch(() => {})
      } else if (removedSelected) {
        void window.rail.workstream.watchProject(null).catch(() => {})
      }
    },

    renameWorkspace: async (root, name) => {
      const workspaces = await window.rail.workspaces.renameWorkspace(root, name)
      set({ workspaces })
    },

    renameWorkstream: async (root, workstreamId, name) => {
      const workspaces = await window.rail.workspaces.renameWorkstream(root, workstreamId, name)
      set({ workspaces })
    },

    addWorkspaceRepo: async (root, input) => {
      const workspaces = await window.rail.workspaces.addRepo(root, input)
      set({ workspaces })
    },

    removeWorkspaceRepo: async (root, target) => {
      const workspaces = await window.rail.workspaces.removeRepo(root, target)
      set({ workspaces })
    },

    removeWorkspace: async (root) => {
      const workspaces = await window.rail.workspaces.remove(root)
      const current = get()
      const selected = current.selectedWorkspaceRoot === root
        ? selectResolved(workspaces, workspaces[0]?.root ?? null, workspaces[0]?.activeWorkstreamId ?? null)
        : selectResolved(workspaces, current.selectedWorkspaceRoot, current.selectedWorkstreamId)
      set({
        workspaces,
        selectedWorkspaceRoot: selected.root,
        selectedWorkstreamId: selected.workstreamId,
        activeNav: selected.root ? current.activeNav : 'inbox',
        workspaceSettingsRoot: current.workspaceSettingsRoot === root ? null : current.workspaceSettingsRoot
      })
      if (selected.root) void window.rail.workstream.watchProject(selected.root, selected.workstreamId ?? undefined).catch(() => {})
      else void window.rail.workstream.watchProject(null).catch(() => {})
    },

    relocateWorkspace: async (root, replacement) => {
      const result = await window.rail.workspaces.relocate(root, replacement)
      const current = get()
      const nextRoot = current.selectedWorkspaceRoot === root
        ? result.workspaces.find((workspace) => workspace.root === result.root)?.root ?? result.root
        : current.selectedWorkspaceRoot
      const selected = selectResolved(result.workspaces, nextRoot, current.selectedWorkstreamId)
      set({
        workspaces: result.workspaces,
        selectedWorkspaceRoot: selected.root,
        selectedWorkstreamId: selected.workstreamId,
        workspaceSettingsRoot: current.workspaceSettingsRoot === root ? result.root : current.workspaceSettingsRoot
      })
      if (selected.root) void window.rail.workstream.watchProject(selected.root, selected.workstreamId ?? undefined).catch(() => {})
      return result
    },

    relocationCandidates: (root) => window.rail.workspaces.relocationCandidates(root),

    syncAccount: async (login) => {
      const res = await window.rail.syncAccount(login)
      set({ snapshot: res.snapshot })
      notifyRefresh(res.result)
      return res.result
    },

    syncPullRequests: async (scope) => {
      const res = await window.rail.syncPullRequests(scope)
      set({ snapshot: res.snapshot })
      notifyRefresh(res.result)
      return res.result
    },

    refreshAccounts: async () => {
      const snapshot = await window.rail.refreshAccounts()
      set({ snapshot })
    },

    refreshAccountRepos: async (login) => {
      const snapshot = await window.rail.refreshAccountRepos(login)
      set({ snapshot })
    },

    setAccountEnabled: async (login, enabled) => {
      const snapshot = await window.rail.setAccountEnabled(login, enabled)
      set({ snapshot })
    },

    addPatAccount: async (token) => {
      const snapshot = await window.rail.addPatAccount(token)
      set({ snapshot })
    },

    removeAccount: async (login) => {
      const snapshot = await window.rail.removeAccount(login)
      set({ snapshot })
    },

    mergePullRequest: async (input) => {
      const res = await window.rail.mergePullRequest(input)
      set({ snapshot: res.snapshot })
      return res.snapshot
    },

    markPullRequestReady: async (input) => {
      const res = await window.rail.markPullRequestReady(input)
      set({ snapshot: res.snapshot })
      return res.snapshot
    },

    mergePrFromList: async (pr, method) => {
      try {
        await get().mergePullRequest({
          accountLogin: preferredPullRequestAccount(get(), pr),
          pullRequestId: pr.id,
          mergeMethod: method,
          expectedHeadOid: pr.headRefOid ?? ''
        })
      } catch (error) {
        get().showToast(translate(resolveLanguage(get().language), resolveUserErrorMessageKey(error instanceof Error ? error.message : String(error), 'mutation')), 'waiting')
      }
    },

    markPrReadyFromList: async (pr) => {
      try {
        await get().markPullRequestReady({
          accountLogin: preferredPullRequestAccount(get(), pr),
          pullRequestId: pr.id
        })
      } catch (error) {
        get().showToast(translate(resolveLanguage(get().language), resolveUserErrorMessageKey(error instanceof Error ? error.message : String(error), 'mutation')), 'waiting')
      }
    },

    setTheme: async (theme) => {
      const snapshot = await window.rail.setTheme(theme)
      set({ snapshot })
    },

    setFontSize: async (fontSize) => {
      const snapshot = await window.rail.setFontSize(fontSize)
      set({ snapshot })
    },

    setLanguage: (language) => {
      saveLanguagePreference(language)
      set({ language })
    },

    showToast: (message, tone = 'done') => {
      if (toastTimer !== null) window.clearTimeout(toastTimer)
      set({ toastMessage: message, toastTone: tone })
      toastTimer = window.setTimeout(() => {
        toastTimer = null
        set({ toastMessage: null })
      }, 1800)
    },

    toggleAlwaysOnTop: async () => {
      const current = get().snapshot?.settings.alwaysOnTop ?? false
      const snapshot = await window.rail.setAlwaysOnTop(!current)
      set({ snapshot })
    },

    toggleCompactWidth: async () => {
      const snapshot = await window.rail.toggleCompactWidth()
      set({ snapshot })
    },

    setCreateProjectOpen: (createProjectOpen, initialRoot = null) => set({
      createProjectOpen,
      createProjectInitialRoot: createProjectOpen ? initialRoot : null
    }),
    setWorkspaceSettingsRoot: (workspaceSettingsRoot) => set({ workspaceSettingsRoot }),
    setSettingsOpen: (settingsOpen) => set(
      settingsOpen ? { settingsOpen, workerClis: null } : { settingsOpen }
    ),
    setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),

    loadOsIdentity: async () => {
      try {
        set({ osUsername: await window.rail.getOsUsername() })
      } catch {
        set({ osUsername: '' })
      }
    },

    loadDispatchEnv: async (forceRefresh) => {
      const dispatchEnv = await window.rail.getDispatchEnvironment(forceRefresh)
      set({ dispatchEnv })
      return dispatchEnv
    },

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

    loadWorkerProfiles: async () => {
      set({ workerProfilesLoaded: false, workerProfilesError: false })
      try {
        const workerProfiles = await window.rail.workerProfiles.get()
        set({ workerProfiles, workerProfilesLoaded: true })
      } catch (error) {
        set({ workerProfilesError: true })
        throw error
      }
    },

    saveWorkerProfiles: async (patch) => {
      set({ workerProfileBusy: true })
      try {
        const workerProfiles = await window.rail.workerProfiles.update(patch)
        set({ workerProfiles, workerProfilesLoaded: true, workerProfilesError: false })
        return workerProfiles
      } finally {
        set({ workerProfileBusy: false })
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
        return undefined
      } finally {
        set({ hostPluginBusy: null })
      }
    },

    initDock: async () => {
      const dockState = await window.rail.getDockState()
      if (dockState) set({ dockState })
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
      if (dockState) set({ dockState })
    },
    detachFromApp: async () => {
      const dockState = await window.rail.detachDock()
      if (dockState) set({ dockState })
    },
    updateDockOptions: async (opts) => {
      const dockState = await window.rail.updateDockOptions(opts)
      if (dockState) set({ dockState })
    },
    requestDockAccessibility: async () => {
      const dockState = await window.rail.requestDockAccessibility()
      if (dockState) set({ dockState })
    },

    removeWorktree: async (input) => {
      const res = await window.rail.removeWorktree(input)
      set({ snapshot: res.snapshot })
      return res.result
    }
  }
})

export { translateError }
