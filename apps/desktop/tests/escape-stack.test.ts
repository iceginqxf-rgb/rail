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
    expect(hasActiveModalLayer()).toBe(false)
    const closeModal = vi.fn()
    const removeModal = pushEscapeLayer(closeModal, { isModal: true })
    expect(hasActiveModalLayer()).toBe(true)

    const closePopover = vi.fn()
    const removePopover = pushEscapeLayer(closePopover, { priority: 20 })
    expect(hasActiveModalLayer()).toBe(true)

    removePopover()
    removeModal()
    expect(hasActiveModalLayer()).toBe(false)
    expect(escapeLayerCount()).toBe(0)
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(false)
    expect(closePopover).not.toHaveBeenCalled()
    expect(closeModal).not.toHaveBeenCalled()
  })

  it('dismisses every non-modal layer while keeping modal layers intact', () => {
    const closePopover = vi.fn()
    const closeMenu = vi.fn()
    const closeModal = vi.fn()
    const removeModal = pushEscapeLayer(closeModal, { isModal: true })
    const removePopover = pushEscapeLayer(closePopover)
    const removeMenu = pushEscapeLayer(closeMenu)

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

  it('keeps the compact sidebar when a modal opens while dismissing temporary menus', () => {
    const closeSidebar = vi.fn()
    const closeRenameMenu = vi.fn()
    const closeRenameDialog = vi.fn()
    const removeSidebar = pushEscapeLayer(closeSidebar, {
      priority: 10,
      dismissOnModalOpen: false
    })
    const removeRenameMenu = pushEscapeLayer(closeRenameMenu, {
      priority: 40,
      dismissOnModalOpen: true
    })
    const removeRenameDialog = pushEscapeLayer(closeRenameDialog, {
      isModal: true,
      priority: 30
    })

    expect(closeRenameMenu).toHaveBeenCalledTimes(1)
    expect(closeSidebar).not.toHaveBeenCalled()
    expect(closeRenameDialog).not.toHaveBeenCalled()
    expect(escapeLayerCount()).toBe(2)

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeRenameDialog).toHaveBeenCalledTimes(1)
    expect(closeSidebar).not.toHaveBeenCalled()

    removeRenameDialog()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeSidebar).toHaveBeenCalledTimes(1)
    removeRenameMenu()
    removeSidebar()
    expect(escapeLayerCount()).toBe(0)
  })

  it('dismisses an open PR merge menu when Settings opens and closes Settings on Escape', () => {
    const closePrMenu = vi.fn()
    const closeSettings = vi.fn()
    const removePrMenu = pushEscapeLayer(closePrMenu, { priority: 40, dismissOnModalOpen: true })
    const removeSettings = pushEscapeLayer(closeSettings, { isModal: true })

    expect(closePrMenu).toHaveBeenCalledTimes(1)
    expect(closeSettings).not.toHaveBeenCalled()
    expect(escapeLayerCount()).toBe(1)
    expect(hasActiveModalLayer()).toBe(true)

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(closePrMenu).toHaveBeenCalledTimes(1)
    removePrMenu()
    removeSettings()
    expect(escapeLayerCount()).toBe(0)
  })

  it('keeps an icon picker opened inside Settings above the modal until it closes', () => {
    const closeSettings = vi.fn()
    const closeIconPicker = vi.fn()
    const removeSettings = pushEscapeLayer(closeSettings, { isModal: true })
    const removeIconPicker = pushEscapeLayer(closeIconPicker, {
      priority: 40,
      dismissOnModalOpen: true
    })

    expect(closeIconPicker).not.toHaveBeenCalled()
    expect(closeSettings).not.toHaveBeenCalled()
    expect(escapeLayerCount()).toBe(2)

    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeIconPicker).toHaveBeenCalledTimes(1)
    expect(closeSettings).not.toHaveBeenCalled()

    removeIconPicker()
    expect(handleEscapeKeyEvent({ key: 'Escape' })).toBe(true)
    expect(closeSettings).toHaveBeenCalledTimes(1)
    removeSettings()
    expect(escapeLayerCount()).toBe(0)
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
