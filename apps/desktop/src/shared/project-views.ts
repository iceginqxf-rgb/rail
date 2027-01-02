import { isCompletedStatus, normalizeStatusKey } from './helpers'
import type { CompletedIssuesWindow, FilterOperator, IssueFilterCondition } from './issue-filters'

// Pure view models shared by the desktop Activity/Overview views and Node-safe tests.

export const ORCHESTRATOR_HOST_LABELS: Record<string, string> = {
  antigravity: 'Antigravity',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'grok-bot': 'Grok Bot'
}

export function orchestratorHostLabel(host: string | null | undefined): string | null {
  const id = host?.trim()
  if (!id) return null
  return ORCHESTRATOR_HOST_LABELS[id] ?? id
}

export const WORKER_CLI_LABELS: Record<string, string> = {
  codex: 'Codex',
  droid: 'Factory Droid',
  pi: 'Pi',
  claude: 'Claude Code',
  antigravity: 'Antigravity'
}

export function workerCliLabel(provider: string | null | undefined): string | null {
  const id = provider?.trim()
  if (!id) return null
  return WORKER_CLI_LABELS[id] ?? id
}

export interface WorkerProfileLike {
  provider?: string | null
  model?: string | null
  reasoningEffort?: string | null
}

export interface WorkerProfileSummary {
  cli: string
  model: string
  text: string
}

export function formatWorkerProfileSummary(
  profile: WorkerProfileLike | null | undefined
): WorkerProfileSummary | null {
  if (!profile) return null
  const cli = workerCliLabel(profile.provider)
  if (!cli) return null
  const rawModel = (profile.model ?? '').trim()
  const model = rawModel && rawModel.toLowerCase() !== 'inherit' ? rawModel : ''
  return { cli, model, text: model ? `${cli} · ${model}` : cli }
}

export function cleanLocalUsername(raw: string | null | undefined): string {
  return (raw ?? '').trim()
}

export const STANDARD_STATUS_LABELS: Record<string, string> = {
  backlog: 'Backlog',
  todo: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  staging: 'Staging',
  done: 'Done',
  canceled: 'Canceled',
  duplicate: 'Duplicate'
}

export const STATUS_DISPLAY_ORDER = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'staging',
  'done',
  'canceled',
  'duplicate'
]

function displayOrderKey(entry: { key: string; label: string }): string {
  const fromKey = normalizeStatusKey(entry.key)
  if (STATUS_DISPLAY_ORDER.includes(fromKey)) return fromKey
  const fromLabel = normalizeStatusKey(entry.label)
  if (STATUS_DISPLAY_ORDER.includes(fromLabel)) return fromLabel
  return fromKey
}

export function statusDisplayLabel(statusName: string): string {
  const trimmed = statusName.trim()
  if (!trimmed) return STANDARD_STATUS_LABELS.todo
  const key = normalizeStatusKey(trimmed)
  return STANDARD_STATUS_LABELS[key] ?? trimmed
}

export function statusColorFor(key: string, label?: string): string {
  const candidates = [normalizeStatusKey(key), normalizeStatusKey(label ?? '')]
  for (const keyName of candidates) {
    if (keyName === 'backlog') return 'var(--status-backlog)'
    if (keyName === 'todo') return 'var(--status-todo)'
    if (keyName === 'in_progress') return 'var(--status-progress)'
    if (keyName === 'in_review') return 'var(--status-review)'
    if (keyName === 'staging') return 'var(--accent)'
    if (keyName === 'done') return 'var(--status-done)'
    if (keyName === 'canceled' || keyName === 'duplicate') return 'var(--status-canceled)'
  }
  return 'var(--status-todo)'
}

export interface ActivityStatusEntry {
  key: string
  label: string
  count: number
  hasClosed?: boolean
}

export interface ActivityStatusSegment extends ActivityStatusEntry {
  share: number
  percent: number
  color: string
  completed: boolean
}

export interface ActivityProgress {
  total: number
  completed: number
  completedPercent: number
  segments: ActivityStatusSegment[]
}

export interface BriefBoardLike {
  countsByStatus?: Record<string, number> | null
  columns?: Array<{ key: string; label: string }> | null
}

export function statusEntriesFromBrief(board: BriefBoardLike | null | undefined): ActivityStatusEntry[] {
  if (!board) return []
  const counts = board.countsByStatus ?? {}
  const map = new Map<string, ActivityStatusEntry>()
  const order: string[] = []
  for (const column of board.columns ?? []) {
    const key = column.key.trim()
    if (!key) continue
    map.set(key, {
      key,
      label: statusDisplayLabel(column.label),
      count: counts[key] ?? 0
    })
    order.push(key)
  }
  for (const [key, rawCount] of Object.entries(counts)) {
    if (map.has(key)) continue
    map.set(key, { key, label: statusDisplayLabel(key), count: rawCount ?? 0 })
    order.push(key)
  }
  return order.map((key) => map.get(key)!).filter(Boolean)
}

