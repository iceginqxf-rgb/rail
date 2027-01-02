import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { isDispatchAgentCliId, isDispatchTerminalId, shellSingleQuote } from '../shared/agent-dispatch'
import { parseIssueReference } from '../shared/issue-reference'
import type {
  AddWorkspaceRepoInput,
  CreateLocalMilestoneInput,
  CreateLocalTaskInput,
  DispatchIssueInput,
  DispatchPreferencesInput,
  DispatchTerminalId,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  InstallAgentCliInput,
  LinkedIssueSummary,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  OneStepCreateWorkspaceInput,
  PullRequestSyncScope,
  RemoveWorktreeInput,
  SetTaskParentInput,
  TaskIssueLinkInput,
  TaskIssueListInput,
  TaskIssueLookupInput,
  TaskIssueUnlinkInput,
  ThemePreference,
  UpdateLocalTaskInput,
  WorkspaceIdentityPatch,
  WorktreeLockInput
} from '../shared/types'
import type { IssueReadTrigger } from '../shared/sync-policy'
import { resolveHostsDir, settingsHandlers, workerTools } from './settings-ipc'
import { HostPluginManager } from './host-plugins'
import { WorkstreamBridge } from './workstream-bridge'
import { WorkspaceManager } from './workspace-manager'
import { RailDatabase } from './db'
import { buildGhWebLoginTerminalCommand, readGhWebLoginStatus } from './gh-auth'
import { mergePullRequestAndCleanup, RailSyncEngine } from './sync-engine'
import { withApiUsage } from './api-usage'
import { MacWindowDockManager } from './window-dock'
import { applyWindowBackgroundColor, getLiveWindow } from './window-lifecycle'
import {
  cleanupCompletedWorktrees,
  detectDispatchEnvironment,
  dispatchIssueFromDesktop,
  inspectWorktreeStatus,
  removeRecordedIssueWorktree,
  installAgentCli,
  launchTerminalTab,
  resolveAgentBinary,
  preflightIssueWorktree,
  setRecordedWorktreeLock,
  validateLocalGitRepo
} from './worktree-dispatch'

let mainWindow: BrowserWindow | null = null
let db: RailDatabase
let workspaceManager: WorkspaceManager
let workstream: WorkstreamBridge
let syncEngine: RailSyncEngine
let dockManager: MacWindowDockManager | null = null

const ghWebLoginSessions = new Map<string, {
  dir: string
  statusFile: string
  createdAt: number
}>()

function cleanupGhWebLoginSession(sessionId: string): void {
  const session = ghWebLoginSessions.get(sessionId)
  if (!session) return
  ghWebLoginSessions.delete(sessionId)
  try {
    rmSync(session.dir, { recursive: true, force: true })
  } catch {
    // Best effort cleanup only.
  }
}

function pruneGhWebLoginSessions(): void {
  const cutoff = Date.now() - 15 * 60_000
  for (const [sessionId, session] of ghWebLoginSessions) {
    if (session.createdAt < cutoff) cleanupGhWebLoginSession(sessionId)
  }
}

// Rail is often docked beside another app, so being visible counts, not having focus.
let pageVisible = true
let screenLocked = false

function setScreenLocked(locked: boolean): void {
  screenLocked = locked
  syncEngine.setWindowVisible(pageVisible && !screenLocked)
}

function notifyWorktreesAutoCleaned(numbers: number[]): void {
  const win = getLiveWindow(mainWindow)
  if (numbers.length > 0 && win) {
    win.webContents.send('rail:worktrees-auto-cleaned', numbers)
  }
}

async function lookupTaskIssueReference(input: TaskIssueLookupInput): Promise<LinkedIssueSummary> {
  if (!input || typeof input !== 'object' || typeof input.workspaceRoot !== 'string' ||
      typeof input.reference !== 'string') {
    throw new Error('Invalid Issue lookup request')
  }
  const workspace = workspaceManager.getWorkspace(input.workspaceRoot)
  if (!workspace) throw new Error('Workspace not found')
  const parsed = parseIssueReference(input.reference, workspace.githubRepos)
  return await syncEngine.lookupGitHubIssue(parsed.owner, parsed.repo, parsed.number, workspace.root)
}

