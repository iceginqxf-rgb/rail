import { contextBridge, ipcRenderer } from 'electron'
import type {
  AccountApiUsage,
  AddWorkspaceRepoInput,
  BatchCleanupWorktreesResult,
  CreateLocalMilestoneInput,
  CreateLocalTaskInput,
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
  LinkedIssueSummary,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  OneStepCreateWorkspaceInput,
  OneStepCreateWorkspaceResult,
  PullRequestSyncScope,
  RailSnapshot,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  RunningAppsResponse,
  SetTaskParentInput,
  SyncRefreshResult,
  TaskIssueLinkInput,
  UpdateLocalTaskInput,
  TaskIssueLinkResult,
  TaskIssueListInput,
  TaskIssueLookupInput,
  TaskIssueRow,
  TaskIssueUnlinkInput,
  TaskIssueUnlinkResult,
  ThemePreference,
  WorkstreamApi,
  WorkstreamUpdate,
  WorkspaceApi,
  WorkspaceIdentityPatch,
  WorkspaceRelocationResult,
  WorktreeLockInput,
  WorktreePreflightResult,
  WorktreeRuntimeStatus
} from '../shared/types'
import {
  settingsApi,
  type GhWebLoginStartResult,
  type GhWebLoginStatus,
  type HostPluginsApi,
  type WorkerClisApi,
  type WorkerProfilesApi
} from '../shared/settings-api'
import type { IssueReadTrigger } from '../shared/sync-policy'

export interface RailApi {
  platform: string
  workspaces: WorkspaceApi
  workstream: WorkstreamApi
  hostPlugins: HostPluginsApi
  workerClis: WorkerClisApi
  workerProfiles: WorkerProfilesApi
  getSnapshot: () => Promise<RailSnapshot>
  refreshAccounts: () => Promise<RailSnapshot>
  refreshAccountRepos: (login: string) => Promise<RailSnapshot>
  refreshCurrentView: () => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  syncAccount: (login: string) => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  syncPullRequests: (
    scope?: PullRequestSyncScope
  ) => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  getIssueActivity: (issueId: string) => Promise<IssueActivityPayload>
  listTaskIssues: (input: TaskIssueListInput) => Promise<TaskIssueRow[]>
  lookupTaskIssue: (input: TaskIssueLookupInput) => Promise<LinkedIssueSummary>
  linkTaskIssue: (input: TaskIssueLinkInput) => Promise<TaskIssueLinkResult>
  unlinkTaskIssue: (input: TaskIssueUnlinkInput) => Promise<TaskIssueUnlinkResult>
  loadComments: (
    accountLogin: string,
    issueId: string,
    trigger?: IssueReadTrigger
  ) => Promise<IssueActivityPayload>
  mergePullRequest: (
    input: MergePullRequestInput
  ) => Promise<{ activity: IssueActivityPayload | null; snapshot: RailSnapshot }>
  markPullRequestReady: (
    input: MarkPullRequestReadyInput
  ) => Promise<{ activity: IssueActivityPayload | null; snapshot: RailSnapshot }>
  setAccountEnabled: (login: string, enabled: boolean) => Promise<RailSnapshot>
  addPatAccount: (token: string) => Promise<RailSnapshot>
  getApiUsage: () => Promise<AccountApiUsage[]>
  setWindowVisible: (visible: boolean) => void
  removeAccount: (login: string) => Promise<RailSnapshot>
  setTheme: (theme: ThemePreference) => Promise<RailSnapshot>
  setFontSize: (fontSize: FontSizePreference) => Promise<RailSnapshot>
  openExternal: (url: string) => Promise<void>
  setAlwaysOnTop: (flag: boolean) => Promise<RailSnapshot>
  toggleCompactWidth: () => Promise<RailSnapshot>
  onSyncUpdated: (cb: (snapshot: RailSnapshot) => void) => () => void
  getDockState: () => Promise<DockState | null>
  listRunningApps: () => Promise<RunningAppsResponse>
  attachDock: (input: DockAttachInput) => Promise<DockState | null>
  detachDock: () => Promise<DockState | null>
  updateDockOptions: (opts: DockOptionsInput) => Promise<DockState | null>
  requestDockAccessibility: () => Promise<DockState | null>
  onDockUpdated: (cb: (state: DockState) => void) => () => void
  getDispatchEnvironment: (forceRefresh?: boolean) => Promise<DispatchEnvironment>
  installAgentCli: (input: InstallAgentCliInput) => Promise<InstallAgentCliResult>
  pickLocalDirectory: () => Promise<{ canceled: boolean; path?: string }>
  pickLocalRepoDir: (
    expectedRepo?: string
  ) => Promise<{ canceled: boolean; path?: string }>
  setDispatchPreferences: (prefs: DispatchPreferencesInput) => Promise<RailSnapshot>
  dispatchIssue: (
    input: DispatchIssueInput
  ) => Promise<{ result: DispatchIssueResult; snapshot: RailSnapshot }>
  listWorktreeStatuses: () => Promise<WorktreeRuntimeStatus[]>
  setWorktreeLock: (
    input: WorktreeLockInput
  ) => Promise<{ status: WorktreeRuntimeStatus; snapshot: RailSnapshot }>
  preflightWorktree: (
    repoNameWithOwner: string,
    issueNumber: number,
    fetchOrigin?: boolean
  ) => Promise<WorktreePreflightResult>
  removeWorktree: (
    input: RemoveWorktreeInput
  ) => Promise<{ result: RemoveWorktreeResult; snapshot: RailSnapshot }>
  cleanupCompletedWorktrees: () => Promise<{
    result: BatchCleanupWorktreesResult
    snapshot: RailSnapshot
  }>
  onWorktreesAutoCleaned: (cb: (issueNumbers: number[]) => void) => () => void
  openWorktreePath: (
    worktreePath: string,
    action: 'finder' | 'terminal',
    terminalApp?: DispatchTerminalId
  ) => Promise<boolean>
  getOsUsername: () => Promise<string>
  openLocalDirectory: (path: string) => Promise<boolean>
  startGhWebLogin: () => Promise<GhWebLoginStartResult>
  getGhWebLoginStatus: (sessionId: string) => Promise<GhWebLoginStatus>
  cancelGhWebLogin: () => Promise<void>
}

