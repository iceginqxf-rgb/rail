import { describe, expect, it } from 'vitest'
import {
  applyIssueFilters,
  compareIssuesWithDisplay,
  isWithinCompletedWindow,
  matchesIssueFilter,
  type IssueFilterCondition
} from '../src/shared/issue-filters'
import type { RailIssue } from '../src/shared/types'

const NOW_MS = Date.parse('2026-12-05T12:00:00.000Z')
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

function isoAgo(ms: number): string {
  return new Date(NOW_MS - ms).toISOString()
}

function makeIssue(overrides: Partial<RailIssue> = {}): RailIssue {
  const num = overrides.number ?? 1
  return {
    projectItemId: `item-${num}`,
    issueId: `issue-${num}`,
    projectId: 'proj-1',
    accountLogin: 'octocat',
    repoId: 'repo-1',
    repoNameWithOwner: 'acme/demo-app',
    number: num,
    title: `Sample issue #${num}`,
    body: '',
    url: `https://github.com/acme/demo-app/issues/${num}`,
    state: 'OPEN',
    stateReason: null,
    statusOptionId: 'st-todo',
    statusName: 'Todo',
    priorityOptionId: null,
    priorityName: null,
    parentIssueId: null,
    subIssuesTotal: 0,
    subIssuesCompleted: 0,
    commentsCount: 0,
    labelsJson: '[]',
    assigneesJson: '[]',
    updatedAt: isoAgo(2 * HOUR_MS),
    pendingSync: false,
    ...overrides
  }
}

function cond(
  field: IssueFilterCondition['field'],
  value: string,
  operator: IssueFilterCondition['operator'] = 'is'
): IssueFilterCondition {
  return { id: `${field}:${operator}:${value}`, field, operator, value }
}