const getResolvedTheme = (): 'light' | 'dark' =>
  nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

const getShellBackground = (): string =>
  getResolvedTheme() === 'dark' ? '#09090B' : '#EDEDF0'

function createWindow(): void {
  const settings = db.getAppSettings(getResolvedTheme())
  const initialWidth = settings.compactMode ? 430 : 1240

  const win = new BrowserWindow({
    width: initialWidth,
    height: 820,
    minWidth: 340,
    minHeight: 500,
    show: false,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 12 },
    backgroundColor: getShellBackground(),
    alwaysOnTop: settings.alwaysOnTop,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })
  mainWindow = win

  win.on('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
    }
  })

  win.on('focus', () => {
    void syncEngine.refreshCurrentView('focus')
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  dockManager?.dispose()
  const currentDockManager = new MacWindowDockManager(win, db, (dockState: DockState) => {
    if (!win.isDestroyed()) {
      win.webContents.send('rail:dock-updated', dockState)
    }
  })
  dockManager = currentDockManager

  win.on('closed', () => {
    if (mainWindow === win) {
      workstream.watchProject(null)
      mainWindow = null
    }
    if (dockManager === currentDockManager) {
      dockManager = null
    }
  })
}

function registerIpc(): void {
  const hostsDir = resolveHostsDir(app.getAppPath(), __dirname, app.isPackaged)
  const tools = workerTools(app.getPath('userData'))
  const handlers = settingsHandlers(() => new HostPluginManager({
    hostsDir,
    nodeBinaryPath: resolveAgentBinary('node') ?? undefined,
    claudeBinaryPath: resolveAgentBinary('claude') ?? undefined
  }), tools.callTool)

  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args) => {
      const contents = getLiveWindow(mainWindow)?.webContents
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame ||
        args.length !== handler.length) throw new Error('Invalid settings request')
      return handler(args[0])
    })
  }

  ipcMain.handle('rail:workstream-call-tool', (_e, root, name, args, workstreamId) =>
    workstream.callTool(root, name, args, workstreamId))
  ipcMain.handle('rail:workstream-brief', (_e, root, workstreamId) =>
    workstream.getProjectBrief(root, workstreamId))
  ipcMain.handle('rail:workstream-local-data', (_e, root, workstreamId) => {
    if (typeof root !== 'string' || !root.trim()) throw new Error('Invalid workspace path')
    if (workstreamId !== undefined && workstreamId !== null && typeof workstreamId !== 'string') {
      throw new Error('Invalid workstream ID')
    }
    return workstream.getLocalProject(root, typeof workstreamId === 'string' ? workstreamId : undefined)
  })
  ipcMain.handle('rail:local-milestone-create', (_e, input: CreateLocalMilestoneInput) =>
    workstream.createLocalMilestone(input))
  ipcMain.handle('rail:local-task-create', (_e, input: CreateLocalTaskInput) =>
    workstream.createLocalTask(input))
  ipcMain.handle('rail:local-task-update', (_e, input: UpdateLocalTaskInput) =>
    workstream.updateLocalTask(input))
  ipcMain.handle('rail:local-task-parent', (_e, input: SetTaskParentInput) =>
    workstream.setTaskParent(input))
  ipcMain.handle('rail:workstream-inbox', () => workstream.getGlobalInbox())
  ipcMain.handle('rail:workstream-watch', (_e, root, workstreamId) =>
    workstream.watchProject(root, workstreamId))
  ipcMain.handle('rail:workstream-open', async (_e, root, file, workstreamId) => {
    const target = workstream.resolveLocalPath(root, file, workstreamId)
    return (await shell.openPath(target)) === ''
  })

  ipcMain.handle('rail:workspace-list', () => workstream.listWorkspaces())
  ipcMain.handle('rail:workspace-inspect', (_e, target: string) => workspaceManager.inspectWorkspace(target))
  ipcMain.handle('rail:workspace-create-one-step', (_e, input: OneStepCreateWorkspaceInput) => {
    const result = workspaceManager.createWorkspaceOneStep(input)
    workstream.syncWorkspaceLayout(result.workspace.root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return result
  })
  ipcMain.handle('rail:workspace-adopt', (_e, root: string, ids: string[]) => {
    const workspaces = workspaceManager.adoptWorkstreams(root, ids)
    workstream.syncWorkspaceLayout(root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return workspaces
  })
  ipcMain.handle('rail:workspace-remove-workstream', (_e, root: string, workstreamId: string) => {
    const workspaces = workspaceManager.removeWorkstream(root, workstreamId)
    workstream.syncWorkspaceLayout(root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return workspaces
  })
  ipcMain.handle('rail:workspace-rename', (_e, root: string, name: string) => {
    const workspaces = workspaceManager.renameWorkspace(root, name)
    workstream.syncWorkspaceLayout(root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return workspaces
  })
  ipcMain.handle('rail:workspace-rename-workstream', (_e, root: string, workstreamId: string, name: string) => {
    const workspaces = workspaceManager.renameWorkstream(root, workstreamId, name)
    workstream.syncWorkspaceLayout(root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return workspaces
  })
  ipcMain.handle('rail:workspace-set-identity', (_e, root: string, patch: WorkspaceIdentityPatch) => {
    const workspaces = workspaceManager.setWorkspaceIdentity(root, patch)
    workstream.syncWorkspaceLayout(root)
    return workspaces
  })
  ipcMain.handle('rail:workspace-set-workstream-identity', (_e, root: string, workstreamId: string, patch: { icon?: string; color?: string }) => {
    const workspaces = workspaceManager.setWorkstreamIdentity(root, workstreamId, patch)
    workstream.syncWorkspaceLayout(root)
    return workspaces
  })
  ipcMain.handle('rail:workspace-add-repo', (_e, root: string, input: AddWorkspaceRepoInput) => {
    const workspaces = workspaceManager.addWorkspaceRepo(root, input)
    workstream.syncWorkspaceLayout(root)
    return workspaces
  })
  ipcMain.handle('rail:workspace-remove-repo', (_e, root: string, target: string) => {
    const workspaces = workspaceManager.removeWorkspaceRepo(root, target)
    workstream.syncWorkspaceLayout(root)
    return workspaces
  })
  ipcMain.handle('rail:workspace-remove', (_e, root: string) => workspaceManager.removeWorkspace(root))
  ipcMain.handle('rail:workspace-relocate', (_e, root: string, replacement: string) => {
    const result = workspaceManager.relocateWorkspace(root, replacement)
    workstream.syncWorkspaceLayout(result.root)
    workstream.listWorkspaces()
    syncEngine.notifyAppearanceChanged()
    return result
  })
  ipcMain.handle('rail:workspace-relocation-candidates', (_e, root: string) =>
    workspaceManager.relocationCandidates(root))

  ipcMain.handle('rail:get-snapshot', () => syncEngine.getSnapshot())

  ipcMain.handle('rail:task-issue-list', (_e, input: TaskIssueListInput) => {
    if (!input || typeof input !== 'object' || typeof input.workspaceRoot !== 'string') {
      throw new Error('Invalid Issue list request')
    }
    return workstream.listTaskIssueRows(input.workspaceRoot, input.workstreamId)
  })
  ipcMain.handle('rail:task-issue-lookup', async (_e, input: TaskIssueLookupInput) =>
    await lookupTaskIssueReference(input)
  )
  ipcMain.handle('rail:task-issue-link', async (_e, input: TaskIssueLinkInput) => {
    if (!input || typeof input !== 'object' || typeof input.taskId !== 'string') {
      throw new Error('Invalid Issue link request')
    }
    const taskExists = workstream
      .listTaskIssueRows(input.workspaceRoot, input.workstreamId)
      .some((task) => task.id === input.taskId)
    if (!taskExists) throw new Error('Task not found')
    const issue = await lookupTaskIssueReference(input)
    const task = workstream.linkTaskIssue(
      input.workspaceRoot,
      input.workstreamId,
      input.taskId,
      { owner: issue.owner, repo: issue.repo, number: issue.number, url: issue.url }
    )
    return { task, issue }
  })
  ipcMain.handle('rail:task-issue-unlink', (_e, input: TaskIssueUnlinkInput) => {
    if (!input || typeof input !== 'object' || typeof input.taskId !== 'string') {
      throw new Error('Invalid Issue unlink request')
    }
    return { task: workstream.unlinkTaskIssue(input.workspaceRoot, input.workstreamId, input.taskId) }
  })

  ipcMain.handle('rail:refresh-current', async () => {
    const result = await syncEngine.refreshCurrentView('manual')
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:sync-account', async (_e, login: string) => {
    const result = await syncEngine.syncAccount(login)
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:get-issue-activity', (_e, issueId: string) =>
    syncEngine.getIssueActivity(issueId)
  )

  ipcMain.handle(
    'rail:load-comments',
    async (_e, accountLogin: string, issueId: string, trigger?: IssueReadTrigger) =>
      syncEngine.loadIssueComments(accountLogin, issueId, trigger)
  )

  ipcMain.handle('rail:merge-pr', async (_e, input: MergePullRequestInput) => {
    const { activity, cleanedNumbers } = await mergePullRequestAndCleanup(syncEngine, db, input)
    if (cleanedNumbers.length > 0) {
      syncEngine.notifyAppearanceChanged()
      notifyWorktreesAutoCleaned(cleanedNumbers)
    }
    return { activity, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:mark-pr-ready', async (_e, input: MarkPullRequestReadyInput) => {
    const activity = await syncEngine.markPullRequestReady(input)
    return { activity, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:sync-pull-requests', async (_e, scope?: PullRequestSyncScope) => {
    const result = await syncEngine.syncPullRequests(scope ?? {})
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:refresh-accounts', async () => {
    await withApiUsage({ source: 'manual' }, () => syncEngine.scanConfiguredAccounts())
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:refresh-account-repos', async (_e, login: string) => {
    await syncEngine.refreshAccountRepos(login)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-account-enabled', async (_e, login: string, enabled: boolean) => {
    db.setAccountEnabled(login, enabled)
    if (enabled) await syncEngine.syncAccount(login)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:add-pat-account', async (_e, token: string) => {
    await syncEngine.addPatAccount(token)
    return syncEngine.getSnapshot()
  })

  ipcMain.on('rail:window-visible', (_e, visible: boolean) => {
    pageVisible = Boolean(visible)
    syncEngine.setWindowVisible(pageVisible && !screenLocked)
  })

  ipcMain.handle('rail:get-api-usage', async () => await syncEngine.getApiUsage())

  ipcMain.handle('rail:remove-account', (_e, login: string) => {
    db.removeAccount(login)
    syncEngine.forgetAccount(login)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-theme', (_e, theme: ThemePreference) => {
    db.setSetting('theme', theme)
    nativeTheme.themeSource = theme
    applyWindowBackgroundColor(mainWindow, getShellBackground())
    syncEngine.notifyAppearanceChanged()
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-font-size', (_e, fontSize: FontSizePreference) => {
    db.setSetting('fontSize', fontSize)
    syncEngine.notifyAppearanceChanged()
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:open-external', async (_e, url: string) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      await shell.openExternal(url)
    }
  })

  ipcMain.handle('rail:set-always-on-top', (_e, flag: boolean) => {
    db.setSetting('alwaysOnTop', flag ? 'true' : 'false')
    getLiveWindow(mainWindow)?.setAlwaysOnTop(flag, 'floating')
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:toggle-compact-width', () => {
    const win = getLiveWindow(mainWindow)
    if (!win) return syncEngine.getSnapshot()
    const currentCompact = db.getAppSettings(getResolvedTheme()).compactMode
    const nextCompact = !currentCompact
    if (!nextCompact && dockManager?.isDocked()) {
      dockManager.detach()
    }
    db.setSetting('compactMode', nextCompact ? 'true' : 'false')
    const [, height] = win.getSize()
    win.setSize(nextCompact ? 430 : 1240, height, true)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:dock-get-state', () => dockManager?.getState() ?? null)
  ipcMain.handle('rail:dock-list-apps', async () => {
    if (!dockManager) return { axTrusted: false, apps: [] }
    return await dockManager.listRunningApps()
  })
  ipcMain.handle('rail:dock-attach', (_e, input: DockAttachInput) => {
    return dockManager?.attach(input) ?? null
  })
  ipcMain.handle('rail:dock-detach', () => {
    return dockManager?.detach() ?? null
  })
  ipcMain.handle('rail:dock-update-options', (_e, opts: DockOptionsInput) => {
    return dockManager?.updateOptions(opts) ?? null
  })
  ipcMain.handle('rail:dock-request-ax', () => {
    return dockManager?.requestAccessibility() ?? null
  })

  // M5.3 Settings: browser auth launches `gh auth login --web` in Terminal.
  ipcMain.handle('rail:gh-web-login', () => {
    const ghPath = resolveAgentBinary('gh')
    if (!ghPath) return { started: false, error: 'gh CLI not found' }
    let dir: string | null = null
    try {
      const env = detectDispatchEnvironment()
      const targetTerminal: DispatchTerminalId =
        env.terminals.find((tm) => tm.id === 'terminal' && tm.installed)?.id ??
        env.terminals.find((tm) => tm.installed)?.id ??
        'terminal'
      pruneGhWebLoginSessions()
      dir = mkdtempSync(join(tmpdir(), 'rail-gh-login-'))
      const statusFile = join(dir, 'status')
      const sessionId = randomUUID()
      launchTerminalTab({
        terminalApp: targetTerminal,
        worktreePath: app.getPath('home'),
        command: buildGhWebLoginTerminalCommand(ghPath, statusFile),
        tabTitle: 'Rail GitHub Login'
      })
      ghWebLoginSessions.set(sessionId, { dir, statusFile, createdAt: Date.now() })
      return { started: true, sessionId }
    } catch (err) {
      if (dir) rmSync(dir, { recursive: true, force: true })
      return { started: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('rail:gh-web-login-status', async (_e, sessionId: unknown) => {
    if (typeof sessionId !== 'string') return { status: 'failed', error: 'Invalid login session' }
    const session = ghWebLoginSessions.get(sessionId)
    if (!session) return { status: 'failed', error: 'Login session not found' }
    if (Date.now() - session.createdAt > 15 * 60_000) {
      cleanupGhWebLoginSession(sessionId)
      return { status: 'failed', error: 'Login session timed out' }
    }
    const status = await readGhWebLoginStatus(session.statusFile)
    if (status.status !== 'pending') cleanupGhWebLoginSession(sessionId)
    return status
  })

  ipcMain.handle('rail:gh-web-login-cancel', () => {
    for (const session of ghWebLoginSessions.values()) {
      try {
        writeFileSync(session.statusFile, 'cancelled')
      } catch {
        // Session cleanup will retry on the next status poll.
      }
    }
  })

  // ---- Issue Worktree & Coding Agent TUI Dispatch ----
  ipcMain.handle('rail:get-dispatch-env', (_e, forceRefresh?: boolean) =>
    detectDispatchEnvironment({ forceRefresh: Boolean(forceRefresh) })
  )

  ipcMain.handle('rail:install-agent-cli', (_e, input: InstallAgentCliInput) => {
    try {
      if (!input || !isDispatchAgentCliId(input.agentCli)) {
        return {
          ok: false,
          launcherPath: '',
          command: '',
          error: 'Unsupported Agent CLI'
        }
      }
      const env = detectDispatchEnvironment()
      const requestedTerminal = isDispatchTerminalId(input.terminalApp)
        ? input.terminalApp
        : 'terminal'
      const isRequestedInstalled = env.terminals.some(
        (tm) => tm.id === requestedTerminal && tm.installed
      )
      const targetTerminal: DispatchTerminalId = isRequestedInstalled
        ? requestedTerminal
        : (env.terminals.find((tm) => tm.installed)?.id ?? 'terminal')
      return installAgentCli({
        agentCli: input.agentCli,
        terminalApp: targetTerminal
      })
    } catch (err) {
      return {
        ok: false,
        launcherPath: '',
        command: '',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  })

  ipcMain.handle('rail:pick-local-repo-dir', async (_e, expectedRepo?: string) => {
    const win = getLiveWindow(mainWindow)
    const res = win
      ? await dialog.showOpenDialog(win, {
          properties: ['openDirectory']
        })
      : await dialog.showOpenDialog({
          properties: ['openDirectory']
        })
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true }
    }
    const chosenPath = res.filePaths[0]
    if (!expectedRepo) return { canceled: false, path: chosenPath }
    const validation = validateLocalGitRepo(chosenPath, expectedRepo)
    return {
      canceled: false,
      path: validation.repoRoot ?? chosenPath,
      validation
    }
  })

  ipcMain.handle(
    'rail:set-repo-local-path',
    (_e, repoNameWithOwner: string, localPath: string | null) => {
      if (!localPath || !localPath.trim()) {
        db.setRepoLocalPath(repoNameWithOwner, null)
        syncEngine.notifyAppearanceChanged()
        return { snapshot: syncEngine.getSnapshot() }
      }
      const validation = validateLocalGitRepo(localPath, repoNameWithOwner)
      if (!validation.valid || !validation.repoRoot || validation.remoteMatches === false) {
        return {
          snapshot: syncEngine.getSnapshot(),
          validation: {
            ...validation,
            valid: false,
            repoRoot: null,
            error: validation.error ??
              (validation.valid && validation.remoteMatches === false ? 'Repository does not match' : undefined)
          }
        }
      }
      db.setRepoLocalPath(repoNameWithOwner, validation.repoRoot)
      syncEngine.notifyAppearanceChanged()
      return { snapshot: syncEngine.getSnapshot(), validation }
    }
  )

  ipcMain.handle('rail:set-dispatch-prefs', (_e, prefs: DispatchPreferencesInput) => {
    if (prefs.preferredAgentCli !== undefined) {
      db.setSetting(
        'preferredAgentCli',
        prefs.preferredAgentCli && isDispatchAgentCliId(prefs.preferredAgentCli)
          ? prefs.preferredAgentCli
          : ''
      )
    }
    syncEngine.notifyAppearanceChanged()
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:dispatch-issue', (_e, input: DispatchIssueInput) => {
    try {
      const result = dispatchIssueFromDesktop(db, input, {
        copyToClipboard: (text) => clipboard.writeText(text)
      })
      return { result, snapshot: syncEngine.getSnapshot() }
    } finally {
      syncEngine.notifyAppearanceChanged()
    }
  })

  ipcMain.handle('rail:list-worktree-statuses', () => {
    return db.listIssueWorktrees().map((rec) => inspectWorktreeStatus(rec))
  })

  ipcMain.handle('rail:set-worktree-lock', (_e, input: WorktreeLockInput) => {
    try {
      const record = setRecordedWorktreeLock(db, input)
      return { status: inspectWorktreeStatus(record), snapshot: syncEngine.getSnapshot() }
    } finally {
      syncEngine.notifyAppearanceChanged()
    }
  })

  ipcMain.handle(
    'rail:preflight-worktree',
    (_e, repoNameWithOwner: string, issueNumber: number, fetchOrigin?: boolean) => {
      return preflightIssueWorktree(db, repoNameWithOwner, issueNumber, {
        fetchOrigin: Boolean(fetchOrigin)
      })
    }
  )

  ipcMain.handle('rail:remove-worktree', (_e, input: RemoveWorktreeInput) => {
    const result = removeRecordedIssueWorktree(db, input)
    if (result.removed) {
      syncEngine.notifyAppearanceChanged()
    }
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:cleanup-completed-worktrees', () => {
    const result = cleanupCompletedWorktrees(db, { minAgeMs: 0 })
    if (result.removedCount > 0) {
      syncEngine.notifyAppearanceChanged()
    }
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle(
    'rail:open-worktree-path',
    (_e, worktreePath: string, action: 'finder' | 'terminal', terminalApp?: DispatchTerminalId) => {
      if (!worktreePath || !existsSync(worktreePath)) {
        return false
      }
      if (action === 'finder') {
        shell.showItemInFolder(worktreePath)
        return true
      }
      const env = detectDispatchEnvironment()
      const targetTerm: DispatchTerminalId =
        terminalApp && isDispatchTerminalId(terminalApp)
          ? terminalApp
          : (env.terminals.find((t) => t.installed)?.id ?? 'terminal')
      launchTerminalTab({
        terminalApp: targetTerm,
        worktreePath,
        command: `cd ${shellSingleQuote(worktreePath)} && exec "\${SHELL:-/bin/zsh}" -l`,
        tabTitle: 'Rail Worktree'
      })
      return true
    }
  )

  // Local desktop views
  ipcMain.handle('rail:get-os-username', () => {
    try {
      return userInfo().username
    } catch {
      return ''
    }
  })

  ipcMain.handle('rail:open-local-directory', async (_e, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath.trim()) return false
    try {
      if (!statSync(targetPath).isDirectory()) return false
    } catch {
      return false
    }
    const error = await shell.openPath(targetPath)
    return error === ''
  })
}

void app.whenReady().then(async () => {
  const dbPath = join(app.getPath('userData'), 'rail-v2.db')
  db = new RailDatabase(dbPath)
  await db.init()
  workspaceManager = new WorkspaceManager(db)
  workstream = new WorkstreamBridge(db, (event) => {
    getLiveWindow(mainWindow)?.webContents.send('rail:workstream-updated', event)
  }, workspaceManager)

  const initialTheme = db.getAppSettings().theme
  nativeTheme.themeSource = initialTheme

  syncEngine = new RailSyncEngine(db, getResolvedTheme, workspaceManager)
  syncEngine.onSnapshot((snapshot) => {
    const win = getLiveWindow(mainWindow)
    if (win) {
      win.webContents.send('rail:sync-updated', snapshot)
    }
  })

  nativeTheme.on('updated', () => {
    applyWindowBackgroundColor(mainWindow, getShellBackground())
    syncEngine.notifyAppearanceChanged()
  })

  if (process.platform === 'darwin' && !app.isPackaged) {
    const dockIconPath = join(app.getAppPath(), 'resources/icon.png')
    if (existsSync(dockIconPath)) {
      app.dock?.setIcon(dockIconPath)
    }
  }

  registerIpc()
  createWindow()

  void syncEngine.start()
  syncEngine.startBackgroundSync()
  powerMonitor.on('lock-screen', () => setScreenLocked(true))
  powerMonitor.on('unlock-screen', () => setScreenLocked(false))

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    } else {
      dockManager?.handleAppActivate()
    }
  })
})

app.on('before-quit', () => {
  workstream?.dispose()
  dockManager?.dispose()
  syncEngine?.stopBackgroundSync()
  db?.close()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
