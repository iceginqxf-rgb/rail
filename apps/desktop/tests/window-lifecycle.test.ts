import { describe, expect, it, vi } from 'vitest'
import { applyWindowBackgroundColor, getLiveWindow } from '../src/main/window-lifecycle'

describe('window-lifecycle', () => {
  describe('getLiveWindow', () => {
    it('returns null for null, undefined, or destroyed windows', () => {
      expect(getLiveWindow(null)).toBeNull()
      expect(getLiveWindow(undefined)).toBeNull()
      expect(getLiveWindow({ isDestroyed: () => true })).toBeNull()
    })

    it('returns the window instance when it is not destroyed', () => {
      const win = { isDestroyed: () => false, id: 1 }
      expect(getLiveWindow(win)).toBe(win)
    })
  })

  describe('applyWindowBackgroundColor', () => {
    it('sets background color and returns true for a live window', () => {
      const setBackgroundColor = vi.fn()
      const win = {
        isDestroyed: () => false,
        setBackgroundColor
      }

      expect(applyWindowBackgroundColor(win, '#09090B')).toBe(true)
      expect(setBackgroundColor).toHaveBeenCalledTimes(1)
      expect(setBackgroundColor).toHaveBeenCalledWith('#09090B')
    })

    it('returns false and does not throw for null, undefined, or a destroyed window', () => {
      expect(applyWindowBackgroundColor(null, '#09090B')).toBe(false)
      expect(applyWindowBackgroundColor(undefined, '#09090B')).toBe(false)

      const destroyedWin = {
        isDestroyed: () => true,
        setBackgroundColor: () => {
          throw new TypeError('Object has been destroyed')
        }
      }

      expect(() => applyWindowBackgroundColor(destroyedWin, '#EDEDF0')).not.toThrow()
      expect(applyWindowBackgroundColor(destroyedWin, '#EDEDF0')).toBe(false)
    })
  })
})
