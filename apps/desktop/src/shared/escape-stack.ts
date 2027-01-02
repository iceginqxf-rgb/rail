/**
 * Pure Node-safe top-of-stack Escape manager shared by every desktop overlay.
 * Escape closes only the topmost registered layer and ignores IME composition
 * confirmations, key repeat, and already-handled events.
 */
export interface EscapeKeyEventLike {
  key?: string
  isComposing?: boolean
  keyCode?: number
  repeat?: boolean
  defaultPrevented?: boolean
}

interface EscapeLayer {
  id: number
  onEscape: () => void
  isModal: boolean
}

export interface EscapeLayerOptions {
  isModal?: boolean
}

const layers: EscapeLayer[] = []
let nextLayerId = 1

export function isEscapeKeyEvent(event: EscapeKeyEventLike | null | undefined): boolean {
  if (!event || event.key !== 'Escape') return false
  if (event.isComposing || event.keyCode === 229 || event.repeat || event.defaultPrevented) return false
  return true
}

export function pushEscapeLayer(onEscape: () => void, options: EscapeLayerOptions = {}): () => void {
  const layer: EscapeLayer = { id: nextLayerId++, onEscape, isModal: options.isModal === true }
  layers.push(layer)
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

/** Dismiss every open non-modal menu/popover while leaving modal layers intact. */
export function dismissNonModalLayers(): number {
  const targets = layers.filter((layer) => !layer.isModal).reverse()
  for (const target of targets) {
    const index = layers.findIndex((candidate) => candidate.id === target.id)
    if (index >= 0) layers.splice(index, 1)
  }
  for (const target of targets) target.onEscape()
  return targets.length
}

export function handleEscapeKeyEvent(event: EscapeKeyEventLike | null | undefined): boolean {
  if (!isEscapeKeyEvent(event)) return false
  const top = layers[layers.length - 1]
  if (!top) return false
  top.onEscape()
  return true
}

/** Test helper: clears stacked layers between cases. */
export function resetEscapeLayersForTests(): void {
  layers.length = 0
}
