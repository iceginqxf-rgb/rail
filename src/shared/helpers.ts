import type {
  IssueBlockerRef,
  PullRequestClosingIssueRef,
  RailIssue,
  RailProject,
  RailPullRequest
} from './types'

export {
  AGENT_PROVIDER_META,
  extractAgentSessions,
  formatAgentSessionTitle,
  normalizeAgentProvider,
  parseCachedAgentSessions,
  sanitizeAgentUrl
} from './agent-sessions'

export const CANONICAL_STATUS_ORDER = [
  'In Progress',
  'In Review',
  'Todo',
  'Backlog',
  'Done',
  'Canceled'
] as const

export function normalizeStatusKey(name: string): string {
  const n = name.trim().toLowerCase()
  if (n === 'in progress' || n === 'doing') return 'in_progress'
  if (n === 'in review' || n === 'for review' || n === 'review') return 'in_review'
  if (n === 'todo' || n === 'to do') return 'todo'
  if (n === 'backlog') return 'backlog'
  if (n === 'done' || n === 'completed') return 'done'
  if (n === 'canceled' || n === 'cancelled' || n === 'wontfix') return 'canceled'
  return n
}

export function isCompletedStatus(statusName: string): boolean {
  const key = normalizeStatusKey(statusName)
  return key === 'done' || key === 'canceled'
}

export function extractAmpLinks(text: string): string[] {
  if (!text) return []
  const matches = text.match(/https:\/\/ampcode\.com\/(?:threads|spaces)\/[A-Za-z0-9_-]+/g)
  if (!matches) return []
  return Array.from(new Set(matches))
}

export interface IssueTreeNode {
  issue: RailIssue
  children: RailIssue[]
  progressCompleted: number
  progressTotal: number
}

export function buildIssueTreeForProject(issues: RailIssue[]): {
  topLevel: IssueTreeNode[]
  childrenByParent: Map<string, RailIssue[]>
} {
  const byIssueId = new Map<string, RailIssue>()
  for (const issue of issues) {
    byIssueId.set(issue.issueId, issue)
  }

  const childrenByParent = new Map<string, RailIssue[]>()
  const topLevelIssues: RailIssue[] = []

  for (const issue of issues) {
    if (issue.parentIssueId && byIssueId.has(issue.parentIssueId)) {
      const list = childrenByParent.get(issue.parentIssueId) ?? []
      list.push(issue)
      childrenByParent.set(issue.parentIssueId, list)
    } else {
      topLevelIssues.push(issue)
    }
  }

  const topLevel: IssueTreeNode[] = topLevelIssues.map((issue) => {
    const children = childrenByParent.get(issue.issueId) ?? []
    children.sort((a, b) => a.number - b.number)
    const computedCompleted = children.filter(
      (c) => c.state === 'CLOSED' || isCompletedStatus(c.statusName)
    ).length
    const progressTotal = Math.max(issue.subIssuesTotal, children.length)
    const progressCompleted =
      children.length > 0 ? Math.max(issue.subIssuesCompleted, computedCompleted) : issue.subIssuesCompleted

    return {
      issue,
      children,
      progressCompleted,
      progressTotal
    }
  })

  return { topLevel, childrenByParent }
}

export function parseBlockedBy(issue: Pick<RailIssue, 'blockedByJson'>): IssueBlockerRef[] {
  if (!issue.blockedByJson) return []
  try {
    const parsed = JSON.parse(issue.blockedByJson)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (b): b is IssueBlockerRef =>
        Boolean(b && typeof b === 'object' && typeof b.id === 'string' && typeof b.number === 'number')
    )
  } catch {
    return []
  }
}

