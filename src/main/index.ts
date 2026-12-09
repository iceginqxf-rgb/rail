import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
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
import { RailDatabase } from './db'
import { getGhShimStatus, installGhShim, uninstallGhShim } from './gh-shim'
import { getRailSkillStatus, syncRailSkill, uninstallRailSkill } from './rail-skill'
import { RailSyncEngine } from './sync-engine'
import { MacWindowDockManager } from './window-dock'
import {
  cleanupCompletedWorktrees,
  cleanupIssueWorktree,
  DEFAULT_AUTO_CLEANUP_GRACE_MS,
  detectDispatchEnvironment,
  dispatchIssueToAgent,
  inspectWorktreeStatus,
  installAgentCli,
  launchTerminalTab,
  preflightIssueWorktree,
  setWorktreeLockState,
  validateLocalGitRepo
} from './worktree-dispatch'

let mainWindow: BrowserWindow | null = null
let db: RailDatabase
let syncEngine: RailSyncEngine
let dockManager: MacWindowDockManager | null = null
let autoGcInProgress = false
let lastAutoGcAt = 0
const AUTO_GC_THROTTLE_MS = 60_000

function notifyWorktreesAutoCleaned(numbers: number[]): void {
  if (numbers.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('rail:worktrees-auto-cleaned', numbers)
  }
}

const getResolvedTheme = (): 'light' | 'dark' =>
  nativeTheme.shouldUseDarkColors ? 'dark' : 'light'

const getShellBackground = (): string =>
  getResolvedTheme() === 'dark' ? '#09090B' : '#EDEDF0'

