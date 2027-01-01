import { contextBridge, ipcRenderer } from 'electron'
import type {
  AccountApiUsage,
  ActiveSyncContext,
  BatchCleanupWorktreesResult,
  CreateIssueInput,
  CreateProjectInput,
  ProjectResult,
  RepositoryProjects,
  RepoSummary,
  DispatchEnvironment,
  DispatchIssueInput,
  DispatchIssueResult,
  DispatchPreferencesInput,
  DispatchTerminalId,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  GhShimStatus,
  InstallAgentCliInput,
  InstallAgentCliResult,
  IssueActivityPayload,
  LocalCandidateScanInput,
  LocalRepoValidation,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  ProjectWorkflowSyncStatus,
  RailComment,
  RailIssue,
  RailSkillStatus,
  RailSnapshot,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  RunningAppsResponse,
  SetupWorkflowSyncInput,
  SyncRefreshResult,
  ThemePreference,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput,
  WorkstreamApi,
  WorkstreamUpdate,
  WorktreeLockInput,
  WorktreePreflightResult,
  WorktreeRuntimeStatus
} from '../shared/types'
import { settingsApi, type HostPluginsApi, type WorkerClisApi } from '../shared/settings-api'
import type { IssueReadTrigger } from '../shared/sync-policy'

export interface RailApi {
  platform: string
  projectAccounts(): Promise<RailSnapshot>
  projectRepositories(login: string): Promise<RepoSummary[]>
  projectOptions(login: string, root: string, repo: string): Promise<RepositoryProjects>
  hostPlugins: HostPluginsApi
  workerClis: WorkerClisApi
  workstream: WorkstreamApi
  getSnapshot: () => Promise<RailSnapshot>
  refreshCurrentView: () => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  syncAccount: (login: string) => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  syncProject: (projectId: string) => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  setActiveContext: (context: ActiveSyncContext, triggerImmediateSync?: boolean) => Promise<boolean>
  getIssueActivity: (issueId: string) => Promise<IssueActivityPayload>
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
  syncPullRequests: (
    projectId?: string | null
  ) => Promise<{ result: SyncRefreshResult; snapshot: RailSnapshot }>
  updateStatus: (input: UpdateIssueStatusInput) => Promise<RailSnapshot>
  updatePriority: (input: UpdateIssuePriorityInput) => Promise<RailSnapshot>
  updateAssignees: (input: UpdateIssueAssigneesInput) => Promise<RailSnapshot>
  updateIssueContent: (input: UpdateIssueContentInput) => Promise<RailSnapshot>
  createIssue: (input: CreateIssueInput) => Promise<{ issue: RailIssue; snapshot: RailSnapshot }>
  addComment: (
    accountLogin: string,
    issueId: string,
    body: string
  ) => Promise<{ comment: RailComment; snapshot: RailSnapshot }>
  createProject: (
    input: CreateProjectInput
  ) => Promise<ProjectResult & { snapshot: RailSnapshot }>
  setAccountEnabled: (login: string, enabled: boolean) => Promise<RailSnapshot>
  setAccountTemplate: (login: string, projectId: string | null) => Promise<RailSnapshot>
  setProjectDefaultRepo: (
    projectId: string,
    repoId: string | null,
    repoName: string | null
  ) => Promise<RailSnapshot>
  checkProjectWorkflowSync: (
    projectId: string,
    force?: boolean
  ) => Promise<ProjectWorkflowSyncStatus>
  setupProjectWorkflowSync: (input: SetupWorkflowSyncInput) => Promise<ProjectWorkflowSyncStatus>
  addPatAccount: (token: string) => Promise<RailSnapshot>
  getApiUsage: () => Promise<AccountApiUsage[]>
  resolveStuckWrite: (id: number, action: 'retry' | 'discard') => Promise<RailSnapshot>
  setWindowVisible: (visible: boolean) => void
  removeAccount: (login: string) => Promise<RailSnapshot>
  setTheme: (theme: ThemePreference) => Promise<RailSnapshot>
  setFontSize: (fontSize: FontSizePreference) => Promise<RailSnapshot>
  toggleFavorite: (projectId: string) => Promise<RailSnapshot>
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
  getGhShimStatus: () => Promise<GhShimStatus>
  installGhShim: () => Promise<GhShimStatus>
  uninstallGhShim: () => Promise<GhShimStatus>
  getRailSkillStatus: () => Promise<RailSkillStatus>
  syncRailSkill: () => Promise<RailSkillStatus>
  uninstallRailSkill: () => Promise<RailSkillStatus>
  getDispatchEnvironment: (forceRefresh?: boolean) => Promise<DispatchEnvironment>
  installAgentCli: (input: InstallAgentCliInput) => Promise<InstallAgentCliResult>
  pickLocalRepoDir: (
    expectedRepo?: string
  ) => Promise<{ canceled: boolean; path?: string; validation?: LocalRepoValidation }>
  setRepoLocalPath: (
    repoNameWithOwner: string,
    localPath: string | null
  ) => Promise<{ snapshot: RailSnapshot; validation?: LocalRepoValidation }>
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
  // M5.4 Views
  getOsUsername: () => Promise<string>
  getProjectIcons: () => Promise<Record<string, string>>
  setProjectIcon: (projectKey: string, iconId: string) => Promise<Record<string, string>>
  scanLocalCandidates: (input: LocalCandidateScanInput) => Promise<string[]>
  openLocalDirectory: (path: string) => Promise<boolean>
}