const api: RailApi = {
  platform: process.platform,
  ...settingsApi((channel, ...args) => ipcRenderer.invoke(channel, ...args)),
  workspaces: {
    list: () => ipcRenderer.invoke('rail:workspace-list'),
    inspect: (path: string) => ipcRenderer.invoke('rail:workspace-inspect', path),
    createOneStep: (input: OneStepCreateWorkspaceInput) =>
      ipcRenderer.invoke('rail:workspace-create-one-step', input),
    adoptWorkstreams: (root: string, ids: string[]) =>
      ipcRenderer.invoke('rail:workspace-adopt', root, ids),
    removeWorkstream: (root: string, workstreamId: string) =>
      ipcRenderer.invoke('rail:workspace-remove-workstream', root, workstreamId),
    renameWorkspace: (root: string, name: string) =>
      ipcRenderer.invoke('rail:workspace-rename', root, name),
    renameWorkstream: (root: string, workstreamId: string, name: string) =>
      ipcRenderer.invoke('rail:workspace-rename-workstream', root, workstreamId, name),
    setWorkspaceIdentity: (root: string, patch: WorkspaceIdentityPatch) =>
      ipcRenderer.invoke('rail:workspace-set-identity', root, patch),
    setWorkstreamIdentity: (root: string, workstreamId: string, patch) =>
      ipcRenderer.invoke('rail:workspace-set-workstream-identity', root, workstreamId, patch),
    addRepo: (root: string, input: AddWorkspaceRepoInput) =>
      ipcRenderer.invoke('rail:workspace-add-repo', root, input),
    removeRepo: (root: string, target: string) =>
      ipcRenderer.invoke('rail:workspace-remove-repo', root, target),
    remove: (root: string) => ipcRenderer.invoke('rail:workspace-remove', root),
    relocate: (root: string, replacement: string): Promise<WorkspaceRelocationResult> =>
      ipcRenderer.invoke('rail:workspace-relocate', root, replacement),
    relocationCandidates: (root: string) =>
      ipcRenderer.invoke('rail:workspace-relocation-candidates', root)
  },
  workstream: {
    callTool: (root, name, args, workstreamId) =>
      ipcRenderer.invoke('rail:workstream-call-tool', root, name, args, workstreamId),
    getProjectBrief: (root, workstreamId) =>
      ipcRenderer.invoke('rail:workstream-brief', root, workstreamId),
    getLocalProject: (root, workstreamId) =>
      ipcRenderer.invoke('rail:workstream-local-data', root, workstreamId),
    createLocalMilestone: (input: CreateLocalMilestoneInput) =>
      ipcRenderer.invoke('rail:local-milestone-create', input),
    createLocalTask: (input: CreateLocalTaskInput) =>
      ipcRenderer.invoke('rail:local-task-create', input),
    updateLocalTask: (input: UpdateLocalTaskInput) =>
      ipcRenderer.invoke('rail:local-task-update', input),
    setTaskParent: (input: SetTaskParentInput) =>
      ipcRenderer.invoke('rail:local-task-parent', input),
    getGlobalInbox: () => ipcRenderer.invoke('rail:workstream-inbox'),
    watchProject: (root, workstreamId) =>
      ipcRenderer.invoke('rail:workstream-watch', root, workstreamId),
    openLocalPath: (root, file, workstreamId) =>
      ipcRenderer.invoke('rail:workstream-open', root, file, workstreamId),
    onUpdated: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, update: WorkstreamUpdate) => callback(update)
      ipcRenderer.on('rail:workstream-updated', listener)
      return () => ipcRenderer.removeListener('rail:workstream-updated', listener)
    }
  },
  getSnapshot: () => ipcRenderer.invoke('rail:get-snapshot'),
  refreshAccounts: () => ipcRenderer.invoke('rail:refresh-accounts'),
  refreshAccountRepos: (login) => ipcRenderer.invoke('rail:refresh-account-repos', login),
  refreshCurrentView: () => ipcRenderer.invoke('rail:refresh-current'),
  syncAccount: (login) => ipcRenderer.invoke('rail:sync-account', login),
  syncPullRequests: (scope) => ipcRenderer.invoke('rail:sync-pull-requests', scope),
  getIssueActivity: (issueId) => ipcRenderer.invoke('rail:get-issue-activity', issueId),
  listTaskIssues: (input) => ipcRenderer.invoke('rail:task-issue-list', input),
  lookupTaskIssue: (input) => ipcRenderer.invoke('rail:task-issue-lookup', input),
  linkTaskIssue: (input) => ipcRenderer.invoke('rail:task-issue-link', input),
  unlinkTaskIssue: (input) => ipcRenderer.invoke('rail:task-issue-unlink', input),
  loadComments: (accountLogin, issueId, trigger) =>
    ipcRenderer.invoke('rail:load-comments', accountLogin, issueId, trigger),
  mergePullRequest: (input) => ipcRenderer.invoke('rail:merge-pr', input),
  markPullRequestReady: (input) => ipcRenderer.invoke('rail:mark-pr-ready', input),
  setAccountEnabled: (login, enabled) =>
    ipcRenderer.invoke('rail:set-account-enabled', login, enabled),
  addPatAccount: (token) => ipcRenderer.invoke('rail:add-pat-account', token),
  getApiUsage: () => ipcRenderer.invoke('rail:get-api-usage'),
  setWindowVisible: (visible) => ipcRenderer.send('rail:window-visible', visible),
  removeAccount: (login) => ipcRenderer.invoke('rail:remove-account', login),
  setTheme: (theme) => ipcRenderer.invoke('rail:set-theme', theme),
  setFontSize: (fontSize) => ipcRenderer.invoke('rail:set-font-size', fontSize),
  openExternal: (url) => ipcRenderer.invoke('rail:open-external', url),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('rail:set-always-on-top', flag),
  toggleCompactWidth: () => ipcRenderer.invoke('rail:toggle-compact-width'),
  onSyncUpdated: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: RailSnapshot): void => cb(snapshot)
    ipcRenderer.on('rail:sync-updated', listener)
    return () => ipcRenderer.removeListener('rail:sync-updated', listener)
  },
  getDockState: () => ipcRenderer.invoke('rail:dock-get-state'),
  listRunningApps: () => ipcRenderer.invoke('rail:dock-list-apps'),
  attachDock: (input) => ipcRenderer.invoke('rail:dock-attach', input),
  detachDock: () => ipcRenderer.invoke('rail:dock-detach'),
  updateDockOptions: (opts) => ipcRenderer.invoke('rail:dock-update-options', opts),
  requestDockAccessibility: () => ipcRenderer.invoke('rail:dock-request-ax'),
  onDockUpdated: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, state: DockState): void => cb(state)
    ipcRenderer.on('rail:dock-updated', listener)
    return () => ipcRenderer.removeListener('rail:dock-updated', listener)
  },
  getDispatchEnvironment: (forceRefresh) =>
    ipcRenderer.invoke('rail:get-dispatch-env', forceRefresh),
  installAgentCli: (input) => ipcRenderer.invoke('rail:install-agent-cli', input),
  pickLocalDirectory: () => ipcRenderer.invoke('rail:pick-local-repo-dir'),
  pickLocalRepoDir: (expectedRepo) => ipcRenderer.invoke('rail:pick-local-repo-dir', expectedRepo),
  setDispatchPreferences: (prefs) => ipcRenderer.invoke('rail:set-dispatch-prefs', prefs),
  dispatchIssue: (input) => ipcRenderer.invoke('rail:dispatch-issue', input),
  listWorktreeStatuses: () => ipcRenderer.invoke('rail:list-worktree-statuses'),
  setWorktreeLock: (input) => ipcRenderer.invoke('rail:set-worktree-lock', input),
  preflightWorktree: (repoNameWithOwner, issueNumber, fetchOrigin) =>
    ipcRenderer.invoke('rail:preflight-worktree', repoNameWithOwner, issueNumber, fetchOrigin),
  removeWorktree: (input) => ipcRenderer.invoke('rail:remove-worktree', input),
  cleanupCompletedWorktrees: () => ipcRenderer.invoke('rail:cleanup-completed-worktrees'),
  onWorktreesAutoCleaned: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, issueNumbers: number[]): void => cb(issueNumbers)
    ipcRenderer.on('rail:worktrees-auto-cleaned', listener)
    return () => ipcRenderer.removeListener('rail:worktrees-auto-cleaned', listener)
  },
  openWorktreePath: (worktreePath, action, terminalApp) =>
    ipcRenderer.invoke('rail:open-worktree-path', worktreePath, action, terminalApp),
  getOsUsername: () => ipcRenderer.invoke('rail:get-os-username'),
  openLocalDirectory: (path) => ipcRenderer.invoke('rail:open-local-directory', path),
  startGhWebLogin: () => ipcRenderer.invoke('rail:gh-web-login'),
  getGhWebLoginStatus: (sessionId) => ipcRenderer.invoke('rail:gh-web-login-status', sessionId),
  cancelGhWebLogin: () => ipcRenderer.invoke('rail:gh-web-login-cancel')
}

contextBridge.exposeInMainWorld('rail', api)
