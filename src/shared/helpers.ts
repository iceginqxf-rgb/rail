import type {
  IssueBlockerRef,
  PullRequestClosingIssueRef,
  RailIssue,
  RailLinkedPR,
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

export function isMilestoneCompleted(node: IssueTreeNode): boolean {
  return (
    node.issue.state === 'CLOSED' ||
    isCompletedStatus(node.issue.statusName) ||
    (node.progressTotal > 0 && node.progressCompleted >= node.progressTotal)
  )
}

export function getProjectMilestones(issues: RailIssue[]): IssueTreeNode[] {
  const rank = (node: IssueTreeNode): number => {
    const closed = node.issue.state === 'CLOSED' || isCompletedStatus(node.issue.statusName)
    if (closed) return 2
    const allSubIssuesDone = node.progressTotal > 0 && node.progressCompleted >= node.progressTotal
    return allSubIssuesDone ? 1 : 0
  }

  return buildIssueTreeForProject(issues)
    .topLevel.filter((n) => n.progressTotal > 0 || n.children.length > 0)
    .sort((a, b) => rank(a) - rank(b))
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

export function buildIssueByIdMap(allIssues: RailIssue[]): Map<string, RailIssue> {
  const map = new Map<string, RailIssue>()
  for (const issue of allIssues) {
    map.set(issue.issueId, issue)
  }
  return map
}

export function buildIssueRepoNumberLookup(allIssues: RailIssue[]): Map<string, RailIssue> {
  const map = new Map<string, RailIssue>()
  for (const iss of allIssues) {
    const k = `${(iss.repoNameWithOwner || '').toLowerCase()}#${iss.number}`
    if (!map.has(k)) {
      map.set(k, iss)
    }
  }
  return map
}

export function getOpenBlockers(
  issue: Pick<RailIssue, 'blockedByJson'>,
  allIssues?: RailIssue[] | ReadonlyMap<string, RailIssue>
): IssueBlockerRef[] {
  const blockers = parseBlockedBy(issue)
  if (blockers.length === 0) return []
  const liveById = allIssues
    ? allIssues instanceof Map || typeof (allIssues as ReadonlyMap<string, RailIssue>).get === 'function'
      ? (allIssues as ReadonlyMap<string, RailIssue>)
      : buildIssueByIdMap(allIssues as RailIssue[])
    : null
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
  allIssues: RailIssue[],
  precomputedIssueLookup?: ReadonlyMap<string, RailIssue>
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

  if (candidatePairs.length > 0) {
    const issueLookup = precomputedIssueLookup ?? buildIssueRepoNumberLookup(allIssues)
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
  }

  return Array.from(byKey.values()).sort((a, b) => a.number - b.number)
}

export interface PrProjectIndex {
  projectById: Map<string, RailProject>
  projectIdsByIssueId: Map<string, string[]>
  projectIdsByRepoNum: Map<string, string[]>
  defaultProjectIdsByRepo: Map<string, string[]>
  issueProjectIdsByRepo: Map<string, string[]>
}

function appendUniqueMapList(map: Map<string, string[]>, key: string, value: string): void {
  if (!key || !value) return
  let list = map.get(key)
  if (!list) {
    list = [value]
    map.set(key, list)
  } else if (!list.includes(value)) {
    list.push(value)
  }
}

export function buildPrProjectIndex(allProjects: RailProject[], allIssues: RailIssue[]): PrProjectIndex {
  const projectById = new Map<string, RailProject>()
  const defaultProjectIdsByRepo = new Map<string, string[]>()
  for (const p of allProjects) {
    projectById.set(p.id, p)
    if (p.defaultRepoNameWithOwner) {
      appendUniqueMapList(defaultProjectIdsByRepo, p.defaultRepoNameWithOwner.toLowerCase(), p.id)
    }
  }

  const projectIdsByIssueId = new Map<string, string[]>()
  const projectIdsByRepoNum = new Map<string, string[]>()
  const issueProjectIdsByRepo = new Map<string, string[]>()

  for (const iss of allIssues) {
    if (iss.issueId) {
      appendUniqueMapList(projectIdsByIssueId, iss.issueId, iss.projectId)
    }
    const repoLower = (iss.repoNameWithOwner || '').toLowerCase()
    appendUniqueMapList(projectIdsByRepoNum, `${repoLower}#${iss.number}`, iss.projectId)
    if (repoLower) {
      appendUniqueMapList(issueProjectIdsByRepo, repoLower, iss.projectId)
    }
  }

  return {
    projectById,
    projectIdsByIssueId,
    projectIdsByRepoNum,
    defaultProjectIdsByRepo,
    issueProjectIdsByRepo
  }
}

/**
 * Resolve which Projects a PR belongs to: prefers projects containing any
 * linked closing issue, falling back to projects matching the PR's repository.
 */
export function resolvePrProjects(
  pr: Pick<RailPullRequest, 'repoNameWithOwner'>,
  linkedIssues: PullRequestClosingIssueRef[],
  allProjects: RailProject[],
  allIssues: RailIssue[],
  precomputedIndex?: PrProjectIndex
): RailProject[] {
  if (precomputedIndex) {
    const matched = new Map<string, RailProject>()
    const addProjectIds = (ids: string[] | undefined) => {
      if (!ids) return
      for (const projectId of ids) {
        const proj = precomputedIndex.projectById.get(projectId)
        if (proj && !proj.closed && !matched.has(proj.id)) {
          matched.set(proj.id, proj)
        }
      }
    }

    if (linkedIssues.length > 0) {
      for (const ci of linkedIssues) {
        addProjectIds(precomputedIndex.projectIdsByIssueId.get(ci.id))
        const repoNumKey = `${(ci.repoNameWithOwner || '').toLowerCase()}#${ci.number}`
        addProjectIds(precomputedIndex.projectIdsByRepoNum.get(repoNumKey))
      }
    }

    if (matched.size === 0 && pr.repoNameWithOwner) {
      const repoLower = pr.repoNameWithOwner.toLowerCase()
      addProjectIds(precomputedIndex.defaultProjectIdsByRepo.get(repoLower))
      if (matched.size === 0) {
        addProjectIds(precomputedIndex.issueProjectIdsByRepo.get(repoLower))
      }
    }

    return Array.from(matched.values())
  }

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

export function prSortRank(pr: Pick<RailPullRequest, 'state' | 'isDraft'>): number {
  if (pr.state === 'OPEN' && !pr.isDraft) return 0
  if (pr.state === 'OPEN' && pr.isDraft) return 1
  if (pr.state === 'MERGED') return 2
  return 3
}

export interface IssuePullRequestsIndex {
  byIssueId: Map<string, RailPullRequest[]>
  byRepoNum: Map<string, RailPullRequest[]>
}

export const EMPTY_PULL_REQUESTS: RailPullRequest[] = []

function appendPrBucket(map: Map<string, RailPullRequest[]>, key: string, pr: RailPullRequest): void {
  if (!key) return
  let list = map.get(key)
  if (!list) {
    list = [pr]
    map.set(key, list)
  } else {
    list.push(pr)
  }
}

export function buildIssuePullRequestsIndex(
  allPullRequests: RailPullRequest[],
  allIssues: RailIssue[],
  precomputedIssueLookup?: ReadonlyMap<string, RailIssue>
): IssuePullRequestsIndex {
  const byIssueId = new Map<string, RailPullRequest[]>()
  const byRepoNum = new Map<string, RailPullRequest[]>()
  if (allPullRequests.length === 0) {
    return { byIssueId, byRepoNum }
  }

  const issueLookup = precomputedIssueLookup ?? buildIssueRepoNumberLookup(allIssues)

  for (const pr of allPullRequests) {
    const linked = resolvePrLinkedIssues(pr, allIssues, issueLookup)
    const seenIds = new Set<string>()
    const seenRepoNums = new Set<string>()

    for (const ci of pr.closingIssues ?? []) {
      if (ci.id) seenIds.add(ci.id)
    }
    for (const ci of linked) {
      if (ci.id) seenIds.add(ci.id)
      const repoNumKey = `${(ci.repoNameWithOwner || pr.repoNameWithOwner || '').toLowerCase()}#${ci.number}`
      seenRepoNums.add(repoNumKey)
    }

    for (const issueId of seenIds) {
      appendPrBucket(byIssueId, issueId, pr)
    }
    for (const repoNumKey of seenRepoNums) {
      appendPrBucket(byRepoNum, repoNumKey, pr)
    }
  }

  return { byIssueId, byRepoNum }
}

export function lookupIssuePullRequests(
  issue: Pick<RailIssue, 'issueId' | 'number' | 'accountLogin' | 'repoNameWithOwner' | 'updatedAt'>,
  index: IssuePullRequestsIndex,
  linkedPrsByIssueId: Record<string, RailLinkedPR[]>
): RailPullRequest[] {
  const byIdList = index.byIssueId.get(issue.issueId)
  const repoNumKey = `${(issue.repoNameWithOwner || '').toLowerCase()}#${issue.number}`
  const byRepoNumList = index.byRepoNum.get(repoNumKey)
  const fallbackLinked = linkedPrsByIssueId[issue.issueId]

  if (
    (!byIdList || byIdList.length === 0) &&
    (!byRepoNumList || byRepoNumList.length === 0) &&
    (!fallbackLinked || fallbackLinked.length === 0)
  ) {
    return EMPTY_PULL_REQUESTS
  }

  const byId = new Map<string, RailPullRequest>()
  if (byIdList) {
    for (const pr of byIdList) byId.set(pr.id, pr)
  }
  if (byRepoNumList) {
    for (const pr of byRepoNumList) byId.set(pr.id, pr)
  }
  if (fallbackLinked) {
    for (const linked of fallbackLinked) {
      if (!byId.has(linked.id)) {
        byId.set(linked.id, {
          ...linked,
          accountLogin: issue.accountLogin,
          repoNameWithOwner: issue.repoNameWithOwner,
          body: '',
          createdAt: linked.mergedAt ?? issue.updatedAt,
          updatedAt: linked.mergedAt ?? issue.updatedAt,
          closingIssues: []
        })
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const rankDiff = prSortRank(a) - prSortRank(b)
    if (rankDiff !== 0) return rankDiff
    return b.number - a.number
  })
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
