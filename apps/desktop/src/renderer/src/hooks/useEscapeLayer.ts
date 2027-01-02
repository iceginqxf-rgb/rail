import { useEffect, useRef } from 'react'
import { handleEscapeKeyEvent, pushEscapeLayer } from '../../../shared/escape-stack'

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
 * Registers a conditional Escape layer. Nested overlays push later and are
 * therefore closed first; the event is consumed so underlying shortcuts like
 * collapsing the compact sidebar do not also react.
 */
export function useEscapeLayer(active: boolean, onEscape: () => void, isModal = false): void {
  const handlerRef = useRef(onEscape)
  handlerRef.current = onEscape
  useEffect(() => {
    if (!active) return
    ensureGlobalEscapeListener()
    return pushEscapeLayer(() => handlerRef.current(), { isModal })
  }, [active, isModal])
}
