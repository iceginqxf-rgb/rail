export type DockSide = 'left' | 'right'

export interface DockRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ComputeDockedBoundsInput {
  target: DockRect
  workArea: DockRect
  railWidth?: number
  minHeight?: number
  minTargetWidth?: number
  side?: DockSide
  gap?: number
}

export interface ComputeDockedBoundsResult {
  railBounds: DockRect
  fittedTargetBounds: DockRect | null
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

export const DEFAULT_DOCK_WIDTH = 430

export function dockWidth(value: number): number {
  return Number.isFinite(value) && value > 0
    ? clamp(Math.round(value), 340, 760)
    : DEFAULT_DOCK_WIDTH
}

/**
 * Computes flushed companion window bounds beside a target window within a display workArea,
 * plus optional fittedTargetBounds when the companion would otherwise overflow the screen edge.
 */
export function computeDockedBounds({
  target,
  workArea,
  railWidth = DEFAULT_DOCK_WIDTH,
  minHeight = 500,
  minTargetWidth = 520,
  side = 'right',
  gap = 6
}: ComputeDockedBoundsInput): ComputeDockedBoundsResult {
  const workX = Math.round(workArea.x)
  const workY = Math.round(workArea.y)
  const workW = Math.round(workArea.width)
  const workH = Math.round(workArea.height)

  const width = Math.min(dockWidth(railWidth), workW)
  const height = Math.min(workH, Math.max(minHeight, Math.round(target.height)))
  const y = clamp(Math.round(target.y), workY, workY + workH - height)
  const targetX = Math.round(target.x)
  const targetW = Math.round(target.width)
  const spacing = Math.max(0, Math.round(gap))
  const right = side === 'right'
  const desiredX = right ? targetX + targetW + spacing : targetX - spacing - width
  const x = clamp(desiredX, workX, workX + workW - width)
  const railBounds = { x, y, width, height }

  // Only fit when Rail would overlap its host on the requested side.
  const overflow = right ? desiredX > x : desiredX < x
  const available = workW - width - spacing
  if (!overflow || available < Math.min(minTargetWidth, targetW)) {
    return { railBounds, fittedTargetBounds: null }
  }

  const fittedWidth = Math.min(targetW, available)
  return {
    railBounds,
    fittedTargetBounds: {
      x: right ? x - spacing - fittedWidth : x + width + spacing,
      y: Math.round(target.y),
      width: fittedWidth,
      height: Math.round(target.height)
    }
  }
}

/**
 * Returns true if the user manually dragged Rail away from its expected docked position.
 */
export function isDraggedAway(actual: DockRect, expected: DockRect, threshold = 80): boolean {
  return Math.hypot(actual.x - expected.x, actual.y - expected.y) > threshold
}
