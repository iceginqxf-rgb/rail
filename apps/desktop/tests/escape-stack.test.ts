import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dismissNonModalLayers,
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

  it('dismisses every non-modal layer while keeping modal layers intact', () => {
    const closePopover = vi.fn()
    const closeMenu = vi.fn()
    const closeModal = vi.fn()
    const removePopover = pushEscapeLayer(closePopover)
    const removeMenu = pushEscapeLayer(closeMenu)
    const removeModal = pushEscapeLayer(closeModal, { isModal: true })

    expect(dismissNonModalLayers()).toBe(2)
    expect(closeMenu).toHaveBeenCalledTimes(1)
    expect(closePopover).toHaveBeenCalledTimes(1)
    expect(closeModal).not.toHaveBeenCalled()
    expect(escapeLayerCount()).toBe(1)
    expect(hasActiveModalLayer()).toBe(true)

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeModal).toHaveBeenCalledTimes(1)
    removeMenu()
    removePopover()
    removeModal()
    expect(escapeLayerCount()).toBe(0)
  })

  it('closes the highest-priority layer regardless of registration order and breaks ties by newest', () => {
    const sidebar = vi.fn()
    const popover = vi.fn()
    const modal = vi.fn()
    const menu = vi.fn()
    const menuNewest = vi.fn()
    const removeModal = pushEscapeLayer(modal, { isModal: true, priority: 30 })
    const removeSidebar = pushEscapeLayer(sidebar, { priority: 10 })
    const removePopover = pushEscapeLayer(popover, { priority: 20 })
    const removeMenu = pushEscapeLayer(menu, { priority: 40 })
    const removeNewest = pushEscapeLayer(menuNewest, { priority: 40 })

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(menuNewest).toHaveBeenCalledTimes(1)
    expect(menu).not.toHaveBeenCalled()
    expect(sidebar).not.toHaveBeenCalled()

    removeNewest()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(menu).toHaveBeenCalledTimes(1)

    removeMenu()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(modal).toHaveBeenCalledTimes(1)
    expect(popover).not.toHaveBeenCalled()

    removeModal()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(popover).toHaveBeenCalledTimes(1)
    expect(sidebar).not.toHaveBeenCalled()

    removePopover()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(sidebar).toHaveBeenCalledTimes(1)
    removeSidebar()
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
