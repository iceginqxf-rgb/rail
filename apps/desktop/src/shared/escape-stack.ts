/**
 * Pure Node-safe top-of-stack Escape manager shared by every desktop overlay.
 * Escape closes only the layer with the highest visual priority (latest
 * registered wins ties) and ignores IME composition confirmations, key repeat,
 * and already-handled events.
 */
export interface EscapeKeyEventLike {
  key?: string
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
  defaultPrevented?: boolean
}

export const ESCAPE_PRIORITY = {
  sidebar: 10,
  popover: 20,
  modal: 30,
  menu: 40
} as const

interface EscapeLayer {
  id: number
  onEscape: () => void
  isModal: boolean
  priority: number
  dismissOnModalOpen: boolean
}

export interface EscapeLayerOptions {
  isModal?: boolean
  priority?: number
  /** Whether opening a modal closes this layer. Temporary menus default to true. */
  dismissOnModalOpen?: boolean
}

const layers: EscapeLayer[] = []
let nextLayerId = 1

export function isEscapeKeyEvent(event: EscapeKeyEventLike | null | undefined): boolean {
  if (!event || event.key !== 'Escape') return false
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return false
  return true
}

export function pushEscapeLayer(onEscape: () => void, options: EscapeLayerOptions = {}): () => void {
  const isModal = options.isModal === true
  const priority = typeof options.priority === 'number' && Number.isFinite(options.priority)
    ? options.priority
    : isModal ? ESCAPE_PRIORITY.modal : 0
  const dismissOnModalOpen = options.dismissOnModalOpen !== false
  const layer: EscapeLayer = { id: nextLayerId++, onEscape, isModal, priority, dismissOnModalOpen }
  layers.push(layer)
  // Opening a modal dismisses temporary menus and popovers already open beneath
  // it, while surfaces like the compact sidebar stay mounted. Popovers opened
  // later from inside the modal remain registered above it.
  if (isModal) dismissLayers(layers.filter((candidate) =>
    !candidate.isModal && candidate.dismissOnModalOpen
  ))
  let active = true
  return () => {
    if (!active) return
    active = false
    const index = layers.findIndex((candidate) => candidate.id === layer.id)
    if (index >= 0) layers.splice(index, 1)
  }
}

export function escapeLayerCount(): number {
  return layers.length
}

export function hasActiveModalLayer(): boolean {
  return layers.some((layer) => layer.isModal)
}

function dismissLayers(targets: readonly EscapeLayer[]): number {
  const ordered = [...targets].reverse()
  for (const target of ordered) {
    const index = layers.findIndex((candidate) => candidate.id === target.id)
    if (index >= 0) layers.splice(index, 1)
  }
  for (const target of ordered) target.onEscape()
  return ordered.length
}

/** Dismiss every open non-modal menu/popover while leaving modal layers intact. */
export function dismissNonModalLayers(): number {
  return dismissLayers(layers.filter((layer) => !layer.isModal))
}

function topEscapeLayer(): EscapeLayer | undefined {
  let top: EscapeLayer | undefined
  for (const layer of layers) {
    if (
      !top ||
      layer.priority > top.priority ||
      (layer.priority === top.priority && layer.id > top.id)
    ) {
      top = layer
    }
  }
  return top
}

export function handleEscapeKeyEvent(event: EscapeKeyEventLike | null | undefined): boolean {
  if (!isEscapeKeyEvent(event)) return false
  const top = topEscapeLayer()
  if (!top) return false
  top.onEscape()
  return true
}

/** Test helper: clears stacked layers between cases. */
export function resetEscapeLayersForTests(): void {
  layers.length = 0
}
