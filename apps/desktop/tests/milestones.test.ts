import { describe, expect, it } from 'vitest'
import { getProjectMilestones, isMilestoneCompleted } from '../src/shared/helpers'
import type { IssueTreeNode } from '../src/shared/helpers'
import type { RailIssue } from '../src/shared/types'

function makeIssue(overrides: Partial<RailIssue> & Pick<RailIssue, 'issueId' | 'number'>): RailIssue {
  return {
    projectItemId: `item-${overrides.issueId}`,
    projectId: 'proj-1',
    accountLogin: 'octocat',
    repoId: 'repo-1',
    repoNameWithOwner: 'octocat/demo',
    title: `Issue #${overrides.number}`,
    body: '',
    url: `https://github.com/octocat/demo/issues/${overrides.number}`,
    state: 'OPEN',
    stateReason: null,
    statusOptionId: null,
    statusName: 'In Progress',
    priorityOptionId: null,
    priorityName: null,
    parentIssueId: null,
    subIssuesTotal: 0,
    subIssuesCompleted: 0,
    commentsCount: 0,
    labelsJson: '[]',
    assigneesJson: '[]',
    updatedAt: '2026-12-20T00:00:00.000Z',
    pendingSync: false,
    ...overrides
  }
}

function makeNode(
  issueOverrides: Partial<RailIssue> & Pick<RailIssue, 'issueId' | 'number'>,
  progressCompleted: number,
  progressTotal: number
): IssueTreeNode {
  return {
    issue: makeIssue(issueOverrides),
    children: [],
    progressCompleted,
    progressTotal
  }
}

describe('getProjectMilestones', () => {
  it('filters out standalone issues while keeping parents with linked children or subIssuesTotal > 0', () => {
    const issues: RailIssue[] = [
      makeIssue({ issueId: 'standalone', number: 1 }),
      makeIssue({ issueId: 'remote-parent', number: 2, subIssuesTotal: 3, subIssuesCompleted: 1 }),
      makeIssue({ issueId: 'local-parent', number: 3 }),
      makeIssue({ issueId: 'child-1', number: 4, parentIssueId: 'local-parent', statusName: 'Todo' }),
      makeIssue({ issueId: 'child-2', number: 5, parentIssueId: 'local-parent', state: 'CLOSED', statusName: 'Done' })
    ]

    const milestones = getProjectMilestones(issues)
    expect(milestones.map((m) => m.issue.issueId)).toEqual(['remote-parent', 'local-parent'])
    expect(milestones[1].progressCompleted).toBe(1)
    expect(milestones[1].progressTotal).toBe(2)
  })

  it('sorts active unfinished -> open 100% done -> closed/completed and preserves relative order within each tier', () => {
    const issues: RailIssue[] = [
      makeIssue({ issueId: 'closed-1', number: 10, state: 'CLOSED', statusName: 'Done', subIssuesTotal: 2, subIssuesCompleted: 2 }),
      makeIssue({ issueId: 'done-status-2', number: 11, state: 'OPEN', statusName: 'Done', subIssuesTotal: 3, subIssuesCompleted: 1 }),
      makeIssue({ issueId: 'open-full-1', number: 12, state: 'OPEN', statusName: 'In Review', subIssuesTotal: 5, subIssuesCompleted: 5 }),
      makeIssue({ issueId: 'active-1', number: 13, state: 'OPEN', statusName: 'In Progress', subIssuesTotal: 3, subIssuesCompleted: 2 }),
      makeIssue({ issueId: 'canceled-3', number: 14, state: 'OPEN', statusName: 'Canceled', subIssuesTotal: 2, subIssuesCompleted: 0 }),
      makeIssue({ issueId: 'open-full-2', number: 15, state: 'OPEN', statusName: 'Todo', subIssuesTotal: 1, subIssuesCompleted: 1 }),
      makeIssue({ issueId: 'active-2', number: 16, state: 'OPEN', statusName: 'Todo', subIssuesTotal: 10, subIssuesCompleted: 6 })
    ]

    const milestones = getProjectMilestones(issues)
    expect(milestones.map((m) => m.issue.issueId)).toEqual([
      'active-1',
      'active-2',
      'open-full-1',
      'open-full-2',
      'closed-1',
      'done-status-2',
      'canceled-3'
    ])
  })
})

describe('isMilestoneCompleted', () => {
  it('classifies open unfinished, open 100% done, closed, Done, and Canceled states accurately', () => {
    expect(isMilestoneCompleted(makeNode({ issueId: 'a', number: 1, state: 'OPEN', statusName: 'In Progress' }, 2, 5))).toBe(false)
    expect(isMilestoneCompleted(makeNode({ issueId: 'b', number: 2, state: 'OPEN', statusName: 'Todo' }, 0, 0))).toBe(false)
    expect(isMilestoneCompleted(makeNode({ issueId: 'c', number: 3, state: 'OPEN', statusName: 'In Review' }, 5, 5))).toBe(true)
    expect(isMilestoneCompleted(makeNode({ issueId: 'd', number: 4, state: 'CLOSED', statusName: 'In Progress' }, 1, 3))).toBe(true)
    expect(isMilestoneCompleted(makeNode({ issueId: 'e', number: 5, state: 'OPEN', statusName: 'Done' }, 1, 3))).toBe(true)
    expect(isMilestoneCompleted(makeNode({ issueId: 'f', number: 6, state: 'OPEN', statusName: 'Canceled' }, 0, 2))).toBe(true)
  })
})
