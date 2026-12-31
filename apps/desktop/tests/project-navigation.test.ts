import { describe, expect, it } from 'vitest'
import { configuredGhLogins } from '../src/main/gh-auth'
import { projectTabs, workspaceForBoard } from '../src/shared/project-navigation'
import { MESSAGES } from '../src/renderer/src/i18n/core'
import type { WorkstreamProject } from '../src/shared/types'

describe('project navigation', () => {
  const views = ['overview', 'activity', 'tasks', 'agents', 'inbox', 'prs', 'files']
  it('lists gh accounts offline without collecting other hosts or nested fields', () => {
    expect(configuredGhLogins([
      'github.com:', '    user: dev-one', '    users:', '        dev-one:',
      '            git_protocol: ssh', '        dev-two: {}', 'example.org:', '    user: other'
    ].join('\n'))).toEqual(['dev-one', 'dev-two'])
    expect(configuredGhLogins('github.com:\n  user: single')).toEqual(['single'])
  })

  it('shows every view on wide canvases with localized titles', () => {
    const tabs = projectTabs(980)
    expect(tabs).toEqual({ visible: views, overflow: [] })
    for (const view of tabs.visible) expect(MESSAGES[`header.${view}`]).toBeDefined()
  })

  it.each([340, 430, 639])('keeps a complete disjoint menu at %i px', width => {
    const { visible, overflow } = projectTabs(width)
    expect(visible).toEqual(['tasks', 'agents', 'inbox'])
    expect(overflow).toEqual(['overview', 'activity', 'prs', 'files'])
    expect([...visible, ...overflow].sort()).toEqual([...views].sort())
  })

  it('matches only registered default repository paths, including a deduplicated local registration', () => {
    const local: WorkstreamProject = {
      name: 'example', workspaceRoot: 'work', source: 'local', addedAt: '', lastOpenedAt: ''
    }
    const binding: WorkstreamProject = { name: 'org/example', workspaceRoot: 'source', source: 'github' }
    const board = { defaultRepoNameWithOwner: 'Org/Example' }
    expect(workspaceForBoard(board, {}, [local])).toBeUndefined()
    expect(workspaceForBoard(board, { 'org/example': 'work' }, [local])).toBe(local)
    expect(workspaceForBoard(board, {}, [binding])).toBe(binding)
    expect(workspaceForBoard({ defaultRepoNameWithOwner: null }, {}, [binding])).toBeUndefined()
  })
})
