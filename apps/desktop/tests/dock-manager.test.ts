import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { BrowserWindow } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import type { RailDatabase } from '../src/main/db'
import { MacWindowDockManager } from '../src/main/window-dock'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('node:fs', () => ({ existsSync: () => true }))
vi.mock('electron', () => ({
  app: { getAppPath: () => '.' },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 25, width: 1440, height: 900 } }) },
  systemPreferences: { isTrustedAccessibilityClient: () => false }
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function fixture() {
  vi.useFakeTimers()
  vi.stubGlobal('process', { ...process, platform: 'darwin', resourcesPath: '.' })
  const stdout = new PassThrough()
  const commands: Record<string, unknown>[] = []
  const stdin = new PassThrough()
  stdin.on('data', (line) => commands.push(JSON.parse(line.toString())))
  spawn.mockReturnValue(Object.assign(new EventEmitter(), { stdout, stdin, kill: vi.fn() }))
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => false,
    isVisible: () => true,
    isAlwaysOnTop: () => false,
    getBounds: () => ({ x: 0, y: 25, width: 520, height: 800 }),
    setSize: vi.fn(),
    setBounds: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    hide: vi.fn()
  })
  const db = { getSetting: (_: string, fallback: string) => fallback, setSetting: vi.fn() }
  const changed = vi.fn()
  const manager = new MacWindowDockManager(
    win as unknown as BrowserWindow, db as unknown as RailDatabase, changed
  )
  const bundleId = 'com.anysphere.sand'
  manager.attach({ bundleId, appName: 'Grok Bot' })
  const frame = (overrides = {}) => {
    const state = {
      type: 'state', targetBundleId: bundleId, frontmostBundleId: bundleId,
      targetRunning: true, onStage: true, axTrusted: true, canFitTarget: true,
      window: { x: 0, y: 25, width: 1440, height: 900 }, ...overrides
    }
    stdout.write(JSON.stringify(state) + '\n')
  }
  return { manager, frame, win, changed, fits: () => commands.filter((c) => c.cmd === 'fit_target') }
}

it('ignores stale frames, follows visible geometry and fits once when AX becomes available', () => {
  const { manager, frame, win, changed, fits } = fixture()
  expect(win.setSize).toHaveBeenCalledWith(430, 800, false)
  frame({ targetBundleId: 'example.previous' })
  expect(win.setBounds).not.toHaveBeenCalled()
  frame({ axTrusted: false, canFitTarget: false })
  expect(win.setBounds).toHaveBeenCalledWith({ x: 1010, y: 25, width: 430, height: 900 }, false)
  frame({ canFitTarget: false })
  expect(fits()).toHaveLength(0)
  expect(manager.getState()).toMatchObject({ status: 'docked', axTrusted: true })
  changed.mockClear()
  frame()
  frame({ window: { x: 0, y: 25, width: 1200, height: 800 } })
  expect(fits()).toEqual([{
    cmd: 'fit_target', bundleId: 'com.anysphere.sand', x: 0, y: 25, width: 1004, height: 900
  }])
  expect(changed).not.toHaveBeenCalled()
  manager.detach()
})

it('respects disabled auto-fit and cancels pending hide when auto-hide is disabled', () => {
  const { manager, frame, win, fits } = fixture()
  manager.updateOptions({ autoFitTarget: false })
  frame()
  expect(fits()).toHaveLength(0)
  frame({ onStage: false, window: null })
  manager.updateOptions({ autoHideWithTarget: false })
  vi.advanceTimersByTime(200)
  expect(win.hide).not.toHaveBeenCalled()
  manager.updateOptions({ autoHideWithTarget: true })
  vi.advanceTimersByTime(200)
  expect(win.hide).toHaveBeenCalledOnce()
  manager.detach()
})