export function buildActivityProgress(entries: ActivityStatusEntry[]): ActivityProgress {
  const isCompletedEntry = (entry: ActivityStatusEntry): boolean =>
    isCompletedStatus(entry.label) || isCompletedStatus(entry.key) || entry.hasClosed === true
  const total = entries.reduce((sum, entry) => sum + Math.max(0, entry.count), 0)
  const completed = entries
    .filter(isCompletedEntry)
    .reduce((sum, entry) => sum + Math.max(0, entry.count), 0)
  const seen = new Set<string>()
  const unique = entries.filter((entry) => {
    const id = `${displayOrderKey(entry)}:${entry.key.toLowerCase()}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
  const ordered = [...unique].sort((a, b) => {
    const ia = STATUS_DISPLAY_ORDER.indexOf(displayOrderKey(a))
    const ib = STATUS_DISPLAY_ORDER.indexOf(displayOrderKey(b))
    if (ia === -1 && ib === -1) return 0
    if (ia === -1) return 1
    if (ib === -1) return -1
    return ia - ib
  })
  const segments: ActivityStatusSegment[] = ordered
    .filter((entry) => entry.count > 0)
    .map((entry) => {
      const share = total > 0 ? entry.count / total : 0
      return {
        ...entry,
        share,
        percent: Math.round(share * 100),
        color: statusColorFor(entry.key, entry.label),
        completed: isCompletedEntry(entry)
      }
    })
  return {
    total,
    completed,
    completedPercent: total > 0 ? Math.round((completed / total) * 100) : 0,
    segments
  }
}

function statusConditionId(stableKey: string): string {
  const encoded = encodeURIComponent(stableKey).replace(/%/g, '_').replace(/[^A-Za-z0-9_.-]/g, '_')
  return `flt_status_${encoded || 'status'}`
}

function stableStatusKey(filter: Pick<IssueFilterCondition, 'value' | 'statusKey'>): string {
  const explicit = filter.statusKey?.trim()
  if (explicit) return explicit
  const value = filter.value.trim()
  if (!value) return ''
  return value.toLowerCase().startsWith('gh:') ? value : normalizeStatusKey(value)
}

export function statusFilterCondition(statusName: string, statusKey?: string): IssueFilterCondition {
  const label = statusName.trim()
  const key = statusKey?.trim()
  const value = key || (label ? (label.toLowerCase().startsWith('gh:') ? label : normalizeStatusKey(label)) : '')
  return {
    id: statusConditionId(value),
    field: 'status',
    operator: 'is',
    value: value || label,
    label: label || value,
    ...(key ? { statusKey: key } : {})
  }
}

export interface StatusJumpState {
  activeTab: 'tasks'
  filters: IssueFilterCondition[]
  filterMenuOpen: false
  selectedIssueItemId: null
  completedWindow?: CompletedIssuesWindow
}

export function statusJumpState(
  statusName: string,
  statusKey?: string,
  completedWindow?: CompletedIssuesWindow,
  containsClosed = false
): StatusJumpState {
  const completed =
    containsClosed || isCompletedStatus(statusName) || isCompletedStatus(statusKey ?? '')
  const nextCompletedWindow =
    completed && completedWindow && completedWindow !== 'all' ? 'all' : completedWindow
  return {
    activeTab: 'tasks',
    filters: [statusFilterCondition(statusName, statusKey)],
    filterMenuOpen: false,
    selectedIssueItemId: null,
    ...(nextCompletedWindow !== undefined ? { completedWindow: nextCompletedWindow } : {})
  }
}

export interface WorkstreamStatusSelection {
  key: string
  label: string
  operator?: FilterOperator
}

export function workstreamStatusSelections(
  filters: readonly IssueFilterCondition[]
): WorkstreamStatusSelection[] {
  const out: WorkstreamStatusSelection[] = []
  const seen = new Set<string>()
  for (const filter of filters) {
    if (filter.field !== 'status') continue
    const label = (filter.label ?? filter.value).trim()
    const key = stableStatusKey(filter)
    if (!key || seen.has(`${filter.operator}:${key}`)) continue
    seen.add(`${filter.operator}:${key}`)
    out.push({
      key,
      label: label || key,
      ...(filter.operator === 'is_not' ? { operator: 'is_not' as const } : {})
    })
  }
  return out
}

export function withWorkstreamStatusFilters(
  filters: readonly IssueFilterCondition[],
  selection: readonly WorkstreamStatusSelection[]
): IssueFilterCondition[] {
  const previous = filters.filter((filter) => filter.field === 'status')
  const others = filters.filter((filter) => filter.field !== 'status')
  const usedIds = new Set<string>()
  const status = selection.map(({ key, label, operator }, index) => {
    const normalizedLabel = label.trim() || key
    const desiredOperator = operator === 'is_not' ? 'is_not' : 'is'
    const existing =
      previous.find(
        (filter) => stableStatusKey(filter) === key && filter.operator === desiredOperator
      ) ?? previous.find((filter) => stableStatusKey(filter) === key)
    let condition: IssueFilterCondition = existing
      ? {
          ...existing,
          operator: desiredOperator,
          value: key,
          label: normalizedLabel,
          statusKey: key
        }
      : { ...statusFilterCondition(normalizedLabel, key), operator: desiredOperator }
    if (usedIds.has(condition.id)) {
      condition = { ...condition, id: `${condition.id}_${index}` }
    }
    usedIds.add(condition.id)
    return condition
  })
  return [...status, ...others]
}
