import { app, BrowserWindow, ipcMain, nativeTheme, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ActiveSyncContext,
  CreateIssueInput,
  CreateProjectInput,
  DockAttachInput,
  DockOptionsInput,
  DockState,
  FontSizePreference,
  MergePullRequestInput,
  SetupWorkflowSyncInput,
  ThemePreference,
  UpdateIssueAssigneesInput,
  UpdateIssueContentInput,
  UpdateIssuePriorityInput,
  UpdateIssueStatusInput
} from '../shared/types'
import { RailDatabase } from './db'
import { getGhShimStatus, installGhShim, uninstallGhShim } from './gh-shim'
import { RailSyncEngine } from './sync-engine'
import { MacWindowDockManager } from './window-dock'

let mainWindow: BrowserWindow | null = null
let db: RailDatabase
let syncEngine: RailSyncEngine
let dockManager: MacWindowDockManager | null = null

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
    return await syncEngine.mergePullRequest(input)
  })

  ipcMain.handle(
    'rail:mark-pr-ready',
    async (_e, accountLogin: string, issueId: string, pullRequestId: string) => {
      return await syncEngine.markPullRequestReady(accountLogin, issueId, pullRequestId)
    }
  )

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