const api: RailApi = {
  platform: process.platform,
  projectAccounts: () => ipcRenderer.invoke('rail:project-accounts'),
  projectRepositories: login => ipcRenderer.invoke('rail:project-repositories', login),
  projectOptions: (login, root, repo) => ipcRenderer.invoke('rail:project-options', login, root, repo),
  ...settingsApi((channel, ...args) => ipcRenderer.invoke(channel, ...args)),
  workstream: {
    inspectDirectory: path => ipcRenderer.invoke('rail:inspect-directory', path),
    createPrivate: (path, title, description) => ipcRenderer.invoke('rail:create-private', path, title, description),
    recoveries: () => ipcRenderer.invoke('rail:recoveries'),
    repair: (path, replacement, repo) => ipcRenderer.invoke('rail:repair', path, replacement, repo),
    relocate: (input) => ipcRenderer.invoke('rail:relocate-workspace', input),
    callTool: (root, name, args, boardId) => ipcRenderer.invoke('rail:workstream-call-tool', root, name, args, boardId),
    getProjectBrief: (root, boardId) => ipcRenderer.invoke('rail:workstream-brief', root, boardId),
    getGlobalInbox: () => ipcRenderer.invoke('rail:workstream-inbox'),
    listLocalProjects: () => ipcRenderer.invoke('rail:workstream-list'),
    addLocalProject: (root, name) => ipcRenderer.invoke('rail:workstream-add', root, name),
    removeLocalProject: (root) => ipcRenderer.invoke('rail:workstream-remove', root),
    watchProject: (root, boardId) => ipcRenderer.invoke('rail:workstream-watch', root, boardId),
    openLocalPath: (root, file, boardId) => ipcRenderer.invoke('rail:workstream-open', root, file, boardId),
    onUpdated: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, update: WorkstreamUpdate) => callback(update)
      ipcRenderer.on('rail:workstream-updated', listener)
      return () => ipcRenderer.removeListener('rail:workstream-updated', listener)
    }
  },
  getSnapshot: () => ipcRenderer.invoke('rail:get-snapshot'),
  refreshCurrentView: () => ipcRenderer.invoke('rail:refresh-current'),
  syncAccount: (login) => ipcRenderer.invoke('rail:sync-account', login),
  syncProject: (projectId) => ipcRenderer.invoke('rail:sync-project', projectId),
  setActiveContext: (context, triggerImmediateSync) =>
    ipcRenderer.invoke('rail:set-active-context', context, triggerImmediateSync),
  getIssueActivity: (issueId) => ipcRenderer.invoke('rail:get-issue-activity', issueId),
  loadComments: (accountLogin, issueId, trigger) =>
    ipcRenderer.invoke('rail:load-comments', accountLogin, issueId, trigger),
  mergePullRequest: (input) => ipcRenderer.invoke('rail:merge-pr', input),
  markPullRequestReady: (input) => ipcRenderer.invoke('rail:mark-pr-ready', input),
  syncPullRequests: (projectId) => ipcRenderer.invoke('rail:sync-pull-requests', projectId),
  updateStatus: (input) => ipcRenderer.invoke('rail:update-status', input),
  updatePriority: (input) => ipcRenderer.invoke('rail:update-priority', input),
  updateAssignees: (input) => ipcRenderer.invoke('rail:update-assignees', input),
  updateIssueContent: (input) => ipcRenderer.invoke('rail:update-issue-content', input),
  createIssue: (input) => ipcRenderer.invoke('rail:create-issue', input),
  addComment: (accountLogin, issueId, body) =>
    ipcRenderer.invoke('rail:add-comment', accountLogin, issueId, body),
  createProject: (input) => ipcRenderer.invoke('rail:create-project', input),
  setAccountEnabled: (login, enabled) =>
    ipcRenderer.invoke('rail:set-account-enabled', login, enabled),
  setAccountTemplate: (login, projectId) =>
    ipcRenderer.invoke('rail:set-account-template', login, projectId),
  setProjectDefaultRepo: (projectId, repoId, repoName) =>
    ipcRenderer.invoke('rail:set-project-default-repo', projectId, repoId, repoName),
  checkProjectWorkflowSync: (projectId, force) =>
    ipcRenderer.invoke('rail:check-workflow-sync', projectId, force),
  setupProjectWorkflowSync: (input) => ipcRenderer.invoke('rail:setup-workflow-sync', input),
  addPatAccount: (token) => ipcRenderer.invoke('rail:add-pat-account', token),
  getApiUsage: () => ipcRenderer.invoke('rail:get-api-usage'),
  resolveStuckWrite: (id, action) => ipcRenderer.invoke('rail:resolve-stuck-write', id, action),
  setWindowVisible: (visible) => ipcRenderer.send('rail:window-visible', visible),
  removeAccount: (login) => ipcRenderer.invoke('rail:remove-account', login),
  setTheme: (theme) => ipcRenderer.invoke('rail:set-theme', theme),
  setFontSize: (fontSize) => ipcRenderer.invoke('rail:set-font-size', fontSize),
  toggleFavorite: (projectId) => ipcRenderer.invoke('rail:toggle-favorite', projectId),
  openExternal: (url) => ipcRenderer.invoke('rail:open-external', url),
  setAlwaysOnTop: (flag) => ipcRenderer.invoke('rail:set-always-on-top', flag),
  toggleCompactWidth: () => ipcRenderer.invoke('rail:toggle-compact-width'),
  onSyncUpdated: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: RailSnapshot): void => {
      cb(snapshot)
    }
    ipcRenderer.on('rail:sync-updated', listener)
    return () => {
      ipcRenderer.removeListener('rail:sync-updated', listener)
    }
  },
  getDockState: () => ipcRenderer.invoke('rail:dock-get-state'),
  listRunningApps: () => ipcRenderer.invoke('rail:dock-list-apps'),
  attachDock: (input) => ipcRenderer.invoke('rail:dock-attach', input),
  detachDock: () => ipcRenderer.invoke('rail:dock-detach'),
  updateDockOptions: (opts) => ipcRenderer.invoke('rail:dock-update-options', opts),
  requestDockAccessibility: () => ipcRenderer.invoke('rail:dock-request-ax'),
  onDockUpdated: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, state: DockState): void => {
      cb(state)
    }
    ipcRenderer.on('rail:dock-updated', listener)
    return () => {
      ipcRenderer.removeListener('rail:dock-updated', listener)
    }
  },
  getGhShimStatus: () => ipcRenderer.invoke('rail:get-gh-shim-status'),
  installGhShim: () => ipcRenderer.invoke('rail:install-gh-shim'),
  uninstallGhShim: () => ipcRenderer.invoke('rail:uninstall-gh-shim'),
  getRailSkillStatus: () => ipcRenderer.invoke('rail:get-skill-status'),
  syncRailSkill: () => ipcRenderer.invoke('rail:sync-skill'),
  uninstallRailSkill: () => ipcRenderer.invoke('rail:uninstall-skill'),
  getDispatchEnvironment: (forceRefresh) =>
    ipcRenderer.invoke('rail:get-dispatch-env', forceRefresh),
  installAgentCli: (input) => ipcRenderer.invoke('rail:install-agent-cli', input),
  pickLocalRepoDir: (expectedRepo) => ipcRenderer.invoke('rail:pick-local-repo-dir', expectedRepo),
  setRepoLocalPath: (repoNameWithOwner, localPath) =>
    ipcRenderer.invoke('rail:set-repo-local-path', repoNameWithOwner, localPath),
  setDispatchPreferences: (prefs) => ipcRenderer.invoke('rail:set-dispatch-prefs', prefs),
  dispatchIssue: (input) => ipcRenderer.invoke('rail:dispatch-issue', input),
  listWorktreeStatuses: () => ipcRenderer.invoke('rail:list-worktree-statuses'),
  setWorktreeLock: (input) => ipcRenderer.invoke('rail:set-worktree-lock', input),
  preflightWorktree: (repoNameWithOwner, issueNumber, fetchOrigin) =>
    ipcRenderer.invoke('rail:preflight-worktree', repoNameWithOwner, issueNumber, fetchOrigin),
  removeWorktree: (input) => ipcRenderer.invoke('rail:remove-worktree', input),
  cleanupCompletedWorktrees: () => ipcRenderer.invoke('rail:cleanup-completed-worktrees'),
  onWorktreesAutoCleaned: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, issueNumbers: number[]): void => {
      cb(issueNumbers)
    }
    ipcRenderer.on('rail:worktrees-auto-cleaned', listener)
    return () => {
      ipcRenderer.removeListener('rail:worktrees-auto-cleaned', listener)
    }
  },
  openWorktreePath: (worktreePath, action, terminalApp) =>
    ipcRenderer.invoke('rail:open-worktree-path', worktreePath, action, terminalApp),
  // M5.4 Views
  getOsUsername: () => ipcRenderer.invoke('rail:get-os-username'),
  getProjectIcons: () => ipcRenderer.invoke('rail:get-project-icons'),
  setProjectIcon: (projectKey, iconId) =>
    ipcRenderer.invoke('rail:set-project-icon', projectKey, iconId),
  scanLocalCandidates: (input) => ipcRenderer.invoke('rail:scan-local-candidates', input),
  openLocalDirectory: (path) => ipcRenderer.invoke('rail:open-local-directory', path)
}

contextBridge.exposeInMainWorld('rail', api)
