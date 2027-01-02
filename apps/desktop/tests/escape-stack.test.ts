import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  escapeLayerCount,
  handleEscapeKeyEvent,
  hasActiveModalLayer,
  isEscapeKeyEvent,
  pushEscapeLayer,
  resetEscapeLayersForTests
} from '../src/shared/escape-stack'

describe('desktop Escape top-of-stack manager', () => {
  beforeEach(() => resetEscapeLayersForTests())

  it('closes only the topmost registered layer and keeps lower layers alive', () => {
    const lower = vi.fn()
    const upper = vi.fn()
    const removeLower = pushEscapeLayer(lower)
    const removeUpper = pushEscapeLayer(upper)

    expect(escapeLayerCount()).toBe(2)
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(upper).toHaveBeenCalledTimes(1)
    expect(lower).not.toHaveBeenCalled()

    removeUpper()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(lower).toHaveBeenCalledTimes(1)
    removeLower()
    removeLower()
    expect(escapeLayerCount()).toBe(0)
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(false)
  })

  it('marks modal layers and reports when any modal layer is active', () => {
    const closePopover = vi.fn()
    const removePopover = pushEscapeLayer(closePopover)
    expect(hasActiveModalLayer()).toBe(false)

    const closeModal = vi.fn()
    const removeModal = pushEscapeLayer(closeModal, { isModal: true })
    expect(hasActiveModalLayer()).toBe(true)

    removeModal()
    expect(hasActiveModalLayer()).toBe(false)
    expect(escapeLayerCount()).toBe(1)
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closePopover).toHaveBeenCalledTimes(1)
    expect(closeModal).not.toHaveBeenCalled()
    removePopover()
  })

  it('ignores IME composition, repeated keydowns and already-handled events', () => {
    const handler = vi.fn()
    pushEscapeLayer(handler)

    expect(isEscapeKeyEvent({ key: 'Escape', isComposing: true })).toBe(false)
    expect(isEscapeKeyEvent({ key: 'Escape', keyCode: 229 })).toBe(false)
    expect(isEscapeKeyEvent({ key: 'Escape', repeat: true })).toBe(false)
    expect(isEscapeKeyEvent({ key: 'Escape', defaultPrevented: true })).toBe(false)
    expect(isEscapeKeyEvent({ key: 'Enter' })).toBe(false)

    expect(handleEscapeKeyEvent({ key: 'Escape', isComposing: true })).toBe(false)
    expect(handleEscapeKeyEvent({ key: 'Escape', keyCode: 229 })).toBe(false)
    expect(handleEscapeKeyEvent({ key: 'Escape', repeat: true })).toBe(false)
    expect(handleEscapeKeyEvent({ key: 'Escape', defaultPrevented: true })).toBe(false)
    expect(handler).not.toHaveBeenCalled()

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})