describe('issue-filters engine', () => {
  it('evaluates isWithinCompletedWindow for all window presets', () => {
    const sixHoursAgo = isoAgo(6 * HOUR_MS)
    const threeDaysAgo = isoAgo(3 * DAY_MS)
    const fifteenDaysAgo = isoAgo(15 * DAY_MS)
    const fortyDaysAgo = isoAgo(40 * DAY_MS)

    expect(isWithinCompletedWindow(fortyDaysAgo, 'all', NOW_MS)).toBe(true)
    expect(isWithinCompletedWindow(sixHoursAgo, 'hide', NOW_MS)).toBe(false)

    expect(isWithinCompletedWindow(sixHoursAgo, 'day', NOW_MS)).toBe(true)
    expect(isWithinCompletedWindow(threeDaysAgo, 'day', NOW_MS)).toBe(false)

    expect(isWithinCompletedWindow(threeDaysAgo, 'week', NOW_MS)).toBe(true)
    expect(isWithinCompletedWindow(fifteenDaysAgo, 'week', NOW_MS)).toBe(false)

    expect(isWithinCompletedWindow(fifteenDaysAgo, 'month', NOW_MS)).toBe(true)
    expect(isWithinCompletedWindow(fortyDaysAgo, 'month', NOW_MS)).toBe(false)

    expect(isWithinCompletedWindow('not-a-date', 'week', NOW_MS)).toBe(false)
  })

  it('matches all 10 filter fields with both is and is_not operators', () => {
    const issueWithMeta = makeIssue({
      number: 42,
      title: 'Fix OAuth callback redirect',
      body: 'Browser login fails when port is custom.',
      repoNameWithOwner: 'acme/web-client',
      statusName: 'In Review',
      priorityName: 'High',
      parentIssueId: 'issue-10',
      subIssuesTotal: 3,
      assigneesJson: JSON.stringify([{ login: 'alice', avatarUrl: 'https://example.com/a.png' }]),
      labelsJson: JSON.stringify([{ name: 'bug', color: 'd73a4a' }]),
      agentSessionsJson: JSON.stringify([
        {
          provider: 'claude_code',
          label: 'Claude Code',
          status: 'review',
          source: 'structured'
        }
      ]),
      updatedAt: isoAgo(5 * DAY_MS)
    })

    const plainIssue = makeIssue({
      number: 7,
      title: 'Initial backlog cleanup',
      statusName: 'Backlog',
      priorityName: null,
      subIssuesTotal: 0,
      updatedAt: isoAgo(45 * DAY_MS)
    })

    // 1. status
    expect(matchesIssueFilter(issueWithMeta, cond('status', 'In Review'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('status', 'In Review', 'is_not'), NOW_MS)).toBe(
      false
    )

    // 2. priority (normalized + __none__)
    expect(matchesIssueFilter(issueWithMeta, cond('priority', 'high'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(plainIssue, cond('priority', '__none__'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('priority', '__none__', 'is_not'), NOW_MS)).toBe(
      true
    )

    // 3. assignee (login + __unassigned__)
    expect(matchesIssueFilter(issueWithMeta, cond('assignee', 'ALICE'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(plainIssue, cond('assignee', '__unassigned__'), NOW_MS)).toBe(true)
    expect(
      matchesIssueFilter(issueWithMeta, cond('assignee', '__unassigned__', 'is_not'), NOW_MS)
    ).toBe(true)

    // 4. agent (provider, __any__, __none__)
    expect(matchesIssueFilter(issueWithMeta, cond('agent', 'claude_code'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('agent', '__any__'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(plainIssue, cond('agent', '__none__'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('agent', 'codex', 'is_not'), NOW_MS)).toBe(true)

    // 5. agent_status
    expect(matchesIssueFilter(issueWithMeta, cond('agent_status', 'review'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('agent_status', 'running'), NOW_MS)).toBe(false)

    // 6. label (name + __nolabel__)
    expect(matchesIssueFilter(issueWithMeta, cond('label', 'Bug'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(plainIssue, cond('label', '__nolabel__'), NOW_MS)).toBe(true)
    expect(
      matchesIssueFilter(plainIssue, cond('label', '__nolabel__', 'is_not'), NOW_MS)
    ).toBe(false)

    // 7. issue_type (parent, sub_issue, has_sub_issues)
    expect(matchesIssueFilter(plainIssue, cond('issue_type', 'parent'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('issue_type', 'sub_issue'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('issue_type', 'has_sub_issues'), NOW_MS)).toBe(
      true
    )

    // 8. repo
    expect(matchesIssueFilter(issueWithMeta, cond('repo', 'ACME/web-client'), NOW_MS)).toBe(true)
    expect(
      matchesIssueFilter(plainIssue, cond('repo', 'acme/web-client', 'is_not'), NOW_MS)
    ).toBe(true)

    // 9. updated (24h, 7d, 30d)
    expect(matchesIssueFilter(issueWithMeta, cond('updated', '24h'), NOW_MS)).toBe(false)
    expect(matchesIssueFilter(issueWithMeta, cond('updated', '7d'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(plainIssue, cond('updated', '30d'), NOW_MS)).toBe(false)

    // 10. content (title, #number, body, repo)
    expect(matchesIssueFilter(issueWithMeta, cond('content', 'oauth'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('content', '#42'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('content', 'custom'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('content', 'web-client'), NOW_MS)).toBe(true)
    expect(matchesIssueFilter(issueWithMeta, cond('content', 'missing', 'is_not'), NOW_MS)).toBe(
      true
    )
  })

  it('composes filters with AND logic and computes hiddenByFiltersCount after completed window', () => {
    const openMatch = makeIssue({
      number: 1,
      statusName: 'In Progress',
      priorityName: 'High',
      repoNameWithOwner: 'acme/app'
    })
    const openFilteredOut = makeIssue({
      number: 2,
      statusName: 'Todo',
      priorityName: 'Low',
      repoNameWithOwner: 'acme/app'
    })
    const recentDone = makeIssue({
      number: 3,
      state: 'CLOSED',
      statusName: 'Done',
      priorityName: 'High',
      updatedAt: isoAgo(2 * DAY_MS)
    })
    const oldDone = makeIssue({
      number: 4,
      state: 'CLOSED',
      statusName: 'Done',
      priorityName: 'High',
      updatedAt: isoAgo(20 * DAY_MS)
    })

    const issues = [openMatch, openFilteredOut, recentDone, oldDone]

    // completedWindow = 'week' drops oldDone (remaining pool size = 3)
    const res = applyIssueFilters(
      issues,
      [cond('priority', 'high'), cond('status', 'Done', 'is_not')],
      'week',
      true,
      NOW_MS
    )

    expect(res.matched.map((i) => i.number)).toEqual([1])
    // Only openFilteredOut (#2) and recentDone (#3) were inside the 7-day window and excluded by filters
    expect(res.hiddenByFiltersCount).toBe(2)

    // With applyCompletedWindow = false, oldDone stays eligible and is excluded by status != Done -> hidden = 3
    const resAll = applyIssueFilters(
      issues,
      [cond('priority', 'high'), cond('status', 'Done', 'is_not')],
      'hide',
      false,
      NOW_MS
    )
    expect(resAll.matched.map((i) => i.number)).toEqual([1])
    expect(resAll.hiddenByFiltersCount).toBe(3)
  })

  it('sorts issues by priority, updated, number, direction, and orderCompletedByRecency', () => {
    const urgentOlder = makeIssue({
      number: 10,
      priorityName: 'Urgent',
      updatedAt: isoAgo(10 * HOUR_MS)
    })
    const highNewer = makeIssue({
      number: 25,
      priorityName: 'High',
      updatedAt: isoAgo(1 * HOUR_MS)
    })
    const doneOlder = makeIssue({
      number: 30,
      state: 'CLOSED',
      statusName: 'Done',
      priorityName: 'Urgent',
      updatedAt: isoAgo(5 * DAY_MS)
    })
    const doneNewer = makeIssue({
      number: 5,
      state: 'CLOSED',
      statusName: 'Done',
      priorityName: 'Low',
      updatedAt: isoAgo(1 * DAY_MS)
    })

    // Priority asc / desc
    expect(
      [highNewer, urgentOlder].sort((a, b) => compareIssuesWithDisplay(a, b, 'priority', 'asc')).map((i) => i.number)
    ).toEqual([10, 25])
    expect(
      [highNewer, urgentOlder].sort((a, b) => compareIssuesWithDisplay(a, b, 'priority', 'desc')).map((i) => i.number)
    ).toEqual([25, 10])

    // Number asc (newest issue number first) vs desc
    expect(
      [urgentOlder, highNewer].sort((a, b) => compareIssuesWithDisplay(a, b, 'number', 'asc')).map((i) => i.number)
    ).toEqual([25, 10])
    expect(
      [urgentOlder, highNewer].sort((a, b) => compareIssuesWithDisplay(a, b, 'number', 'desc')).map((i) => i.number)
    ).toEqual([10, 25])

    // Updated asc (most recent first) vs desc (oldest first)
    expect(
      [urgentOlder, highNewer].sort((a, b) => compareIssuesWithDisplay(a, b, 'updated', 'asc')).map((i) => i.number)
    ).toEqual([25, 10])
    expect(
      [urgentOlder, highNewer].sort((a, b) => compareIssuesWithDisplay(a, b, 'updated', 'desc')).map((i) => i.number)
    ).toEqual([10, 25])

    // orderCompletedByRecency: active first according to ordering, then completed sorted newest-first
    const mixed = [doneOlder, highNewer, doneNewer, urgentOlder]
    const ordered = mixed.sort((a, b) =>
      compareIssuesWithDisplay(a, b, 'priority', 'asc', true)
    )
    expect(ordered.map((i) => i.number)).toEqual([10, 25, 5, 30])
  })
})
