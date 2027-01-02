import { useEffect, useRef } from 'react'
import { handleEscapeKeyEvent, pushEscapeLayer, type EscapeLayerOptions } from '../../../shared/escape-stack'

let globalListenerInstalled = false

function ensureGlobalEscapeListener(): void {
  if (globalListenerInstalled || typeof window === 'undefined') return
  globalListenerInstalled = true
  window.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!handleEscapeKeyEvent(event)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    event.stopPropagation()
  }, true)
}

/**
 * Registers a conditional Escape layer. Higher-priority layers (menus over
 * modals over popovers over the compact sidebar) close first regardless of
 * registration order; equal priorities close latest-registered first. The
 * event is consumed so underlying shortcuts do not also react.
 */
export function useEscapeLayer(
  active: boolean,
  onEscape: () => void,
  options: boolean | EscapeLayerOptions = {}
): void {
  const normalized = typeof options === 'boolean' ? { isModal: options } : options
  const isModal = normalized.isModal === true
  const priority = normalized.priority
  const dismissOnModalOpen = normalized.dismissOnModalOpen
  const handlerRef = useRef(onEscape)
  handlerRef.current = onEscape
  useEffect(() => {
    if (!active) return
    ensureGlobalEscapeListener()
    return pushEscapeLayer(() => handlerRef.current(), { isModal, priority, dismissOnModalOpen })
  }, [active, isModal, priority, dismissOnModalOpen])
}
