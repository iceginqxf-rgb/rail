import { describe, expect, it } from 'vitest'
import { computeDockedBounds, isDraggedAway } from '../src/shared/dock-geometry'

describe('dock-geometry', () => {
  const workArea = { x: 0, y: 25, width: 1728, height: 1092 }

  it('places Rail cleanly to the right of target when screen space permits', () => {
    const res = computeDockedBounds({
      target: { x: 40, y: 60, width: 1100, height: 960 },
      workArea,
      railWidth: 430,
      side: 'right',
      gap: 6
    })

    expect(res.railBounds).toEqual({
      x: 1146,
      y: 60,
      width: 430,
      height: 960
    })
    expect(res.fittedTargetBounds).toBeNull()
  })

  it('places Rail cleanly to the left of target when left space permits', () => {
    const res = computeDockedBounds({
      target: { x: 520, y: 60, width: 1100, height: 960 },
      workArea,
      railWidth: 430,
      side: 'left',
      gap: 6
    })

    expect(res.railBounds).toEqual({
      x: 84,
      y: 60,
      width: 430,
      height: 960
    })
    expect(res.fittedTargetBounds).toBeNull()
  })

  it('clamps right-docked Rail to workArea edge and proposes fittedTargetBounds on overflow', () => {
    const res = computeDockedBounds({
      target: { x: 0, y: 25, width: 1728, height: 1092 },
      workArea,
      railWidth: 430,
      side: 'right',
      gap: 6
    })

    expect(res.railBounds).toEqual({
      x: 1298,
      y: 25,
      width: 430,
      height: 1092
    })
    expect(res.fittedTargetBounds).toEqual({
      x: 0,
      y: 25,
      width: 1292,
      height: 1092
    })
  })

  it('clamps left-docked Rail to workArea edge and shifts target right on overflow', () => {
    const res = computeDockedBounds({
      target: { x: 100, y: 40, width: 1500, height: 1000 },
      workArea,
      railWidth: 430,
      side: 'left',
      gap: 6
    })

    expect(res.railBounds).toEqual({
      x: 0,
      y: 40,
      width: 430,
      height: 1000
    })
    expect(res.fittedTargetBounds).toEqual({
      x: 436,
      y: 40,
      width: 1292,
      height: 1000
    })
  })

  it('handles negative-x secondary monitor workArea coordinates and minHeight enforcement', () => {
    const secondaryWorkArea = { x: -1920, y: 25, width: 1920, height: 1055 }
    const res = computeDockedBounds({
      target: { x: -1800, y: 80, width: 1200, height: 320 },
      workArea: secondaryWorkArea,
      railWidth: 430,
      minHeight: 500,
      side: 'right',
      gap: 6
    })

    expect(res.railBounds).toEqual({
      x: -594,
      y: 80,
      width: 430,
      height: 500
    })
    expect(res.fittedTargetBounds).toBeNull()
  })

  it('detects manual drag-away past threshold', () => {
    const expected = { x: 1298, y: 25, width: 430, height: 1092 }
    expect(isDraggedAway({ x: 1300, y: 27, width: 430, height: 1092 }, expected, 85)).toBe(false)
    expect(isDraggedAway({ x: 1180, y: 25, width: 430, height: 1092 }, expected, 85)).toBe(true)
  })
})

describe('430px companion', () => {
  const workArea = { x: -1440, y: -80, width: 1440, height: 900 }

  it('defaults to the right and only fits beyond the exact 6px clearance', () => {
    const target = { ...workArea, width: 1004 }
    const result = computeDockedBounds({ workArea, target })
    expect(result.railBounds).toEqual({ ...workArea, x: -430, width: 430 })
    expect(result.fittedTargetBounds).toBeNull()
    expect(computeDockedBounds({ workArea, target: workArea }).fittedTargetBounds).toEqual(target)
  })

  it.each(['left', 'right'] as const)('moves a narrow host without stretching it on the %s', (side) => {
    const target = { x: side === 'left' ? -1440 : -640, y: 40, width: 640, height: 650 }
    const { railBounds, fittedTargetBounds } = computeDockedBounds({ workArea, target, side })
    expect(fittedTargetBounds).toEqual({ ...target, x: side === 'left' ? -1004 : -1076 })
    expect(computeDockedBounds({ workArea, target: fittedTargetBounds!, side })).toEqual({
      railBounds, fittedTargetBounds: null
    })
  })

  it('keeps Rail inside a short work area without shrinking the host below its minimum', () => {
    const small = { x: 120, y: 25, width: 900, height: 480 }
    const result = computeDockedBounds({ workArea: small, target: small })
    expect(result.railBounds).toEqual({ ...small, x: 590, width: 430 })
    expect(result.fittedTargetBounds).toBeNull()
  })

  it('respects a saved width, falls back on invalid settings and clamps off-display coordinates', () => {
    const target = { x: -2400, y: 400, width: 780, height: 650 }
    const bounds = (railWidth: number) => computeDockedBounds({ target, workArea, railWidth }).railBounds
    expect(bounds(485)).toEqual({ x: -1440, y: 170, width: 485, height: 650 })
    expect(bounds(NaN).width).toBe(430)
    expect(bounds(0).width).toBe(430)
    expect(bounds(300).width).toBe(340)
    expect(bounds(900).width).toBe(760)
  })
})
