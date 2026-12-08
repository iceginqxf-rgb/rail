import { describe, expect, it } from 'vitest'
import {
  LIST_BADGE_CONTAINER_COLLAPSE_PX,
  LIST_BADGE_CONTAINER_HYSTERESIS_PX,
  ROW_BADGE_COLLAPSE_HYSTERESIS_PX,
  shouldCollapseContainerBadges,
  shouldCollapseRowBadges
} from '../src/shared/agent-badge-layout'

describe('agent-badge-layout', () => {
  it('collapses container badges below threshold and applies hysteresis when expanding', () => {
    expect(shouldCollapseContainerBadges(LIST_BADGE_CONTAINER_COLLAPSE_PX, false)).toBe(false)
    expect(shouldCollapseContainerBadges(LIST_BADGE_CONTAINER_COLLAPSE_PX - 1, false)).toBe(true)

    // Inside hysteresis band (620..635px): stays collapsed if previously collapsed, stays expanded if expanded
    expect(shouldCollapseContainerBadges(LIST_BADGE_CONTAINER_COLLAPSE_PX, true)).toBe(true)
    expect(
      shouldCollapseContainerBadges(
        LIST_BADGE_CONTAINER_COLLAPSE_PX + LIST_BADGE_CONTAINER_HYSTERESIS_PX - 1,
        true
      )
    ).toBe(true)
    expect(
      shouldCollapseContainerBadges(
        LIST_BADGE_CONTAINER_COLLAPSE_PX + LIST_BADGE_CONTAINER_HYSTERESIS_PX - 1,
        false
      )
    ).toBe(false)

    // Expands once past threshold + hysteresis
    expect(
      shouldCollapseContainerBadges(
        LIST_BADGE_CONTAINER_COLLAPSE_PX + LIST_BADGE_CONTAINER_HYSTERESIS_PX,
        true
      )
    ).toBe(false)

    // Preserves current state for unmeasured zero width
    expect(shouldCollapseContainerBadges(0, true)).toBe(true)
    expect(shouldCollapseContainerBadges(0, false)).toBe(false)
  })

  it('collapses row badges when title + expanded badges overflow available width', () => {
    // 320 + 8 + 140 = 468 <= 500 -> stays expanded
    expect(
      shouldCollapseRowBadges({
        availableWidth: 500,
        titleNaturalWidth: 320,
        expandedBadgesWidth: 140,
        currentlyCollapsed: false
      })
    ).toBe(false)

    // 360 + 8 + 140 = 508 > 500 -> collapses
    expect(
      shouldCollapseRowBadges({
        availableWidth: 500,
        titleNaturalWidth: 360,
        expandedBadgesWidth: 140,
        currentlyCollapsed: false
      })
    ).toBe(true)

    // Accounts for extraWidth (e.g. pendingSync indicator)
    expect(
      shouldCollapseRowBadges({
        availableWidth: 480,
        titleNaturalWidth: 320,
        expandedBadgesWidth: 140,
        extraWidth: 14,
        currentlyCollapsed: false
      })
    ).toBe(true)
  })

  it('prevents row oscillation near threshold via hysteresis', () => {
    // needed = 360 + 8 + 140 = 508
    // When collapsed, must reach availableWidth >= 508 + 16 = 524 before expanding
    expect(
      shouldCollapseRowBadges({
        availableWidth: 508,
        titleNaturalWidth: 360,
        expandedBadgesWidth: 140,
        currentlyCollapsed: true
      })
    ).toBe(true)

    expect(
      shouldCollapseRowBadges({
        availableWidth: 508 + ROW_BADGE_COLLAPSE_HYSTERESIS_PX - 1,
        titleNaturalWidth: 360,
        expandedBadgesWidth: 140,
        currentlyCollapsed: true
      })
    ).toBe(true)

    expect(
      shouldCollapseRowBadges({
        availableWidth: 508 + ROW_BADGE_COLLAPSE_HYSTERESIS_PX,
        titleNaturalWidth: 360,
        expandedBadgesWidth: 140,
        currentlyCollapsed: true
      })
    ).toBe(false)
  })
})
