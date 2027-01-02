import { isCompletedStatus, normalizeStatusKey } from './helpers'
import { statusColorFor, statusDisplayLabel } from './project-views'
import type { LocalLedgerRecord, LocalTaskRow, LocalThreadPost } from './types'

// Pure, Node-safe helpers for the local Rail 2.0 overview, milestones and side cards.

export const MILESTONE_FIELD = 'milestone'
export const TARGET_DATE_FIELD = 'targetDate'

const STARTED_STATUS_KEYS = new Set(['in_progress', 'in_review', 'staging'])
const PRIORITY_ORDER = ['Urgent', 'High', 'Medium', 'Low']

export interface LocalMilestone {
  task: LocalTaskRow
  children: LocalTaskRow[]
  completed: number
  total: number
  canceled: number
  pct: number
  done: boolean
}

export interface LocalProgressRow {
  key: string
  label: string
  count: number
  pct: number
  percent: number
  color: string
}

export interface LocalProgressStats {
  total: number
  started: number
  completed: number
  canceled: number
  startedPct: number
  completedPct: number
  statusRows: LocalProgressRow[]
  priorityRows: LocalProgressRow[]
  range: { start: string | null; end: string | null }
}

export interface LocalTrendPoint {
  t: string
  at: number
  created: number
  started: number
  completed: number
  scopePct: number
  startedPct: number
  completedPct: number
}

export type LocalActivityKind =
  | 'task_created'
  | 'task_updated'
  | 'task_completed'
  | 'task_canceled'
  | 'ledger'
  | 'thread'

export interface LocalActivityItem {
  id: string
  kind: LocalActivityKind
  ts: string
  text: string
  title?: string
  taskId?: string | null
  taskIds?: string[]
  status?: string | null
  author?: string | null
}

function taskFields(task: LocalTaskRow): Record<string, unknown> {
  return task.fields && typeof task.fields === 'object' ? task.fields : {}
}

export function isExplicitMilestone(task: LocalTaskRow): boolean {
  return taskFields(task)[MILESTONE_FIELD] === true
}

export function taskTargetDate(task: LocalTaskRow): string | null {
  const raw = taskFields(task)[TARGET_DATE_FIELD]
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

function sameTaskId(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.toLowerCase() === b.toLowerCase())
}

/** Stable identity for a task record: reused IDs remain distinct across delete/recreate. */
export function taskIdentity(task: Pick<LocalTaskRow, 'id' | 'createdAt'>): string {
  return `${task.id}::${task.createdAt}`
}

/** Legacy records may keep mixed-case parent links; map them to the stored parent's canonical ID. */
export function normalizeTaskParentIds(tasks: readonly LocalTaskRow[]): LocalTaskRow[] {
  const canonicalIds = new Map<string, string>()
  for (const task of tasks) canonicalIds.set(task.id.toLowerCase(), task.id)
  return tasks.map((task) => {
    if (!task.parentTaskId) return task
    const canonical = canonicalIds.get(task.parentTaskId.toLowerCase())
    if (!canonical || canonical === task.parentTaskId) return task
    return { ...task, parentTaskId: canonical }
  })
}

export function milestoneChildren(milestoneId: string, tasks: readonly LocalTaskRow[]): LocalTaskRow[] {
  return tasks
    .filter((task) => sameTaskId(task.parentTaskId, milestoneId))
    .sort((a, b) => {
      const created = Date.parse(a.createdAt) - Date.parse(b.createdAt)
      if (Number.isFinite(created) && created !== 0) return created
      return compareLocalTaskIds(a.id, b.id)
    })
}

export function isLocalMilestone(task: LocalTaskRow): boolean {
  if (isExplicitMilestone(task)) return true
  return task.fields == null && !task.parentTaskId && /^MILE-\d+$/i.test(task.id)
}

export function isMilestoneTask(task: LocalTaskRow, allTasks: readonly LocalTaskRow[]): boolean {
  if (isLocalMilestone(task)) return true
  return allTasks.some((candidate) => sameTaskId(candidate.parentTaskId, task.id))
}

function localTaskNumericId(taskId: string): number {
  const match = /^(?:(?:TASK|MILE)-?)?(\d+)$/i.exec(taskId.trim())
  return match ? parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER
}

