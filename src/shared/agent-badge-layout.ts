export const LIST_BADGE_CONTAINER_COLLAPSE_PX = 620
export const LIST_BADGE_CONTAINER_HYSTERESIS_PX = 16
export const ROW_BADGE_COLLAPSE_HYSTERESIS_PX = 16

export function shouldCollapseContainerBadges(
  containerWidth: number,
  currentlyCollapsed: boolean,
  collapseThreshold = LIST_BADGE_CONTAINER_COLLAPSE_PX,
  hysteresis = LIST_BADGE_CONTAINER_HYSTERESIS_PX
): boolean {
  if (containerWidth <= 0) return currentlyCollapsed
  if (currentlyCollapsed) {
    return containerWidth < collapseThreshold + hysteresis
  }
  return containerWidth < collapseThreshold
}

export function shouldCollapseRowBadges(params: {
  availableWidth: number
  titleNaturalWidth: number
  expandedBadgesWidth: number
  extraWidth?: number
  gapWidth?: number
  currentlyCollapsed: boolean
  hysteresis?: number
}): boolean {
  const {
    availableWidth,
    titleNaturalWidth,
    expandedBadgesWidth,
    extraWidth = 0,
    gapWidth = 8,
    currentlyCollapsed,
    hysteresis = ROW_BADGE_COLLAPSE_HYSTERESIS_PX
  } = params
  if (availableWidth <= 0 || expandedBadgesWidth <= 0) return false
  const needed = titleNaturalWidth + gapWidth + expandedBadgesWidth + extraWidth
  if (currentlyCollapsed) {
    return needed > availableWidth - hysteresis
  }
  return needed > availableWidth
}
