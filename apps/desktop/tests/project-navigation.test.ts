import { describe, expect, it } from 'vitest'
import { configuredGhLogins } from '../src/main/gh-auth'
import { initialBoardChoice, projectTabs, workspaceForBoard } from '../src/shared/project-navigation'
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

  it('requires explicit replacement when the saved board is unavailable, even with no other choices', () => {
    const org = { id: 'P1', number: 1, title: 'Demo', url: 'https://github.com/orgs/team/projects/1' }
    const other = { ...org, id: 'P2', url: 'https://github.com/users/other/projects/1' }
    const saved = { id: 'P1', repo: 'team/demo', number: 1, owner: 'Team' }
    expect(initialBoardChoice([other, org], saved)).toBe('P1')
    expect(initialBoardChoice([other], saved)).toBeNull()
    expect(initialBoardChoice([{ ...org, id: 'P2' }], saved)).toBeNull()
    expect(initialBoardChoice([], saved)).toBeNull()
    expect(initialBoardChoice([other], { ...saved, id: '' })).toBeNull()
    expect(initialBoardChoice([other, org], { ...saved, id: '' })).toBe('P1')
    expect(initialBoardChoice([other])).toBe('P2')
    expect(initialBoardChoice([])).toBe('')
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

  it('requires the same board even for two projects sharing a default checkout', () => {
    const board = { id: 'PVT_A', number: 8, defaultRepoNameWithOwner: 'Org/Example' }
    const paths = { 'org/example': 'work' }
    const local: WorkstreamProject = {
      name: 'example', workspaceRoot: 'work', source: 'local', addedAt: '', lastOpenedAt: '',
      board: { id: 'PVT_A', number: 8, repo: 'org/example', path: 'work' }
    }
    expect(workspaceForBoard(board, paths, [local])).toBe(local)
    expect(workspaceForBoard({ ...board, id: 'PVT_B', number: 9 }, paths, [local])).toBeUndefined()
    expect(workspaceForBoard({ ...board, id: 'PVT_B' }, paths, [local])).toBeUndefined()
    expect(workspaceForBoard({ ...board, number: 9 }, paths, [local])).toBeUndefined()
    expect(workspaceForBoard(board, {}, [local])).toBeUndefined()
    expect(workspaceForBoard(board, { 'org/example': 'other' }, [local])).toBeUndefined()
    expect(workspaceForBoard(board, paths, [{ ...local, board: undefined }])).toBeUndefined()
    expect(workspaceForBoard(board, paths, [{ ...local, board: { ...local.board!, repo: 'other/example' } }])).toBeUndefined()
    expect(workspaceForBoard({ ...board, defaultRepoNameWithOwner: null }, paths, [local])).toBeUndefined()
  })
})