function compareLocalTaskIds(a: string, b: string): number {
  const na = localTaskNumericId(a)
  const nb = localTaskNumericId(b)
  if (na !== nb) return na - nb
  return a.localeCompare(b)
}

/**
 * Milestone progress follows the local contract: completed counts `done`
 * children, total excludes `canceled` children (empty milestones stay 0/0).
 */
export function milestoneProgress(
  task: LocalTaskRow,
  allTasks: readonly LocalTaskRow[]
): LocalMilestone {
  const children = milestoneChildren(task.id, allTasks)
  const countable = children.filter((child) => child.status !== 'canceled')
  const completed = countable.filter((child) => child.status === 'done').length
  const total = countable.length
  const canceled = children.length - total
  const pct = total > 0 ? completed / total : 0
  const done =
    task.status === 'done' ||
    task.status === 'canceled' ||
    (total > 0 && completed >= total)
  return { task, children, completed, total, canceled, pct, done }
}

function milestoneRank(milestone: LocalMilestone): number {
  if (milestone.task.status === 'done' || milestone.task.status === 'canceled') return 2
  if (milestone.total > 0 && milestone.completed >= milestone.total) return 1
  return 0
}

export function buildLocalMilestones(tasks: readonly LocalTaskRow[]): LocalMilestone[] {
  const milestones = tasks
    .filter((task) => isMilestoneTask(task, tasks))
    .map((task) => milestoneProgress(task, tasks))
  return milestones.sort((a, b) => {
    const rank = milestoneRank(a) - milestoneRank(b)
    if (rank !== 0) return rank
    const aHasChildren = a.children.length > 0 ? 0 : 1
    const bHasChildren = b.children.length > 0 ? 0 : 1
    if (aHasChildren !== bHasChildren) return aHasChildren - bHasChildren
    const aTime = Date.parse(a.task.updatedAt) || 0
    const bTime = Date.parse(b.task.updatedAt) || 0
    if (aTime !== bTime) return bTime - aTime
    return compareLocalTaskIds(a.task.id, b.task.id)
  })
}

export function unassignedChildCandidates(
  tasks: readonly LocalTaskRow[],
  milestoneId?: string
): LocalTaskRow[] {
  return tasks
    .filter((task) => {
      if (sameTaskId(task.id, milestoneId)) return false
      if (task.parentTaskId) return false
      if (isMilestoneTask(task, tasks)) return false
      return true
    })
    .sort((a, b) => {
      const aTime = Date.parse(a.updatedAt) || 0
      const bTime = Date.parse(b.updatedAt) || 0
      if (aTime !== bTime) return bTime - aTime
      return compareLocalTaskIds(a.id, b.id)
    })
}

export function wouldCreateCycle(
  tasks: readonly LocalTaskRow[],
  taskId: string,
  parentTaskId: string | null | undefined
): boolean {
  if (!parentTaskId) return false
  const target = taskId.toLowerCase()
  if (parentTaskId.toLowerCase() === target) return true
  const byId = new Map(tasks.map((task) => [task.id.toLowerCase(), task]))
  const seen = new Set<string>()
  let cursor: string | null | undefined = parentTaskId.toLowerCase()
  while (cursor) {
    if (cursor === target) return true
    if (seen.has(cursor)) return true
    seen.add(cursor)
    cursor = byId.get(cursor)?.parentTaskId?.toLowerCase() ?? null
  }
  return false
}

export type ParentAssignmentErrorCode = 'self' | 'cycle' | 'missing' | 'nested' | 'children'

const PARENT_ASSIGNMENT_ERROR_MESSAGES: Record<ParentAssignmentErrorCode, string> = {
  self: 'A task cannot be its own parent.',
  cycle: 'Parent assignment would create a cycle.',
  missing: 'Parent task not found.',
  nested: 'Milestones cannot be nested.',
  children: 'A task with child tasks cannot belong to another parent.'
}

export function parentAssignmentErrorCode(
  tasks: readonly LocalTaskRow[],
  taskId: string,
  parentTaskId: string | null | undefined
): ParentAssignmentErrorCode | null {
  if (!parentTaskId) return null
  if (sameTaskId(taskId, parentTaskId)) return 'self'
  if (wouldCreateCycle(tasks, taskId, parentTaskId)) return 'cycle'
  const parent = tasks.find((task) => sameTaskId(task.id, parentTaskId))
  if (!parent) return 'missing'
  if (parent.parentTaskId) return 'nested'
  if (tasks.some((task) => !sameTaskId(task.id, taskId) && sameTaskId(task.parentTaskId, taskId))) {
    return 'children'
  }
  return null
}

