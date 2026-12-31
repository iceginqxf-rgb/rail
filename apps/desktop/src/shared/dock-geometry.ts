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
  railWidth: number
  minHeight?: number
  minTargetWidth?: number
  side: DockSide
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

/**
 * Computes flushed companion window bounds beside a target window within a display workArea,
 * plus optional fittedTargetBounds when the companion would otherwise overflow the screen edge.
 */
export function computeDockedBounds({
  target,
  workArea,
  railWidth,
  minHeight = 500,
  minTargetWidth = 520,
  side,
  gap = 6
}: ComputeDockedBoundsInput): ComputeDockedBoundsResult {
  const workX = Math.round(workArea.x)
  const workY = Math.round(workArea.y)
  const workW = Math.round(workArea.width)
  const workH = Math.round(workArea.height)

  const width = Math.round(clamp(railWidth, 340, Math.max(340, workW - 200)))
  const height = Math.max(minHeight, Math.min(Math.round(target.height), workH))
  const y = Math.round(clamp(target.y, workY, workY + workH - height))

  const targetX = Math.round(target.x)
  const targetY = Math.round(target.y)
  const targetW = Math.round(target.width)
  const targetH = Math.round(target.height)

  if (side === 'right') {
    const desiredX = Math.round(targetX + targetW + gap)
    if (desiredX + width <= workX + workW) {
      return {
        railBounds: { x: desiredX, y, width, height },
        fittedTargetBounds: null
      }
    }

    const railX = Math.round(workX + workW - width)
    const railBounds: DockRect = { x: railX, y, width, height }
    const availableForTarget = railX - gap - workX

    if (availableForTarget >= minTargetWidth) {
      const fittedWidth = Math.min(targetW, Math.round(availableForTarget))
      let fittedX = Math.min(targetX, Math.round(railX - gap - fittedWidth))
      fittedX = Math.max(workX, fittedX)
      return {
        railBounds,
        fittedTargetBounds: {
          x: fittedX,
          y: targetY,
          width: fittedWidth,
          height: targetH
        }
      }
    }

    return { railBounds, fittedTargetBounds: null }
  }

  // side === 'left'
  const desiredX = Math.round(targetX - gap - width)
  if (desiredX >= workX) {
    return {
      railBounds: { x: desiredX, y, width, height },
      fittedTargetBounds: null
    }
  }

  const railX = workX
  const railBounds: DockRect = { x: railX, y, width, height }
  const targetStartX = railX + width + gap
  const availableForTarget = workX + workW - targetStartX

  if (availableForTarget >= minTargetWidth) {
    const fittedWidth = Math.min(targetW, Math.round(availableForTarget))
    return {
      railBounds,
      fittedTargetBounds: {
        x: Math.round(targetStartX),
        y: targetY,
        width: fittedWidth,
        height: targetH
      }
    }
  }

  return { railBounds, fittedTargetBounds: null }
}

/**
 * Returns true if the user manually dragged Rail away from its expected docked position.
 */
export function isDraggedAway(actual: DockRect, expected: DockRect, threshold = 80): boolean {
  return Math.hypot(actual.x - expected.x, actual.y - expected.y) > threshold
}
