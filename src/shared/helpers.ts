import type { IssueBlockerRef, RailIssue } from './types'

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