export function validateParentAssignment(
  tasks: readonly LocalTaskRow[],
  taskId: string,
  parentTaskId: string | null | undefined
): string | null {
  const code = parentAssignmentErrorCode(tasks, taskId, parentTaskId)
  return code ? PARENT_ASSIGNMENT_ERROR_MESSAGES[code] : null
}

export function isStartedStatus(status: string): boolean {
  return STARTED_STATUS_KEYS.has(normalizeStatusKey(status))
}

function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

function ratio(part: number, whole: number): number {
  return whole > 0 ? Math.min(1, Math.max(0, part / whole)) : 0
}

function buildRows(
  counts: Map<string, { label: string; count: number }>,
  total: number
): LocalProgressRow[] {
  return [...counts.entries()]
    .map(([key, value]) => ({
      key,
      label: value.label,
      count: value.count,
      pct: ratio(value.count, total),
      percent: percent(value.count, total),
      color: statusColorFor(key, value.label)
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

export function buildLocalProgress(tasks: readonly LocalTaskRow[]): LocalProgressStats {
  const total = tasks.length
  let started = 0
  let completed = 0
  let canceled = 0
  const statusMap = new Map<string, { label: string; count: number }>()
  const priorityMap = new Map<string, { label: string; count: number }>()
  let earliest: number | null = null
  let latest: number | null = null

  for (const task of tasks) {
    if (isStartedStatus(task.status)) started += 1
    const normalized = normalizeStatusKey(task.status || 'todo')
    if (isCompletedStatus(task.status)) completed += 1
    if (normalized === 'canceled') canceled += 1

    const status = statusMap.get(normalized) ?? {
      label: statusDisplayLabel(task.status || 'todo'),
      count: 0
    }
    status.count += 1
    statusMap.set(normalized, status)

    const priorityKey = PRIORITY_ORDER.includes(task.priority ?? '') ? task.priority! : 'none'
    const priority = priorityMap.get(priorityKey) ?? {
      label: priorityKey === 'none' ? 'No priority' : priorityKey,
      count: 0
    }
    priority.count += 1
    priorityMap.set(priorityKey, priority)

    for (const raw of [task.createdAt, task.updatedAt]) {
      const ts = Date.parse(raw)
      if (!Number.isFinite(ts)) continue
      if (earliest === null || ts < earliest) earliest = ts
      if (latest === null || ts > latest) latest = ts
    }
  }

  const prioritySorted = new Map(
    [...priorityMap.entries()].sort((a, b) => {
      const ai = PRIORITY_ORDER.indexOf(a[0])
      const bi = PRIORITY_ORDER.indexOf(b[0])
      if (ai !== -1 || bi !== -1) {
        if (ai === -1) return 1
        if (bi === -1) return -1
        return ai - bi
      }
      return a[0].localeCompare(b[0])
    })
  )

  return {
    total,
    started,
    completed,
    canceled,
    startedPct: percent(started, total),
    completedPct: percent(completed, total),
    statusRows: buildRows(statusMap, total),
    priorityRows: buildRows(prioritySorted, total),
    range: {
      start: earliest === null ? null : new Date(earliest).toISOString(),
      end: latest === null ? null : new Date(latest).toISOString()
    }
  }
}

/**
 * Builds a local burn-up from task timestamps. Tasks only keep their current
 * status and last update, so this is an honest approximation of the local
 * timeline rather than a full status audit log.
 */
export function buildLocalTrend(tasks: readonly LocalTaskRow[]): LocalTrendPoint[] {
  if (tasks.length === 0) return []
  const events = new Map<number, { created: number; started: number; completed: number }>()
  const add = (ts: number, field: 'created' | 'started' | 'completed'): void => {
    if (!Number.isFinite(ts)) return
    const entry = events.get(ts) ?? { created: 0, started: 0, completed: 0 }
    entry[field] += 1
    events.set(ts, entry)
  }
  for (const task of tasks) {
    const created = Date.parse(task.createdAt)
    const updated = Date.parse(task.updatedAt)
    const createdTs = Number.isFinite(created) ? created : updated
    const updatedTs = Number.isFinite(updated) ? updated : created
    add(createdTs, 'created')
    if (isStartedStatus(task.status) || isCompletedStatus(task.status)) {
      add(updatedTs, 'started')
    }
    if (isCompletedStatus(task.status)) add(updatedTs, 'completed')
  }
  const times = [...events.keys()].filter((ts) => Number.isFinite(ts)).sort((a, b) => a - b)
  if (times.length === 0) return []

  const first = times[0]
  const last = times[times.length - 1]
  const points: LocalTrendPoint[] = []
  const total = tasks.length
  let createdCount = 0
  let startedCount = 0
  let completedCount = 0
  const push = (at: number): void => {
    points.push({
      t: new Date(at).toISOString(),
      at,
      created: createdCount,
      started: startedCount,
      completed: completedCount,
      scopePct: ratio(createdCount, total),
      startedPct: ratio(startedCount, total),
      completedPct: ratio(completedCount, total)
    })
  }
  push(first === 0 ? first : first - 1)
  for (const ts of times) {
    const event = events.get(ts)!
    createdCount += event.created
    startedCount += event.started
    completedCount += event.completed
    push(ts)
  }
  if (points[points.length - 1]?.at !== last) push(last)
  return points
}

export function buildLocalActivityFeed(
  input: {
    tasks?: readonly LocalTaskRow[]
    ledger?: LocalLedgerRecord | null
    threads?: readonly LocalThreadPost[] | null
  },
  limit = 5
): LocalActivityItem[] {
  const items: LocalActivityItem[] = []
  const seen = new Set<string>()

  const add = (item: LocalActivityItem): void => {
    if (!item.ts) return
    if (seen.has(item.id)) return
    seen.add(item.id)
    items.push(item)
  }

  for (const [index, post] of (input.threads ?? []).entries()) {
    const firstTask = post.taskIds?.[0] ?? null
    add({
      id: `thread:${post.id || index}:${post.createdAt}`,
      kind: 'thread',
      ts: post.createdAt,
      text: post.text ?? '',
      taskId: firstTask,
      taskIds: Array.isArray(post.taskIds) ? [...post.taskIds] : [],
      author: post.author ?? null
    })
  }

  const ledger = input.ledger
  if (ledger) {
    for (const [index, entry] of (ledger.history ?? []).entries()) {
      add({
        id: `ledger:${index}:${entry.ts}:${entry.text}`,
        kind: 'ledger',
        ts: entry.ts,
        text: entry.text
      })
    }
    const current = (ledger.current ?? '').trim()
    if (current) {
      const lastHistory = ledger.history?.[ledger.history.length - 1]
      const duplicate = lastHistory && lastHistory.text === current && lastHistory.ts === ledger.updatedAt
      if (!duplicate) {
        add({
          id: `ledger:current:${ledger.updatedAt}:${current}`,
          kind: 'ledger',
          ts: ledger.updatedAt,
          text: current
        })
      }
    }
  }

  for (const task of input.tasks ?? []) {
    const status = task.status || 'todo'
    add({
      id: `task:${task.id}:created`,
      kind: 'task_created',
      ts: task.createdAt,
      text: task.title,
      title: task.title,
      taskId: task.id,
      status
    })
    if (status === 'done' || status === 'canceled') {
      const canceled = status === 'canceled'
      add({
        id: `task:${task.id}:${canceled ? 'canceled' : 'completed'}`,
        kind: canceled ? 'task_canceled' : 'task_completed',
        ts: task.updatedAt || task.createdAt,
        text: task.title,
        title: task.title,
        taskId: task.id,
        status
      })
    } else if (task.updatedAt && task.updatedAt !== task.createdAt) {
      add({
        id: `task:${task.id}:updated`,
        kind: 'task_updated',
        ts: task.updatedAt,
        text: task.title,
        title: task.title,
        taskId: task.id,
        status
      })
    }
  }

  items.sort((a, b) => {
    const aTs = Date.parse(a.ts)
    const bTs = Date.parse(b.ts)
    const aValid = Number.isFinite(aTs) ? aTs : -Infinity
    const bValid = Number.isFinite(bTs) ? bTs : -Infinity
    if (aValid !== bValid) return bValid - aValid
    return b.id.localeCompare(a.id)
  })
  return limit > 0 ? items.slice(0, limit) : items
}