// These states come from the issue's synced dependency list. Local project
// status changes and optimistic edits do not prove that a blocker has closed.
export function getSyncedOpenBlockers(issue: Pick<RailIssue, 'blockedByJson'>): IssueBlockerRef[] | null {
  try {
    const refs: unknown = JSON.parse(issue.blockedByJson ?? 'null')
    if (!Array.isArray(refs) || !refs.every((ref) => ref && typeof ref.id === 'string' &&
        typeof ref.number === 'number' && (ref.state === 'OPEN' || ref.state === 'CLOSED'))) {
      return null
    }
    return refs.filter((ref) => ref.state === 'OPEN')
  } catch {
    return null
  }
}

export function getDispatchBlockers(issues: RailIssue[], issueId: string): IssueBlockerRef[] | null {
  const copies = issues.filter((issue) => issue.issueId === issueId)
  const blockers = new Map<string, IssueBlockerRef>()
  if (!copies.length) return null
  for (const issue of copies) {
    const open = getSyncedOpenBlockers(issue)
    if (open === null) return null
    for (const blocker of open) blockers.set(blocker.id, blocker)
  }
  return [...blockers.values()]
}

export function confirmedDispatchBlockers(
  openBlockers: IssueBlockerRef[],
  confirmedIds: string[] | undefined
): boolean {
  if (!Array.isArray(confirmedIds)) return false
  const openIds = new Set(openBlockers.map((blocker) => blocker.id))
  const confirmed = new Set(confirmedIds)
  return openIds.size === confirmed.size && [...openIds].every((id) => confirmed.has(id))
}

export function getOpenBlockers(
  issue: Pick<RailIssue, 'blockedByJson'>,
  allIssues?: RailIssue[]
): IssueBlockerRef[] {
  const blockers = parseBlockedBy(issue)
  if (blockers.length === 0) return []
  const liveById = allIssues ? new Map(allIssues.map((i) => [i.issueId, i])) : null
  const result: IssueBlockerRef[] = []
  for (const blocker of blockers) {
    const live = liveById?.get(blocker.id)
    if (live) {
      if (live.state === 'CLOSED' || isCompletedStatus(live.statusName)) {
        continue
      }
      result.push({
        ...blocker,
        title: live.title || blocker.title,
        state: live.state,
        url: live.url || blocker.url,
        repoNameWithOwner: live.repoNameWithOwner || blocker.repoNameWithOwner
      })
    } else if (blocker.state === 'OPEN') {
      result.push(blocker)
    }
  }
  return result
}

export function statusSortRank(statusName: string): number {
  const key = normalizeStatusKey(statusName)
  switch (key) {
    case 'in_progress':
      return 0
    case 'in_review':
      return 1
    case 'todo':
      return 2
    case 'backlog':
      return 3
    case 'done':
      return 4
    case 'canceled':
      return 5
    default:
      return 3.5
  }
}

const CLOSING_KEYWORD_RE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#(\d+)\b/gi
const BRANCH_ISSUE_RE = /(?:^|[/_-])issue[-_/](\d+)(?=$|[^0-9])/i

/**
 * Resolve all Issues associated with a PR by combining GitHub's native
 * `closingIssuesReferences` with fallback parsing of `Closes #N` in PR body
 * and `issue-N` in branch name (crucial for stacked PRs not targeting default branch).
 */
