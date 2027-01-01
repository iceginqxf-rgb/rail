import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, powerMonitor, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { isDispatchAgentCliId, isDispatchTerminalId, shellSingleQuote } from '../shared/agent-dispatch'
import type {
  ActiveSyncContext,
  CreateIssueInput,
  CreateProjectInput,
  DispatchIssueInput,
  DispatchPreferencesInput,
  DispatchTerminalId,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  InstallAgentCliInput,
  LocalBoard,
  LocalCandidateScanInput,
  LocalRelocationInput,
  MarkPullRequestReadyInput,
  MergePullRequestInput,
  RemoveWorktreeInput,
  SetupWorkflowSyncInput,
  ThemePreference,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput,
  WorktreeLockInput
} from '../shared/types'
import type { IssueReadTrigger } from '../shared/sync-policy'
import { resolveHostsDir, settingsHandlers, workerTools } from './settings-ipc'
import { HostPluginManager } from './host-plugins'
import { inspectDirectory, recoveryCandidates } from './local-projects'
import { migrateStoredProjectIcon } from './project-icons'
import { isProjectIconId, parseProjectIcons } from '../shared/project-views'
import { resolveLanguage, translate } from '../renderer/src/i18n/core'
import { WorkstreamBridge } from './workstream-bridge'
import { RailDatabase } from './db'
import { buildGhWebLoginTerminalCommand, readGhWebLoginStatus } from './gh-auth'
import { mergePullRequestAndCleanup, RailSyncEngine } from './sync-engine'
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

  ipcMain.handle('rail:workstream-call-tool', (_e, root, name, args, boardId) => workstream.callTool(root, name, args, boardId))
  ipcMain.handle('rail:workstream-brief', (_e, root, boardId) => workstream.getProjectBrief(root, boardId))
  ipcMain.handle('rail:workstream-inbox', () => workstream.getGlobalInbox())
  ipcMain.handle('rail:inspect-directory', (_e, path) => inspectDirectory(path))
  ipcMain.handle('rail:create-private', (_e, path, title, description) => workstream.createPrivate(path, title, description))
  ipcMain.handle('rail:recoveries', () => workstream.recoveries())
  ipcMain.handle('rail:repair', async (_e, path, replacement, repo) => {
    await workstream.repair(path, replacement, repo)
    return syncEngine.getSnapshot()
  })
  ipcMain.handle('rail:relocate-workspace', async (_e, raw: LocalRelocationInput) => {
    const input = raw && typeof raw === 'object' ? raw : { replacement: '' }
    const root = await workstream.relocate(input)
    const oldPath = typeof input.currentPath === 'string' ? input.currentPath.trim() : ''
    if (oldPath && oldPath !== root) migrateStoredProjectIcon(db, oldPath, root)
    syncEngine.notifyAppearanceChanged()
    return { root, snapshot: syncEngine.getSnapshot() }
  })
  ipcMain.handle('rail:workstream-list', () => workstream.listLocalProjects())
  ipcMain.handle('rail:workstream-add', (_e, root, name) => workstream.addLocalProject(root, name))
  ipcMain.handle('rail:workstream-remove', (_e, root) => workstream.removeLocalProject(root))
  ipcMain.handle('rail:workstream-watch', (_e, root, boardId) => workstream.watchProject(root, boardId))
  ipcMain.handle('rail:workstream-open', async (_e, root, file, boardId) => {
    const path = workstream.resolveLocalPath(root, file, boardId)
    return (await shell.openPath(path)) === ''
  })

  ipcMain.handle('rail:get-snapshot', () => syncEngine.getSnapshot())

  ipcMain.handle('rail:refresh-current', async () => {
    const result = await syncEngine.refreshCurrentView('manual')
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:sync-account', async (_e, login: string) => {
    const result = await syncEngine.syncAccount(login)
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:sync-project', async (_e, projectId: string) => {
    const result = await syncEngine.syncProject(projectId, { force: true })
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle(
    'rail:set-active-context',
    (_e, context: ActiveSyncContext, triggerImmediateSync?: boolean) => {
      syncEngine.setActiveContext(context, { triggerImmediateSync })
      return true
    }
  )

  ipcMain.handle('rail:get-issue-activity', (_e, issueId: string) =>
    syncEngine.getIssueActivity(issueId)
  )

  ipcMain.handle(
    'rail:load-comments',
    async (_e, accountLogin: string, issueId: string, trigger?: IssueReadTrigger) => {
      return await syncEngine.loadIssueComments(accountLogin, issueId, trigger)
    }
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

  ipcMain.handle('rail:sync-pull-requests', async (_e, projectId?: string | null) => {
    const result = await syncEngine.syncPullRequests(projectId)
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:update-status', (_e, input: UpdateIssueStatusInput) => {
    syncEngine.updateIssueStatus(input)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:update-priority', (_e, input: UpdateIssuePriorityInput) => {
    syncEngine.updateIssuePriority(input)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:update-assignees', (_e, input: UpdateIssueAssigneesInput) => {
    syncEngine.updateIssueAssignees(input)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:update-issue-content', (_e, input: UpdateIssueContentInput) => {
    syncEngine.updateIssueContent(input)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:create-issue', (_e, input: CreateIssueInput) => {
    const created = syncEngine.createIssue(input)
    return { issue: created, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:add-comment', (_e, accountLogin: string, issueId: string, body: string) => {
    const comment = syncEngine.addComment(accountLogin, issueId, body)
    return { comment, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:project-accounts', async () => {
    await syncEngine.scanConfiguredAccounts()
    return syncEngine.getSnapshot()
  })
  ipcMain.handle('rail:project-repositories', (_e, login: string) => syncEngine.projectRepositories(login))
  ipcMain.handle('rail:project-options', async (_e, login: string, path: string, repo: string) => {
    await inspectDirectory(path)
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Invalid repository')
    return syncEngine.projectOptions(login, repo)
  })
  ipcMain.handle('rail:create-project', async (_e, input: CreateProjectInput) => {
    const { root } = await inspectDirectory(input.workspaceRoot)
    const result = await syncEngine.createProjectReverse({ ...input, workspaceRoot: root })
    workstream.listLocalProjects()
    return { ...result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:set-account-enabled', async (_e, login: string, enabled: boolean) => {
    db.setAccountEnabled(login, enabled)
    if (enabled) {
      await syncEngine.syncAccountCatalog(login)
    }
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-account-template', (_e, login: string, projectId: string | null) => {
    db.setAccountTemplateProject(login, projectId)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle(
    'rail:set-project-default-repo',
    (_e, projectId: string, repoId: string | null, repoName: string | null) => {
      db.setProjectDefaultRepo(projectId, repoId, repoName)
      return syncEngine.getSnapshot()
    }
  )

  ipcMain.handle('rail:check-workflow-sync', async (_e, projectId: string, force?: boolean) => {
    return await syncEngine.checkProjectWorkflowSync(projectId, { force })
  })

  ipcMain.handle('rail:setup-workflow-sync', async (_e, input: SetupWorkflowSyncInput) => {
    return await syncEngine.setupProjectWorkflowSync(input)
  })

  ipcMain.handle('rail:add-pat-account', async (_e, token: string) => {
    await syncEngine.addPatAccount(token)
    return syncEngine.getSnapshot()
  })

  ipcMain.on('rail:window-visible', (_e, visible: boolean) => {
    pageVisible = Boolean(visible)
    syncEngine.setWindowVisible(pageVisible && !screenLocked)
  })

  ipcMain.handle(
    'rail:resolve-stuck-write',
    async (_e, id: number, action: 'retry' | 'discard') => {
      if (action === 'discard') await syncEngine.discardWrite(id)
      else await syncEngine.retryWrite(id)
      return syncEngine.getSnapshot()
    }
  )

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

  ipcMain.handle('rail:toggle-favorite', (_e, projectId: string) => {
    db.toggleFavoriteProject(projectId)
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
        workstream.refreshProjects()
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
      workstream.refreshProjects()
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

  // M5.4 Views
  ipcMain.handle('rail:get-os-username', () => {
    try {
      return userInfo().username
    } catch {
      return ''
    }
  })

  ipcMain.handle('rail:get-project-icons', () =>
    parseProjectIcons(db.getSetting('projectIcons', ''))
  )

  ipcMain.handle('rail:set-project-icon', (_e, projectKey: string, iconId: string) => {
    if (typeof projectKey !== 'string' || !projectKey.trim() || projectKey.length > 1024) {
      throw new Error('Invalid project key')
    }
    if (!isProjectIconId(iconId)) throw new Error('Invalid project icon')
    const next = { ...parseProjectIcons(db.getSetting('projectIcons', '')), [projectKey]: iconId }
    db.setSetting('projectIcons', JSON.stringify(next))
    return next
  })

  ipcMain.handle('rail:scan-local-candidates', async (_e, raw: LocalCandidateScanInput) => {
    const input = raw && typeof raw === 'object' ? raw : {}
    const repo = typeof input.repo === 'string' ? input.repo.trim().toLowerCase() : ''
    const currentPath = typeof input.currentPath === 'string' ? input.currentPath.trim() : ''
    const name = typeof input.name === 'string' && input.name.trim()
      ? input.name.trim()
      : basename(currentPath || repo.split('/')[1] || 'project')
    const fallbackPath = currentPath || join(homedir(), basename(repo || name))
    const boardId = typeof input.boardId === 'string' ? input.boardId.trim() : ''
    const boardOwner = typeof input.boardOwner === 'string' ? input.boardOwner.trim() : ''
    const boardNumber = typeof input.boardNumber === 'number' &&
      Number.isSafeInteger(input.boardNumber) && input.boardNumber > 0
      ? input.boardNumber
      : 0
    const expectedBoard: LocalBoard | undefined = repo && (boardId || boardNumber || boardOwner)
      ? {
          id: boardId,
          number: boardNumber,
          ...(boardOwner ? { owner: boardOwner } : {}),
          repo
        }
      : undefined
    const known = Array.from(new Set([
      ...workstream.registeredWorkspaceRoots(),
      ...Object.values(db.listRepoLocalPaths()),
      ...db.listLocalWorkstreamProjects().map(project => project.workspaceRoot)
    ]))
    try {
      const candidates = await recoveryCandidates(
        { path: fallbackPath, name, ...(repo ? { repo } : {}) },
        known,
        homedir(),
        expectedBoard
      )
      return candidates.filter(path => path !== currentPath).slice(0, 8)
    } catch {
      return []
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
  workstream = new WorkstreamBridge(db, (event) => {
    getLiveWindow(mainWindow)?.webContents.send('rail:workstream-updated', event)
  }, undefined, (owner, logins) => {
    const lang = resolveLanguage('system', app.getLocale())
    const choice = dialog.showMessageBoxSync({
      message: translate(lang, 'workspace.chooseAccount', { owner }),
      buttons: [...logins, translate(lang, 'common.cancel')], cancelId: logins.length
    })
    return logins[choice]
  })

  const initialTheme = db.getAppSettings().theme
  nativeTheme.themeSource = initialTheme

  syncEngine = new RailSyncEngine(db, getResolvedTheme)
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
