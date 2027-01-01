import {
  isCompletedStatus,
  normalizeStatusKey,
  parseCachedAgentSessions
} from './helpers'
import type { IssueAssignee, IssueLabel, RailIssue } from './types'

export type CompletedIssuesWindow = 'all' | 'day' | 'week' | 'month' | 'hide'
export type SortDirection = 'asc' | 'desc'
export type IssueOrderingMode = 'priority' | 'updated' | 'number'

export type FilterField =
  | 'status'
  | 'priority'
  | 'assignee'
  | 'agent'
  | 'agent_status'
  | 'label'
  | 'issue_type'
  | 'repo'
  | 'updated'
  | 'content'

export type FilterOperator = 'is' | 'is_not'

export interface IssueFilterCondition {
  id: string
  field: FilterField
  operator: FilterOperator
  value: string
  label?: string
  color?: string
  avatarUrl?: string
  /** Canonical Workstream TaskStatus key when this condition came from a shared status jump. */
  statusKey?: string
}

const DAY_MS = 86_400_000

const COMPLETED_WINDOW_MS: Record<'day' | 'week' | 'month', number> = {
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS
}

export function parseIssueJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export function normalizePriorityKey(priorityName: string | null | undefined): string {
  const norm = (priorityName ?? '').trim().toLowerCase()
  if (!norm || norm === 'none' || norm === 'no priority') return '__none__'
  if (norm === 'p0' || norm.includes('urgent')) return 'urgent'
  if (norm === 'p1' || norm.includes('high')) return 'high'
  if (norm === 'p2' || norm.includes('medium') || norm.includes('normal')) return 'medium'
  if (norm === 'p3' || norm.includes('low')) return 'low'
  return norm
}

export function isWithinCompletedWindow(
  iso: string,
  window: CompletedIssuesWindow,
  nowMs: number = Date.now()
): boolean {
  if (window === 'all') return true
  if (window === 'hide') return false
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return false
  return Math.max(0, nowMs - ts) <= COMPLETED_WINDOW_MS[window]
}

function projectStatusOptionId(key: string): string | null {
  if (!key.trim().toLowerCase().startsWith('gh:')) return null
  const rest = key.trim().slice(3)
  const separator = rest.indexOf(':')
  if (separator < 0) return null
  try {
    return decodeURIComponent(rest.slice(separator + 1))
  } catch {
    return null
  }
}

function matchesStatusOption(
  issue: RailIssue,
  optionId: string,
  fallbackLabel: string | undefined
): boolean {
  if (optionId === '') return !issue.statusOptionId
  if (issue.statusOptionId) return issue.statusOptionId === optionId
  const label = fallbackLabel?.trim() ?? ''
  return Boolean(label && (issue.statusName || '').trim().toLowerCase() === label.toLowerCase())
}

function matchesStatusCondition(issue: RailIssue, cond: IssueFilterCondition): boolean {
  const val = cond.value.trim()
  const explicit = cond.statusKey?.trim()
  if (explicit) {
    const optionId = projectStatusOptionId(explicit)
    if (optionId !== null) {
      return matchesStatusOption(issue, optionId, cond.label)
    }
    const targetKey = normalizeStatusKey(explicit)
    const issueKey = normalizeStatusKey(issue.statusName || 'Todo')
    if (issueKey === targetKey) return true
  }
  const valueOptionId = projectStatusOptionId(val)
  if (valueOptionId !== null) {
    return matchesStatusOption(issue, valueOptionId, cond.label)
  }
  if (issue.statusOptionId && issue.statusOptionId === val) return true
  const targetKey = normalizeStatusKey(val)
  const issueKey = normalizeStatusKey(issue.statusName || 'Todo')
  return issueKey === targetKey || (issue.statusName || '').toLowerCase() === val.toLowerCase()
}