export function resolvePrLinkedIssues(
  pr: Pick<RailPullRequest, 'repoNameWithOwner' | 'body' | 'headRefName' | 'closingIssues'>,
  allIssues: RailIssue[]
): PullRequestClosingIssueRef[] {
  const byKey = new Map<string, PullRequestClosingIssueRef>()
  const defaultRepoLower = (pr.repoNameWithOwner || '').toLowerCase()

  const addRef = (ref: PullRequestClosingIssueRef) => {
    const repoKey = (ref.repoNameWithOwner || pr.repoNameWithOwner || '').toLowerCase()
    const key = `${repoKey}#${ref.number}`
    if (!byKey.has(key)) {
      byKey.set(key, ref)
    }
  }

  for (const ci of pr.closingIssues ?? []) {
    addRef(ci)
  }

  const issueLookup = new Map<string, RailIssue>()
  for (const iss of allIssues) {
    const k = `${(iss.repoNameWithOwner || '').toLowerCase()}#${iss.number}`
    if (!issueLookup.has(k)) {
      issueLookup.set(k, iss)
    }
  }

  const candidatePairs: Array<{ repoLower: string; number: number }> = []
  if (pr.body) {
    CLOSING_KEYWORD_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = CLOSING_KEYWORD_RE.exec(pr.body)) !== null) {
      const num = Number(match[2])
      if (!Number.isFinite(num) || num <= 0) continue
      const repoLower = (match[1] || pr.repoNameWithOwner || '').toLowerCase()
      if (repoLower) candidatePairs.push({ repoLower, number: num })
    }
  }
  if (pr.headRefName) {
    const branchMatch = BRANCH_ISSUE_RE.exec(pr.headRefName)
    if (branchMatch && defaultRepoLower) {
      const num = Number(branchMatch[1])
      if (Number.isFinite(num) && num > 0) {
        candidatePairs.push({ repoLower: defaultRepoLower, number: num })
      }
    }
  }

  for (const pair of candidatePairs) {
    const key = `${pair.repoLower}#${pair.number}`
    if (byKey.has(key)) continue
    const matched = issueLookup.get(key)
    if (matched) {
      addRef({
        id: matched.issueId,
        number: matched.number,
        title: matched.title,
        state: matched.state,
        url: matched.url,
        repoNameWithOwner: matched.repoNameWithOwner
      })
    }
  }

  return Array.from(byKey.values()).sort((a, b) => a.number - b.number)
}

/**
 * Resolve which Projects a PR belongs to: prefers projects containing any
 * linked closing issue, falling back to projects matching the PR's repository.
 */
export function resolvePrProjects(
  pr: Pick<RailPullRequest, 'repoNameWithOwner'>,
  linkedIssues: PullRequestClosingIssueRef[],
  allProjects: RailProject[],
  allIssues: RailIssue[]
): RailProject[] {
  const projectById = new Map<string, RailProject>()
  for (const p of allProjects) {
    projectById.set(p.id, p)
  }

  const matched = new Map<string, RailProject>()
  const addProjectId = (projectId: string) => {
    const proj = projectById.get(projectId)
    if (proj && !proj.closed && !matched.has(proj.id)) {
      matched.set(proj.id, proj)
    }
  }

  if (linkedIssues.length > 0) {
    const linkedIssueIds = new Set(linkedIssues.map((ci) => ci.id))
    const linkedRepoNums = new Set(
      linkedIssues.map((ci) => `${(ci.repoNameWithOwner || '').toLowerCase()}#${ci.number}`)
    )
    for (const iss of allIssues) {
      if (
        linkedIssueIds.has(iss.issueId) ||
        linkedRepoNums.has(`${(iss.repoNameWithOwner || '').toLowerCase()}#${iss.number}`)
      ) {
        addProjectId(iss.projectId)
      }
    }
  }

  if (matched.size === 0 && pr.repoNameWithOwner) {
    const repoLower = pr.repoNameWithOwner.toLowerCase()
    for (const p of allProjects) {
      if (p.defaultRepoNameWithOwner?.toLowerCase() === repoLower) {
        addProjectId(p.id)
      }
    }
    if (matched.size === 0) {
      for (const iss of allIssues) {
        if (iss.repoNameWithOwner?.toLowerCase() === repoLower) {
          addProjectId(iss.projectId)
        }
      }
    }
  }

  return Array.from(matched.values())
}

export function isBotPullRequest(pr: Pick<RailPullRequest, 'authorLogin'>): boolean {
  const login = (pr.authorLogin || '').trim().toLowerCase()
  if (!login) return false
  return (
    login === 'dependabot' ||
    login === 'renovate' ||
    login === 'github-actions' ||
    login.endsWith('[bot]')
  )
}


export function isPullRequestHeadOid(oid: unknown): oid is string {
  return typeof oid === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(oid) && !/^0+$/.test(oid)
}
