export interface DestroyableWindow {
  isDestroyed(): boolean
}

export interface BackgroundColorWindow extends DestroyableWindow {
  setBackgroundColor(color: string): void
}

/**
 * Returns the window when it exists and has not been destroyed.
 */
export function getLiveWindow<T extends DestroyableWindow>(
  win: T | null | undefined
): T | null {
  if (!win || win.isDestroyed()) {
    return null
  }
  return win
}

/**
 * Updates the window background color only if the window is still alive.
 */
export function applyWindowBackgroundColor(
  win: BackgroundColorWindow | null | undefined,
  color: string
): boolean {
  const live = getLiveWindow(win)
  if (!live) {
    return false
  }
  live.setBackgroundColor(color)
  return true
}