function matchesPositiveCondition(
  issue: RailIssue,
  cond: IssueFilterCondition,
  nowMs: number
): boolean {
  const val = cond.value
  switch (cond.field) {
    case 'status':
      return matchesStatusCondition(issue, cond)

    case 'priority': {
      const targetKey = normalizePriorityKey(val === '__none__' ? null : val)
      const issueKey = normalizePriorityKey(issue.priorityName)
      return issueKey === targetKey
    }

    case 'assignee': {
      const assignees = parseIssueJsonArray<IssueAssignee>(issue.assigneesJson)
      if (val === '__unassigned__') return assignees.length === 0
      return assignees.some((a) => a.login.toLowerCase() === val.toLowerCase())
    }

    case 'agent': {
      const sessions = parseCachedAgentSessions(issue)
      if (val === '__any__') return sessions.length > 0
      if (val === '__none__') return sessions.length === 0
      return sessions.some((s) => s.provider === val)
    }

    case 'agent_status': {
      const sessions = parseCachedAgentSessions(issue)
      return sessions.some((s) => (s.status ?? 'idle') === val)
    }

    case 'label': {
      const labels = parseIssueJsonArray<IssueLabel>(issue.labelsJson)
      if (val === '__nolabel__') return labels.length === 0
      return labels.some((l) => l.name.toLowerCase() === val.toLowerCase())
    }

    case 'issue_type': {
      if (val === 'parent') return !issue.parentIssueId
      if (val === 'sub_issue') return Boolean(issue.parentIssueId)
      if (val === 'has_sub_issues') return issue.subIssuesTotal > 0
      return true
    }

    case 'repo': {
      return issue.repoNameWithOwner.toLowerCase() === val.toLowerCase()
    }

    case 'updated': {
      const ts = Date.parse(issue.updatedAt)
      if (Number.isNaN(ts)) return false
      const ageMs = Math.max(0, nowMs - ts)
      if (val === '24h') return ageMs <= DAY_MS
      if (val === '7d') return ageMs <= 7 * DAY_MS
      if (val === '30d') return ageMs <= 30 * DAY_MS
      return true
    }

    case 'content': {
      const q = val.trim().toLowerCase()
      if (!q) return true
      return (
        issue.title.toLowerCase().includes(q) ||
        `#${issue.number}`.includes(q) ||
        issue.body.toLowerCase().includes(q) ||
        issue.repoNameWithOwner.toLowerCase().includes(q)
      )
    }
  }
}

export function matchesIssueFilter(
  issue: RailIssue,
  cond: IssueFilterCondition,
  nowMs: number = Date.now()
): boolean {
  const rawMatch = matchesPositiveCondition(issue, cond, nowMs)
  return cond.operator === 'is_not' ? !rawMatch : rawMatch
}

export function applyIssueFilters(
  issues: RailIssue[],
  filters: IssueFilterCondition[],
  completedWindow: CompletedIssuesWindow,
  applyCompletedWindow: boolean,
  nowMs: number = Date.now()
): { matched: RailIssue[]; hiddenByFiltersCount: number } {
  const afterWindow = applyCompletedWindow
    ? issues.filter((issue) => {
        const done = issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)
        if (!done) return true
        return isWithinCompletedWindow(issue.updatedAt, completedWindow, nowMs)
      })
    : issues

  if (filters.length === 0) {
    return { matched: afterWindow, hiddenByFiltersCount: 0 }
  }

  const matched = afterWindow.filter((issue) =>
    filters.every((cond) => matchesIssueFilter(issue, cond, nowMs))
  )

  return {
    matched,
    hiddenByFiltersCount: Math.max(0, afterWindow.length - matched.length)
  }
}

export function issuePrioritySortRank(name: string | null | undefined): number {
  const key = normalizePriorityKey(name)
  if (key === 'urgent') return 0
  if (key === 'high') return 1
  if (key === 'medium') return 2
  if (key === 'low') return 3
  return 4
}

export function compareIssuesWithDisplay(
  a: RailIssue,
  b: RailIssue,
  ordering: IssueOrderingMode,
  direction: SortDirection = 'asc',
  orderCompletedByRecency = false
): number {
  const aDone = a.state === 'CLOSED' || isCompletedStatus(a.statusName)
  const bDone = b.state === 'CLOSED' || isCompletedStatus(b.statusName)

  if (orderCompletedByRecency) {
    if (aDone !== bDone) return aDone ? 1 : -1
    if (aDone && bDone) {
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    }
  }

  let base = 0
  if (ordering === 'updated') {
    base = Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  } else if (ordering === 'number') {
    base = b.number - a.number
  } else {
    const prDiff = issuePrioritySortRank(a.priorityName) - issuePrioritySortRank(b.priorityName)
    base = prDiff !== 0 ? prDiff : Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  }

  return direction === 'desc' ? -base : base
}