function createWindow(): void {
  const settings = db.getAppSettings(getResolvedTheme())
  const initialWidth = settings.compactMode ? 430 : 1240

  mainWindow = new BrowserWindow({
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

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('focus', () => {
    void syncEngine.syncScheduled({ reason: 'focus' })
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  dockManager?.dispose()
  dockManager = new MacWindowDockManager(mainWindow, db, (dockState: DockState) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('rail:dock-updated', dockState)
    }
  })
}

function registerIpc(): void {
  ipcMain.handle('rail:get-snapshot', () => syncEngine.getSnapshot())

  ipcMain.handle('rail:sync-all', async () => {
    await syncEngine.syncAll()
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:sync-project', async (_e, projectId: string) => {
    await syncEngine.syncProject(projectId)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle(
    'rail:set-active-context',
    (_e, context: ActiveSyncContext, triggerImmediateSync?: boolean) => {
      syncEngine.setActiveContext(context, { triggerImmediateSync })
      return true
    }
  )

  ipcMain.handle('rail:load-comments', async (_e, accountLogin: string, issueId: string) => {
    return await syncEngine.loadIssueComments(accountLogin, issueId)
  })

  ipcMain.handle('rail:merge-pr', async (_e, input: MergePullRequestInput) => {
    const { activity, affectedIssueIds } = await syncEngine.mergePullRequest(input)
    try {
      if (db.getAppSettings().autoCleanupWorktrees) {
        const cleanedNumbers: number[] = []
        for (const targetIssueId of affectedIssueIds) {
          const gc = cleanupCompletedWorktrees(db, { targetIssueId, minAgeMs: 0 })
          cleanedNumbers.push(...gc.removedNumbers)
        }
        if (cleanedNumbers.length > 0) {
          syncEngine.notifyAppearanceChanged()
          notifyWorktreesAutoCleaned(Array.from(new Set(cleanedNumbers)))
        }
      }
    } catch {
      // non-fatal: merge already succeeded
    }
    return { activity, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:mark-pr-ready', async (_e, input: MarkPullRequestReadyInput) => {
    const activity = await syncEngine.markPullRequestReady(input)
    return { activity, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:sync-pull-requests', async (_e, projectId?: string | null) => {
    await syncEngine.syncPullRequests(projectId)
    return syncEngine.getSnapshot()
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

  ipcMain.handle('rail:create-project', async (_e, input: CreateProjectInput) => {
    const result = await syncEngine.createProjectReverse(input)
    return { ...result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:set-account-enabled', async (_e, login: string, enabled: boolean) => {
    db.setAccountEnabled(login, enabled)
    if (enabled) {
      await syncEngine.syncAll()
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

  ipcMain.handle('rail:check-workflow-sync', async (_e, projectId: string) => {
    return await syncEngine.checkProjectWorkflowSync(projectId)
  })

  ipcMain.handle('rail:setup-workflow-sync', async (_e, input: SetupWorkflowSyncInput) => {
    return await syncEngine.setupProjectWorkflowSync(input)
  })

  ipcMain.handle('rail:add-pat-account', async (_e, token: string) => {
    await syncEngine.addPatAccount(token)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:remove-account', (_e, login: string) => {
    db.removeAccount(login)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-sync-interval', (_e, sec: number) => {
    syncEngine.setSyncIntervalSec(sec)
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:set-theme', (_e, theme: ThemePreference) => {
    db.setSetting('theme', theme)
    nativeTheme.themeSource = theme
    mainWindow?.setBackgroundColor(getShellBackground())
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
    mainWindow?.setAlwaysOnTop(flag, 'floating')
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:toggle-compact-width', () => {
    if (!mainWindow) return syncEngine.getSnapshot()
    const currentCompact = db.getAppSettings(getResolvedTheme()).compactMode
    const nextCompact = !currentCompact
    if (!nextCompact && dockManager?.isDocked()) {
      dockManager.detach()
    }
    db.setSetting('compactMode', nextCompact ? 'true' : 'false')
    const [, height] = mainWindow.getSize()
    mainWindow.setSize(nextCompact ? 430 : 1240, height, true)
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

  ipcMain.handle('rail:get-gh-shim-status', () => getGhShimStatus())
  ipcMain.handle('rail:install-gh-shim', () => installGhShim())
  ipcMain.handle('rail:uninstall-gh-shim', () => uninstallGhShim())

  ipcMain.handle('rail:get-skill-status', () => {
    const installedClis = detectDispatchEnvironment()
      .agents.filter((a) => a.installed)
      .map((a) => a.id)
    return getRailSkillStatus({ installedClis })
  })
  ipcMain.handle('rail:sync-skill', () => {
    const installedClis = detectDispatchEnvironment()
      .agents.filter((a) => a.installed)
      .map((a) => a.id)
    return syncRailSkill({ installedClis })
  })
  ipcMain.handle('rail:uninstall-skill', () => {
    const installedClis = detectDispatchEnvironment()
      .agents.filter((a) => a.installed)
      .map((a) => a.id)
    return uninstallRailSkill({ installedClis })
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
    const res = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          properties: ['openDirectory']
        })
      : await dialog.showOpenDialog({
          properties: ['openDirectory']
        })
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true }
    }
    const chosenPath = res.filePaths[0]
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
      if (!validation.valid || !validation.repoRoot) {
        return { snapshot: syncEngine.getSnapshot(), validation }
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
    if (prefs.preferredTerminal !== undefined) {
      db.setSetting(
        'preferredTerminal',
        prefs.preferredTerminal && isDispatchTerminalId(prefs.preferredTerminal)
          ? prefs.preferredTerminal
          : ''
      )
    }
    if (prefs.autoCleanupWorktrees !== undefined) {
      db.setSetting('autoCleanupWorktrees', prefs.autoCleanupWorktrees ? 'true' : 'false')
    }
    syncEngine.notifyAppearanceChanged()
    return syncEngine.getSnapshot()
  })

  ipcMain.handle('rail:dispatch-issue', (_e, input: DispatchIssueInput) => {
    const result = dispatchIssueToAgent(db, input, {
      copyToClipboard: (text) => clipboard.writeText(text)
    })
    syncEngine.notifyAppearanceChanged()
    return { result, snapshot: syncEngine.getSnapshot() }
  })

  ipcMain.handle('rail:list-worktree-statuses', () => {
    return db.listIssueWorktrees().map((rec) => inspectWorktreeStatus(rec))
  })

  ipcMain.handle('rail:set-worktree-lock', (_e, input: WorktreeLockInput) => {
    const record = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber)
    if (!record) {
      throw new Error('Worktree record not found')
    }
    const lockRes = setWorktreeLockState(record, input.locked, input.reason)
    if (!lockRes.ok) {
      throw new Error(lockRes.error || 'Failed to update worktree lock state')
    }
    db.setIssueWorktreeLock(
      input.repoNameWithOwner,
      input.issueNumber,
      lockRes.locked,
      lockRes.lockReason
    )
    const updated = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber) ?? record
    syncEngine.notifyAppearanceChanged()
    return { status: inspectWorktreeStatus(updated), snapshot: syncEngine.getSnapshot() }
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
    const record = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber)
    if (!record) {
      return {
        result: { removed: false, error: 'Worktree record not found' },
        snapshot: syncEngine.getSnapshot()
      }
    }
    const result = cleanupIssueWorktree({
      record,
      force: input.force,
      deleteBranch: input.deleteBranch
    })
    if (result.removed) {
      db.removeIssueWorktree(input.repoNameWithOwner, input.issueNumber)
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
      const preferred = db.getAppSettings().preferredTerminal
      const targetTerm: DispatchTerminalId =
        terminalApp && isDispatchTerminalId(terminalApp)
          ? terminalApp
          : preferred && env.terminals.some((t) => t.id === preferred && t.installed)
            ? preferred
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
}

void app.whenReady().then(async () => {
  const dbPath = join(app.getPath('userData'), 'rail.db')
  db = new RailDatabase(dbPath)
  await db.init()

  const initialTheme = db.getAppSettings().theme
  nativeTheme.themeSource = initialTheme

  syncEngine = new RailSyncEngine(db, getResolvedTheme)
  syncEngine.onSnapshot((snapshot) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('rail:sync-updated', snapshot)
    }
    if (
      !snapshot.syncStatus.syncing &&
      snapshot.settings.autoCleanupWorktrees &&
      snapshot.worktrees.length > 0 &&
      !autoGcInProgress &&
      Date.now() - lastAutoGcAt >= AUTO_GC_THROTTLE_MS
    ) {
      autoGcInProgress = true
      lastAutoGcAt = Date.now()
      setTimeout(() => {
        try {
          const gc = cleanupCompletedWorktrees(db, {
            minAgeMs: DEFAULT_AUTO_CLEANUP_GRACE_MS
          })
          if (gc.removedCount > 0) {
            syncEngine.notifyAppearanceChanged()
            notifyWorktreesAutoCleaned(gc.removedNumbers)
          }
        } catch {
          // non-fatal background GC
        } finally {
          autoGcInProgress = false
        }
      }, 0)
    }
  })

  nativeTheme.on('updated', () => {
    mainWindow?.setBackgroundColor(getShellBackground())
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

  void syncEngine.initAccounts().then(() => syncEngine.syncStartup())
  syncEngine.startBackgroundSync()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    } else {
      dockManager?.handleAppActivate()
    }
  })
})

app.on('before-quit', () => {
  dockManager?.dispose()
  syncEngine?.stopBackgroundSync()
  db?.close()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
