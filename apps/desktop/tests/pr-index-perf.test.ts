import { describe, expect, it } from 'vitest'
import {
  buildIssueByIdMap,
  buildIssuePullRequestsIndex,
  buildIssueRepoNumberLookup,
  buildPrProjectIndex,
  EMPTY_PULL_REQUESTS,
  getOpenBlockers,
  lookupIssuePullRequests,
  resolvePrLinkedIssues,
  resolvePrProjects
} from '../src/shared/helpers'
import type { RailIssue, RailLinkedPR, RailProject, RailPullRequest } from '../src/shared/types'

function makeIssue(overrides: Partial<RailIssue> & { issueId: string; number: number }): RailIssue {
  return {
    projectItemId: `PVTI_${overrides.issueId}`,
    projectId: 'PVT_1',
    accountLogin: 'acme-user',
    repoId: 'R_1',
    repoNameWithOwner: 'acme/app',
    title: `Issue #${overrides.number}`,
    body: '',
    state: 'OPEN',
    stateReason: null,
    statusOptionId: 'todo',
    statusName: 'Todo',
    priorityOptionId: null,
    priorityName: null,
    labelsJson: '[]',
    assigneesJson: '[]',
    url: `https://github.com/acme/app/issues/${overrides.number}`,
    commentsCount: 0,
    updatedAt: '2026-12-01T00:00:00Z',
    pendingSync: false,
    parentIssueId: null,
    subIssuesTotal: 0,
    subIssuesCompleted: 0,
    blockedByJson: '[]',
    agentSessionsJson: '[]',
    ...overrides
  }
}

function makePr(overrides: Partial<RailPullRequest> & { id: string; number: number }): RailPullRequest {
  return {
    accountLogin: 'acme-user',
    repoNameWithOwner: 'acme/app',
    title: `PR #${overrides.number}`,
    body: '',
    url: `https://github.com/acme/app/pull/${overrides.number}`,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefName: `feat/pr-${overrides.number}`,
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    reviewDecision: null,
    checksState: 'SUCCESS',
    authorLogin: 'acme-user',
    authorAvatarUrl: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    mergedAt: null,
    closingIssues: [],
    agentSessions: [],
    ...overrides
  }
}

