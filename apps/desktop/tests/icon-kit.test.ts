import { describe, expect, it } from 'vitest'
import {
  DEFAULT_ICON_COLOR,
  DEFAULT_WORKSPACE_ICON,
  DEFAULT_WORKSTREAM_ICON,
  ICON_GROUPS,
  ICON_KIT_COLORS,
  WORKSPACE_ICON_GROUPS,
  WORKSTREAM_ICON_GROUPS,
  allIconIds,
  getIcon,
  getIconColor,
  groupedIcons,
  isIconColor,
  isIconId,
  normalizeIconColor,
  normalizeIconId,
  resolveWorkstreamIconColor,
  resolveWorkspaceBadgeBackground,
  searchIconKit,
  workstreamIcons,
  workspaceIcons
} from '../src/shared/icon-kit'

describe('built-in Rail 2.0 icon kit', () => {
  it('ships exactly 30 workspace icons and 30 workstream icons', () => {
    expect(workspaceIcons).toHaveLength(30)
    expect(workstreamIcons).toHaveLength(30)
    expect(allIconIds()).toHaveLength(60)
    expect(new Set(workspaceIcons.map((item) => item.id)).size).toBe(30)
    expect(new Set(workstreamIcons.map((item) => item.id)).size).toBe(30)
    expect(DEFAULT_WORKSPACE_ICON).toBe('cube')
    expect(DEFAULT_WORKSTREAM_ICON).toBe('project')
    expect(isIconId('workspace', 'terminal')).toBe(true)
    expect(isIconId('workstream', 'rail')).toBe(false)
    expect(normalizeIconId('workspace', 'bogus')).toBe('cube')
    expect(normalizeIconId('workstream', 'bogus')).toBe('project')
  })

  it('groups both kits into 5 scenario categories with every icon listed once', () => {
    expect(WORKSPACE_ICON_GROUPS).toHaveLength(5)
    expect(WORKSTREAM_ICON_GROUPS).toHaveLength(5)
    expect(ICON_GROUPS).toHaveLength(10)

    for (const [kind, icons, groups] of [
      ['workspace', workspaceIcons, WORKSPACE_ICON_GROUPS],
      ['workstream', workstreamIcons, WORKSTREAM_ICON_GROUPS]
    ] as const) {
      const groupedIds = groups.flatMap((group) => [...group.items])
      expect(groupedIds).toHaveLength(30)
      expect(new Set(groupedIds).size).toBe(30)
      for (const item of icons) {
        expect(groupedIds).toContain(item.id)
        expect(item.kind).toBe(kind)
        expect(item.group).toBeTruthy()
        expect(groups.some((group) => group.id === item.group && group.items.includes(item.id))).toBe(true)
        expect(item.label.trim().length).toBeGreaterThan(0)
        expect(item.labelEn.trim().length).toBeGreaterThan(0)
        expect(item.keywords.length).toBeGreaterThan(0)
        expect(item.svg.trim().length).toBeGreaterThan(0)
        expect(item.svg).not.toMatch(/<svg/i)
        expect(item.svg).not.toMatch(/<script/i)
      }
    }
  })

  it('supports Chinese and English keyword search with grouping preserved', () => {
    expect(searchIconKit('workspace', '火箭')[0]?.id).toBe('rocket')
    expect(searchIconKit('workspace', 'rocket')[0]?.id).toBe('rocket')
    expect(searchIconKit('workspace', '终端')[0]?.id).toBe('terminal')
    expect(searchIconKit('workspace', 'terminal')[0]?.id).toBe('terminal')
    expect(searchIconKit('workstream', '讨论')[0]?.id).toBe('discussion')
    expect(searchIconKit('workstream', 'discussion')[0]?.id).toBe('discussion')
    expect(searchIconKit('workspace', '机器人').map((item) => item.id)).toEqual(
      expect.arrayContaining(['robot', 'robot-arm'])
    )
    expect(searchIconKit('workspace', 'no-such-icon-xyz')).toEqual([])
    expect(searchIconKit('workspace', '   ')).toHaveLength(30)

    const sections = groupedIcons('workstream', '讨论')
    expect(sections).toHaveLength(1)
    expect(sections[0].group.id).toBe('collaboration')
    expect(sections[0].items.map((item) => item.id)).toEqual(['discussion'])
    expect(groupedIcons('workspace').map((section) => section.group.id)).toEqual(
      WORKSPACE_ICON_GROUPS.map((group) => group.id)
    )
  })

  it('defines 9 low-saturation swatches and parameterizes badge/line colors', () => {
    expect(ICON_KIT_COLORS).toHaveLength(9)
    expect(ICON_KIT_COLORS.map((color) => color.id)).toEqual([
      'graphite',
      'forest',
      'teal',
      'slate',
      'lavender',
      'rose',
      'terracotta',
      'amber',
      'coral'
    ])
    expect(ICON_KIT_COLORS.find((color) => color.id === 'rose')).toMatchObject({
      label: '玫粉',
      labelEn: 'Rose Pink',
      hex: '#7C5A6E',
      dark: '#D2A3BC'
    })
    expect(isIconColor('teal')).toBe(true)
    expect(isIconColor('neon')).toBe(false)
    expect(normalizeIconColor('bogus')).toBe(DEFAULT_ICON_COLOR)
    expect(getIconColor('forest')?.hex).toBe('#3F6B52')

    const terminal = getIcon('workspace', 'terminal')!
    expect(resolveWorkspaceBadgeBackground('terminal', '')).toBe(terminal.background)
    expect(resolveWorkspaceBadgeBackground('terminal', null)).toBe(terminal.background)
    expect(resolveWorkspaceBadgeBackground('terminal', 'forest')).toBe('#3F6B52')
    expect(resolveWorkspaceBadgeBackground('bogus', '')).toBe('#55677B')

    const discussion = getIcon('workstream', 'discussion')!
    expect(resolveWorkstreamIconColor('discussion', 'rose', 'light')).toBe('#7C5A6E')
    expect(resolveWorkstreamIconColor('discussion', 'rose', 'dark')).toBe('#D2A3BC')
    expect(resolveWorkstreamIconColor('discussion', '', 'light')).toBe(discussion.light)
    expect(resolveWorkstreamIconColor('discussion', null, 'dark')).toBe(discussion.dark)
  })

  it('keeps workspace symbols warm-white and polishes the cramped line icons', () => {
    const terminalBackground = getIcon('workspace', 'terminal')!.background
    expect(terminalBackground).toBe('#40444F')

    const discussion = getIcon('workstream', 'discussion')!.svg
    expect(discussion).not.toContain('M8 11.5h8')
    expect((discussion.match(/<path/g) ?? []).length).toBeGreaterThanOrEqual(2)

    const robotArm = getIcon('workspace', 'robot-arm')!.svg
    const satellite = getIcon('workspace', 'satellite')!.svg
    expect(robotArm).not.toContain('M5.7 .6h12.6')
    expect(robotArm).toContain('<circle')
    expect(satellite).toContain('m7 17 4-4')
    expect(satellite).not.toContain('10 10 0 0 0 12 12')
  })
})
