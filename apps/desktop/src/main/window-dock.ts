import { app, type BrowserWindow, screen, shell, systemPreferences } from 'electron'
import { type ChildProcessByStdio, execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { computeDockedBounds, dockWidth, type DockRect, isDraggedAway } from '../shared/dock-geometry'
import type {
  DockAttachInput,
  DockOptionsInput,
  DockSide,
  DockState,
  DockTargetStatus,
  RunningAppsResponse
} from '../shared/types'
import type { RailDatabase } from './db'

interface DaemonWindowRect {
  x: number
  y: number
  width: number
  height: number
}

interface DaemonStateMessage {
  type: 'state'
  canFitTarget: boolean
  targetBundleId?: string
  axTrusted: boolean
  targetRunning: boolean
  targetHidden: boolean
  onStage: boolean
  frontmostBundleId: string | null
  frontmostPid: number | null
  window: DaemonWindowRect | null
}

function resolveDockHelperPath(): string | null {
  if (process.platform !== 'darwin') return null
  const candidates = [
    join(app.getAppPath(), 'resources/bin/rail-window-dock'),
    join(process.resourcesPath, 'app/resources/bin/rail-window-dock'),
    join(process.cwd(), 'resources/bin/rail-window-dock')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function rectsClose(a: DockRect | null, b: DockRect | null, tolerance = 1): boolean {
  if (!a || !b) return false
  return (
    Math.abs(a.x - b.x) <= tolerance &&
    Math.abs(a.y - b.y) <= tolerance &&
    Math.abs(a.width - b.width) <= tolerance &&
    Math.abs(a.height - b.height) <= tolerance
  )
}

export class MacWindowDockManager {
  private win: BrowserWindow
  private db: RailDatabase
  private onStateChange: (state: DockState) => void
  private helperPath: string | null
  private daemon: ChildProcessByStdio<Writable, Readable, null> | null = null
  private stdoutBuffer = ''

  private enabled = false
  private axTrusted = false
  private targetBundleId: string | null = null
  private targetAppName: string | null = null
  private side: DockSide
  private autoFitTarget: boolean
  private autoHideWithTarget: boolean
  private dockWidth: number
  private status: DockTargetStatus = 'detached'

  private pendingInitialFit = false
  private lastDaemonState: DaemonStateMessage | null = null
  private expectedBounds: DockRect | null = null
  private isProgrammaticMove = false
  private programmaticTimer: ReturnType<typeof setTimeout> | null = null
  private manualMoveTimer: ReturnType<typeof setTimeout> | null = null
  private hideTimer: ReturnType<typeof setTimeout> | null = null
  private unfloatTimer: ReturnType<typeof setTimeout> | null = null

  constructor(win: BrowserWindow, db: RailDatabase, onStateChange: (state: DockState) => void) {
    this.win = win
    this.db = db
    this.onStateChange = onStateChange
    this.helperPath = resolveDockHelperPath()

    const savedSide = db.getSetting('dockSide', 'right')
    this.side = savedSide === 'left' ? 'left' : 'right'
    this.autoFitTarget = db.getSetting('dockAutoFitTarget', 'true') !== 'false'
    this.autoHideWithTarget = db.getSetting('dockAutoHideWithTarget', 'true') !== 'false'
    this.dockWidth = dockWidth(Number(db.getSetting('dockWidth', '')))
    this.axTrusted = this.checkAxTrusted()

    this.bindWindowEvents()
  }

  private checkAxTrusted(helperReported = false): boolean {
    if (process.platform !== 'darwin') return false
    let electronTrusted = false
    try {
      electronTrusted = systemPreferences.isTrustedAccessibilityClient(false)
    } catch {
      electronTrusted = false
    }
    return electronTrusted || helperReported
  }

  private bindWindowEvents(): void {
    this.win.on('focus', () => {
      if (this.win.isDestroyed()) return
      const nextTrusted = this.checkAxTrusted(this.lastDaemonState?.axTrusted)
      if (nextTrusted !== this.axTrusted) {
        this.axTrusted = nextTrusted
        this.emitState()
      }
    })
    this.win.on('resize', () => {
      if (this.win.isDestroyed() || !this.enabled || this.isProgrammaticMove) return
      const bounds = this.win.getBounds()
      const nextWidth = dockWidth(bounds.width)
      if (Math.abs(nextWidth - this.dockWidth) >= 2) {
        this.dockWidth = nextWidth
        this.db.setSetting('dockWidth', String(nextWidth))
        this.emitState()
        if (this.lastDaemonState) {
          this.applyDaemonState(this.lastDaemonState)
        }
      }
    })

    this.win.on('move', () => {
      if (this.win.isDestroyed() || !this.enabled || this.isProgrammaticMove) return
      if (this.manualMoveTimer) clearTimeout(this.manualMoveTimer)
      this.manualMoveTimer = setTimeout(() => {
        this.manualMoveTimer = null
        if (
          this.win.isDestroyed() ||
          !this.enabled ||
          this.isProgrammaticMove ||
          this.status !== 'docked' ||
          !this.expectedBounds
        ) {
          return
        }
        const actual = this.win.getBounds()
        if (isDraggedAway(actual, this.expectedBounds, 85)) {
          this.detach()
        }
      }, 260)
    })

    this.win.on('closed', () => {
      this.dispose()
    })
  }

  getState(): DockState {
    return {
      supported: Boolean(this.helperPath),
      enabled: this.enabled,
      axTrusted: this.axTrusted,
      targetBundleId: this.targetBundleId,
      targetAppName: this.targetAppName,
      side: this.side,
      autoFitTarget: this.autoFitTarget,
      autoHideWithTarget: this.autoHideWithTarget,
      dockWidth: this.dockWidth,
      status: this.status
    }
  }

  isDocked(): boolean {
    return this.enabled
  }

  private emitState(): void {
    this.onStateChange(this.getState())
  }

  async listRunningApps(): Promise<RunningAppsResponse> {
    if (!this.helperPath) {
      return { axTrusted: false, apps: [] }
    }

    return await new Promise((resolve) => {
      execFile(
        this.helperPath!,
        ['--list-apps', '--exclude-pid', String(process.pid)],
        { timeout: 4000, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err || !stdout) {
            this.axTrusted = this.checkAxTrusted(this.axTrusted)
            resolve({ axTrusted: this.axTrusted, apps: [] })
            return
          }
          try {
            const parsed = JSON.parse(stdout) as RunningAppsResponse
            this.axTrusted = this.checkAxTrusted(Boolean(parsed.axTrusted))
            this.emitState()
            resolve({
              axTrusted: this.axTrusted,
              apps: Array.isArray(parsed.apps) ? parsed.apps : []
            })
          } catch {
            this.axTrusted = this.checkAxTrusted(this.axTrusted)
            resolve({ axTrusted: this.axTrusted, apps: [] })
          }
        }
      )
    })
  }

  attach(input: DockAttachInput): DockState {
    if (!this.helperPath || this.win.isDestroyed()) {
      return this.getState()
    }

    if (input.side) {
      this.side = input.side
      this.db.setSetting('dockSide', this.side)
    }
    if (typeof input.autoFitTarget === 'boolean') {
      this.autoFitTarget = input.autoFitTarget
      this.db.setSetting('dockAutoFitTarget', String(this.autoFitTarget))
    }
    if (typeof input.autoHideWithTarget === 'boolean') {
      this.autoHideWithTarget = input.autoHideWithTarget
      this.db.setSetting('dockAutoHideWithTarget', String(this.autoHideWithTarget))
    }

    this.clearTimers()
    this.enabled = true
    this.targetBundleId = input.bundleId
    this.targetAppName = input.appName
    this.status = 'waiting_target'
    this.pendingInitialFit = true
    this.expectedBounds = null
    this.lastDaemonState = null
    this.axTrusted = this.checkAxTrusted(false)

    const currentBounds = this.win.getBounds()
    this.db.setSetting('compactMode', 'true')
    if (currentBounds.width !== this.dockWidth) {
      this.beginProgrammaticMove()
      this.win.setSize(this.dockWidth, currentBounds.height, false)
    }

    this.ensureDaemon()
    this.sendDaemonCommand({
      cmd: 'activate_target',
      bundleId: input.bundleId
    })
    this.sendDaemonCommand({
      cmd: 'watch',
      bundleId: input.bundleId,
      railPid: process.pid
    })

    this.emitState()
    return this.getState()
  }

  updateOptions(opts: DockOptionsInput): DockState {
    const prevSide = this.side
    const prevAutoFit = this.autoFitTarget

    if (opts.side) {
      this.side = opts.side
      this.db.setSetting('dockSide', this.side)
    }
    if (typeof opts.autoFitTarget === 'boolean') {
      this.autoFitTarget = opts.autoFitTarget
      this.db.setSetting('dockAutoFitTarget', String(this.autoFitTarget))
    }
    if (typeof opts.autoHideWithTarget === 'boolean') {
      this.autoHideWithTarget = opts.autoHideWithTarget
      this.db.setSetting('dockAutoHideWithTarget', String(this.autoHideWithTarget))
    }

    if (this.enabled) {
      if (this.side !== prevSide || (!prevAutoFit && this.autoFitTarget)) {
        this.pendingInitialFit = true
      }
      if (!this.autoHideWithTarget && !this.win.isDestroyed() && !this.win.isVisible()) {
        this.win.showInactive()
      }
      if (this.lastDaemonState) {
        this.applyDaemonState(this.lastDaemonState)
      }
    }

    this.emitState()
    return this.getState()
  }

  detach(): DockState {
    this.clearTimers()
    const wasEnabled = this.enabled
    this.enabled = false
    this.targetBundleId = null
    this.targetAppName = null
    this.status = 'detached'
    this.pendingInitialFit = false
    this.expectedBounds = null
    this.lastDaemonState = null

    this.sendDaemonCommand({ cmd: 'unwatch' })
    this.killDaemon()

    if (wasEnabled && !this.win.isDestroyed()) {
      const savedAlwaysOnTop = this.db.getSetting('alwaysOnTop', 'false') === 'true'
      this.win.setAlwaysOnTop(savedAlwaysOnTop, 'floating')
      if (!this.win.isVisible()) {
        this.win.show()
      }
    }

    this.emitState()
    return this.getState()
  }

  requestAccessibility(): DockState {
    if (process.platform !== 'darwin') return this.getState()
    let trusted = false
    try {
      trusted = systemPreferences.isTrustedAccessibilityClient(true)
    } catch {
      trusted = false
    }
    this.axTrusted = this.checkAxTrusted(trusted)
    this.emitState()
    if (!this.axTrusted) {
      void shell.openExternal(
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
      )
    }
    return this.getState()
  }

  handleAppActivate(): void {
    if (!this.enabled || this.win.isDestroyed()) return
    this.clearHideTimer()
    if (!this.win.isVisible()) {
      this.win.show()
    }
  }

  dispose(): void {
    this.clearTimers()
    this.enabled = false
    this.killDaemon()
  }

  private ensureDaemon(): void {
    if (this.daemon || !this.helperPath) return
    this.stdoutBuffer = ''
    const child = spawn(this.helperPath, ['--daemon'], {
      stdio: ['pipe', 'pipe', 'ignore']
    })
    this.daemon = child

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (this.daemon !== child) return
      this.stdoutBuffer += chunk
      let newlineIdx = this.stdoutBuffer.indexOf('\n')
      while (newlineIdx !== -1) {
        const line = this.stdoutBuffer.slice(0, newlineIdx).trim()
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIdx + 1)
        if (line) {
          try {
            const msg = JSON.parse(line) as DaemonStateMessage
            if (msg.type === 'state') {
              this.applyDaemonState(msg)
            }
          } catch {
            // ignore malformed lines
          }
        }
        newlineIdx = this.stdoutBuffer.indexOf('\n')
      }
    })

    child.on('exit', () => {
      if (this.daemon === child) {
        this.daemon = null
      }
    })
  }

  private killDaemon(): void {
    if (!this.daemon) return
    const child = this.daemon
    this.daemon = null
    try {
      child.stdin.end()
    } catch {
      // ignore
    }
    try {
      child.kill('SIGTERM')
    } catch {
      // ignore
    }
  }

  private sendDaemonCommand(payload: Record<string, unknown>): void {
    if (!this.daemon || this.daemon.killed || !this.daemon.stdin.writable) return
    try {
      this.daemon.stdin.write(JSON.stringify(payload) + '\n')
    } catch {
      // ignore write errors during teardown
    }
  }

  private beginProgrammaticMove(): void {
    this.isProgrammaticMove = true
    if (this.programmaticTimer) clearTimeout(this.programmaticTimer)
    this.programmaticTimer = setTimeout(() => {
      this.programmaticTimer = null
      this.isProgrammaticMove = false
    }, 150)
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
  }

  private clearUnfloatTimer(): void {
    if (this.unfloatTimer) {
      clearTimeout(this.unfloatTimer)
      this.unfloatTimer = null
    }
  }

  private clearTimers(): void {
    this.isProgrammaticMove = false
    this.clearHideTimer()
    this.clearUnfloatTimer()
    if (this.programmaticTimer) {
      clearTimeout(this.programmaticTimer)
      this.programmaticTimer = null
    }
    if (this.manualMoveTimer) {
      clearTimeout(this.manualMoveTimer)
      this.manualMoveTimer = null
    }
  }

  private applyDaemonState(msg: DaemonStateMessage): void {
    // Ignore startup and in-flight frames from a previously selected host.
    if (this.win.isDestroyed() || !this.enabled || msg.targetBundleId !== this.targetBundleId) return
    this.lastDaemonState = msg
    const previousTrust = this.axTrusted
    this.axTrusted = this.checkAxTrusted(msg.axTrusted)

    const railIsFront =
      msg.frontmostPid === process.pid ||
      msg.frontmostBundleId === 'app.rail.desktop' ||
      this.win.isFocused()
    const targetIsFront = msg.frontmostBundleId === this.targetBundleId

    if (!msg.targetRunning) {
      this.clearHideTimer()
      this.clearUnfloatTimer()
      this.status = 'waiting_target'
      this.pendingInitialFit = true
      this.expectedBounds = null
      const savedAlwaysOnTop = this.db.getSetting('alwaysOnTop', 'false') === 'true'
      this.win.setAlwaysOnTop(savedAlwaysOnTop, 'floating')
      this.emitState()
      return
    }

    if (msg.targetHidden || !msg.onStage || !msg.window) {
      if (!this.autoHideWithTarget || railIsFront) this.clearHideTimer()
      this.clearUnfloatTimer()
      this.status = 'target_hidden'
      if (this.autoHideWithTarget && !railIsFront) {
        if (!this.hideTimer) {
          this.hideTimer = setTimeout(() => {
            this.hideTimer = null
            if (
              this.win.isDestroyed() ||
              !this.enabled ||
              this.win.isFocused() ||
              this.lastDaemonState?.onStage
            ) {
              return
            }
            this.win.setAlwaysOnTop(false)
            this.win.hide()
          }, 150)
        }
      }
      this.emitState()
      return
    }

    // Target is visible on stage
    this.clearHideTimer()

    const display = screen.getDisplayMatching(msg.window)
    const { railBounds, fittedTargetBounds } = computeDockedBounds({
      target: msg.window,
      workArea: display.workArea,
      railWidth: this.dockWidth,
      side: this.side
    })

    if (this.pendingInitialFit && msg.axTrusted && msg.canFitTarget) {
      this.pendingInitialFit = false
      if (this.autoFitTarget && fittedTargetBounds) {
        this.sendDaemonCommand({
          cmd: 'fit_target',
          bundleId: this.targetBundleId,
          ...fittedTargetBounds
        })
      }
    }

    this.expectedBounds = railBounds
    const currentBounds = this.win.getBounds()
    if (!rectsClose(currentBounds, railBounds, 1)) {
      this.beginProgrammaticMove()
      this.win.setBounds(railBounds, false)
    }

    if (targetIsFront || railIsFront) {
      this.clearUnfloatTimer()
      if (!this.win.isAlwaysOnTop()) {
        this.win.setAlwaysOnTop(true, 'floating')
      }
      if (!this.win.isVisible()) {
        this.win.showInactive()
      }
    } else if (!this.unfloatTimer) {
      this.unfloatTimer = setTimeout(() => {
        this.unfloatTimer = null
        if (this.win.isDestroyed() || !this.enabled || this.win.isFocused()) return
        const latest = this.lastDaemonState
        if (latest?.frontmostBundleId === this.targetBundleId) return
        const savedAlwaysOnTop = this.db.getSetting('alwaysOnTop', 'false') === 'true'
        this.win.setAlwaysOnTop(savedAlwaysOnTop, 'floating')
      }, 150)
    }

    // Geometry is native-only. Avoid re-rendering the workspace on each motion frame.
    if (this.status !== 'docked' || this.axTrusted !== previousTrust) {
      this.status = 'docked'
      this.emitState()
    }
  }
}