describe('precomputed PR & blocker index helpers', () => {
  it('getOpenBlockers with buildIssueByIdMap matches array scan', () => {
    const issues: RailIssue[] = [
      makeIssue({ issueId: 'I_DONE', number: 1, state: 'OPEN', statusName: 'Done' }),
      makeIssue({ issueId: 'I_OPEN', number: 2, state: 'OPEN', statusName: 'In Progress', title: 'Live Open' }),
      makeIssue({
        issueId: 'I_TARGET',
        number: 3,
        blockedByJson: JSON.stringify([
          { id: 'I_DONE', number: 1, title: 'Done', state: 'OPEN', url: '', repoNameWithOwner: 'acme/app' },
          { id: 'I_OPEN', number: 2, title: 'Stale', state: 'OPEN', url: '', repoNameWithOwner: 'acme/app' },
          { id: 'I_EXT_OPEN', number: 99, title: 'External', state: 'OPEN', url: '', repoNameWithOwner: 'acme/ext' },
          { id: 'I_EXT_CLOSED', number: 100, title: 'Closed', state: 'CLOSED', url: '', repoNameWithOwner: 'acme/ext' }
        ])
      })
    ]

    const issueById = buildIssueByIdMap(issues)
    const fromArray = getOpenBlockers(issues[2], issues)
    const fromMap = getOpenBlockers(issues[2], issueById)

    expect(fromMap).toEqual(fromArray)
    expect(fromMap.map((b) => b.number)).toEqual([2, 99])
    expect(fromMap[0].title).toBe('Live Open')
  })

  it('resolvePrLinkedIssues and resolvePrProjects with precomputed indexes match unindexed behavior', () => {
    const issues: RailIssue[] = [
      makeIssue({ issueId: 'I_10', number: 10, projectId: 'PVT_A', repoNameWithOwner: 'acme/app' }),
      makeIssue({ issueId: 'I_20', number: 20, projectId: 'PVT_B', repoNameWithOwner: 'acme/other' })
    ]
    const projects = [
      { id: 'PVT_A', title: 'Project A', closed: false, defaultRepoNameWithOwner: 'acme/app' },
      { id: 'PVT_B', title: 'Project B', closed: false, defaultRepoNameWithOwner: 'acme/other' },
      { id: 'PVT_C', title: 'Closed C', closed: true, defaultRepoNameWithOwner: 'acme/app' }
    ] as RailProject[]

    const prs: RailPullRequest[] = [
      makePr({
        id: 'PR_1',
        number: 101,
        repoNameWithOwner: 'acme/app',
        body: 'Stacked PR\nCloses #10',
        closingIssues: []
      }),
      makePr({
        id: 'PR_2',
        number: 102,
        repoNameWithOwner: 'acme/other',
        headRefName: 'rail/issue-20',
        closingIssues: []
      }),
      makePr({
        id: 'PR_3',
        number: 103,
        repoNameWithOwner: 'acme/app',
        body: '',
        headRefName: 'chore/bump-deps',
        closingIssues: [
          {
            id: 'I_10',
            number: 10,
            title: 'Issue #10',
            state: 'OPEN',
            url: 'https://github.com/acme/app/issues/10',
            repoNameWithOwner: 'acme/app'
          }
        ]
      })
    ]

    const issueLookup = buildIssueRepoNumberLookup(issues)
    const prProjectIndex = buildPrProjectIndex(projects, issues)

    for (const pr of prs) {
      const linkedUnindexed = resolvePrLinkedIssues(pr, issues)
      const linkedIndexed = resolvePrLinkedIssues(pr, issues, issueLookup)
      expect(linkedIndexed).toEqual(linkedUnindexed)

      const projectsUnindexed = resolvePrProjects(pr, linkedUnindexed, projects, issues)
      const projectsIndexed = resolvePrProjects(pr, linkedIndexed, projects, issues, prProjectIndex)
      expect(projectsIndexed).toEqual(projectsUnindexed)

      const fallbackProjectsUnindexed = resolvePrProjects(pr, [], projects, issues)
      const fallbackProjectsIndexed = resolvePrProjects(pr, [], projects, issues, prProjectIndex)
      expect(fallbackProjectsIndexed).toEqual(fallbackProjectsUnindexed)
    }
  })

  it('buildIssuePullRequestsIndex + lookupIssuePullRequests resolves, deduplicates, merges fallbacks, and sorts', () => {
    const issues: RailIssue[] = [
      makeIssue({ issueId: 'I_1', number: 1, repoNameWithOwner: 'acme/app' }),
      makeIssue({ issueId: 'I_2', number: 2, repoNameWithOwner: 'acme/app' }),
      makeIssue({ issueId: 'I_3', number: 3, repoNameWithOwner: 'acme/app' })
    ]

    const prs: RailPullRequest[] = [
      makePr({
        id: 'PR_MERGED',
        number: 50,
        state: 'MERGED',
        mergedAt: '2026-12-01T01:00:00Z',
        closingIssues: [{ id: 'I_1', number: 1, title: 'Issue #1', state: 'OPEN', url: '', repoNameWithOwner: 'acme/app' }]
      }),
      makePr({
        id: 'PR_DRAFT',
        number: 52,
        state: 'OPEN',
        isDraft: true,
        body: 'Fixes #1'
      }),
      makePr({
        id: 'PR_OPEN_NEW',
        number: 55,
        state: 'OPEN',
        isDraft: false,
        headRefName: 'fix/issue-1',
        closingIssues: [{ id: 'I_1', number: 1, title: 'Issue #1', state: 'OPEN', url: '', repoNameWithOwner: 'acme/app' }]
      }),
      makePr({
        id: 'PR_CLOSED',
        number: 40,
        state: 'CLOSED',
        body: 'Closes #1'
      })
    ]

    const linkedFallbacks: Record<string, RailLinkedPR[]> = {
      I_1: [
        {
          id: 'PR_OPEN_NEW',
          number: 55,
          title: 'PR #55',
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          url: '',
          headRefName: 'fix/issue-1',
          headRefOid: 'a'.repeat(40),
          baseRefName: 'main',
          additions: 1,
          deletions: 1,
          changedFiles: 1,
          reviewDecision: null,
          checksState: null,
          authorLogin: 'acme-user',
          authorAvatarUrl: '',
          mergedAt: null
        },
        {
          id: 'PR_EXTRA_LINKED',
          number: 60,
          title: 'PR #60',
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          url: '',
          headRefName: 'feat/extra',
          headRefOid: 'b'.repeat(40),
          baseRefName: 'main',
          additions: 2,
          deletions: 0,
          changedFiles: 1,
          reviewDecision: null,
          checksState: 'SUCCESS',
          authorLogin: 'acme-user',
          authorAvatarUrl: '',
          mergedAt: null
        }
      ]
    }

    const index = buildIssuePullRequestsIndex(prs, issues)
    const i1Prs = lookupIssuePullRequests(issues[0], index, linkedFallbacks)
    expect(i1Prs.map((p) => p.id)).toEqual([
      'PR_EXTRA_LINKED',
      'PR_OPEN_NEW',
      'PR_DRAFT',
      'PR_MERGED',
      'PR_CLOSED'
    ])

    const i3Prs = lookupIssuePullRequests(issues[2], index, linkedFallbacks)
    expect(i3Prs).toBe(EMPTY_PULL_REQUESTS)
  })

  it('handles 1,500 issues (650 visible) and 300 PRs with large bodies well under 500ms', () => {
    const totalIssues = 1500
    const visibleCount = 650
    const totalPrs = 300
    const padding = 'Line of PR description text without closing references.\n'.repeat(60) // ~3.3KB

    const projects = Array.from({ length: 10 }, (_, idx) => ({
      id: `PVT_${idx}`,
      title: `Project ${idx}`,
      closed: false,
      defaultRepoNameWithOwner: `acme/repo-${idx % 3}`
    })) as RailProject[]

    const issues: RailIssue[] = Array.from({ length: totalIssues }, (_, idx) => {
      const projectIdx = idx < visibleCount ? 0 : (idx % 9) + 1
      return makeIssue({
        issueId: `I_${idx + 1}`,
        number: idx + 1,
        projectId: `PVT_${projectIdx}`,
        repoNameWithOwner: `acme/repo-${projectIdx % 3}`,
        blockedByJson:
          idx % 5 === 0 && idx > 0
            ? JSON.stringify([
                {
                  id: `I_${idx}`,
                  number: idx,
                  title: `Blocker ${idx}`,
                  state: 'OPEN',
                  url: '',
                  repoNameWithOwner: `acme/repo-${(idx - 1) % 3}`
                }
              ])
            : '[]'
      })
    })

    const prs: RailPullRequest[] = Array.from({ length: totalPrs }, (_, idx) => {
      const issueNum = (idx % visibleCount) + 1
      return makePr({
        id: `PR_${idx + 1}`,
        number: 1000 + idx,
        repoNameWithOwner: 'acme/repo-0',
        body: `${padding}\nCloses #${issueNum}\n`,
        headRefName: `feat/issue-${issueNum}`
      })
    })

    const visibleIssues = issues.slice(0, visibleCount)

    const t0 = performance.now()
    const issueById = buildIssueByIdMap(issues)
    const issueLookup = buildIssueRepoNumberLookup(issues)
    const issuePrIndex = buildIssuePullRequestsIndex(prs, issues, issueLookup)
    const prProjectIndex = buildPrProjectIndex(projects, issues)

    let linkedMatches = 0
    for (const iss of visibleIssues) {
      linkedMatches += lookupIssuePullRequests(iss, issuePrIndex, {}).length
      getOpenBlockers(iss, issueById)
    }
    for (const pr of prs) {
      const linked = resolvePrLinkedIssues(pr, issues, issueLookup)
      resolvePrProjects(pr, linked, projects, issues, prProjectIndex)
    }
    const elapsedMs = performance.now() - t0

    expect(linkedMatches).toBe(totalPrs)
    expect(elapsedMs).toBeLessThan(500)
  })
})
