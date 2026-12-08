import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  FolderGit2,
  GitBranch,
  Layers,
  Search,
  SignalHigh,
  Tag,
  Type,
  UserCheck
} from 'lucide-react'
import { AGENT_PROVIDER_META } from '../../../shared/agent-sessions'
import { parseCachedAgentSessions, statusSortRank } from '../../../shared/helpers'
import {
  issuePrioritySortRank,
  parseIssueJsonArray,
  type FilterField
} from '../../../shared/issue-filters'
import type {
  AgentProviderId,
  IssueAssignee,
  IssueLabel,
  ProjectFieldOption,
  RailIssue
} from '../../../shared/types'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'
import { PriorityBadge, StatusIcon, UnassignedAvatar } from './StatusIcons'

interface FilterMenuProps {
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
  anchorClassName?: string
  onClose: () => void
}

interface ValueOption {
  value: string
  label: string
  color?: string
  avatarUrl?: string
  provider?: AgentProviderId
  icon?: React.ReactNode
}

const FIELD_ORDER: Array<{ field: FilterField; labelKey: MessageKey }> = [
  { field: 'status', labelKey: 'filter.fieldStatus' },
  { field: 'priority', labelKey: 'filter.fieldPriority' },
  { field: 'assignee', labelKey: 'filter.fieldAssignee' },
  { field: 'agent', labelKey: 'filter.fieldAgent' },
  { field: 'agent_status', labelKey: 'filter.fieldAgentStatus' },
  { field: 'label', labelKey: 'filter.fieldLabel' },
  { field: 'issue_type', labelKey: 'filter.fieldIssueType' },
  { field: 'repo', labelKey: 'filter.fieldRepo' },
  { field: 'updated', labelKey: 'filter.fieldUpdated' },
  { field: 'content', labelKey: 'filter.fieldContent' }
]

export function renderFilterFieldIcon(field: FilterField): React.ReactNode {
  const cls = 'w-3.5 h-3.5 text-[var(--text-muted)] shrink-0'
  switch (field) {
    case 'status':
      return <CircleDot className={cls} />
    case 'priority':
      return <SignalHigh className={cls} />
    case 'assignee':
      return <UserCheck className={cls} />
    case 'agent':
      return <Bot className={cls} />
    case 'agent_status':
      return <Layers className={cls} />
    case 'label':
      return <Tag className={cls} />
    case 'issue_type':
      return <GitBranch className={cls} />
    case 'repo':
      return <FolderGit2 className={cls} />
    case 'updated':
      return <Calendar className={cls} />
    case 'content':
      return <Type className={cls} />
  }
}

export function FilterMenu({
  issues,
  statusOptions,
  priorityOptions,
  anchorClassName = 'left-0 top-full mt-1.5',
  onClose
}: FilterMenuProps): React.ReactElement {
  const { t } = useI18n()
  const { snapshot, filters, addFilter } = useRailStore()
  const [selectedField, setSelectedField] = useState<FilterField | null>(null)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 0)
  }, [selectedField])

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [onClose])

  const optionsByField = useMemo<Record<FilterField, ValueOption[]>>(() => {
    // Status options
    const statusMap = new Map<string, string>()
    for (const o of statusOptions) statusMap.set(o.name.toLowerCase(), o.name)
    for (const i of issues) {
      const s = i.statusName || 'Todo'
      if (!statusMap.has(s.toLowerCase())) statusMap.set(s.toLowerCase(), s)
    }
    const statuses: ValueOption[] = Array.from(statusMap.values())
      .sort((a, b) => statusSortRank(a) - statusSortRank(b))
      .map((name) => ({
        value: name,
        label: name,
        icon: <StatusIcon statusName={name} size={13} />
      }))

    // Priority options
    const priorityMap = new Map<string, string>()
    for (const p of ['Urgent', 'High', 'Medium', 'Low']) priorityMap.set(p.toLowerCase(), p)
    for (const o of priorityOptions) priorityMap.set(o.name.toLowerCase(), o.name)
    const priorities: ValueOption[] = [
      ...Array.from(priorityMap.values())
        .sort((a, b) => issuePrioritySortRank(a) - issuePrioritySortRank(b))
        .map((name) => ({
          value: name,
          label: name,
          icon: <PriorityBadge priorityName={name} showLabel={false} subtleWhenEmpty={false} />
        })),
      {
        value: '__none__',
        label: t('common.noPriority'),
        icon: <PriorityBadge priorityName={null} showLabel={false} subtleWhenEmpty={false} />
      }
    ]

    // Assignee options
    const assigneeMap = new Map<string, IssueAssignee>()
    for (const acc of snapshot?.accounts ?? []) {
      assigneeMap.set(acc.login.toLowerCase(), { login: acc.login, avatarUrl: acc.avatarUrl })
    }
    for (const i of issues) {
      for (const a of parseIssueJsonArray<IssueAssignee>(i.assigneesJson)) {
        if (!assigneeMap.has(a.login.toLowerCase())) {
          assigneeMap.set(a.login.toLowerCase(), a)
        }
      }
    }
    const assignees: ValueOption[] = [
      {
        value: '__unassigned__',
        label: t('common.unassigned'),
        icon: <UnassignedAvatar size={14} />
      },
      ...Array.from(assigneeMap.values())
        .sort((a, b) => a.login.localeCompare(b.login))
        .map((a) => ({
          value: a.login,
          label: a.login,
          avatarUrl: a.avatarUrl,
          icon: a.avatarUrl ? (
            <img src={a.avatarUrl} alt={a.login} className="w-3.5 h-3.5 rounded-full shrink-0" />
          ) : undefined
        }))
    ]

    // Agent providers
    const activeProviders = new Set<AgentProviderId>()
    for (const i of issues) {
      for (const s of parseCachedAgentSessions(i)) {
        activeProviders.add(s.provider)
      }
    }
    const providerOrder: AgentProviderId[] = [
      ...Array.from(activeProviders),
      ...(Object.keys(AGENT_PROVIDER_META) as AgentProviderId[]).filter(
        (p) => !activeProviders.has(p) && p !== 'generic'
      )
    ]
    const agents: ValueOption[] = [
      { value: '__any__', label: t('filter.agentAny') },
      { value: '__none__', label: t('filter.agentNone') },
      ...providerOrder.map((p) => ({
        value: p,
        label: AGENT_PROVIDER_META[p].label,
        provider: p,
        icon: <AgentProviderIcon provider={p} size={13} />
      }))
    ]

    // Agent session statuses
    const agentStatuses: ValueOption[] = [
      {
        value: 'running',
        label: t('agent.running'),
        icon: <span className="w-2 h-2 rounded-full bg-[#22C55E] shrink-0" />
      },
      {
        value: 'review',
        label: t('agent.review'),
        icon: <span className="w-2 h-2 rounded-full bg-[#E5A00D] shrink-0" />
      },
      {
        value: 'idle',
        label: t('agent.idle'),
        icon: <span className="w-2 h-2 rounded-full bg-[var(--text-muted)] shrink-0" />
      },
      {
        value: 'done',
        label: t('agent.done'),
        icon: <span className="w-2 h-2 rounded-full bg-[#5E6AD2] shrink-0" />
      }
    ]

    // Labels
    const labelMap = new Map<string, IssueLabel>()
    for (const i of issues) {
      for (const l of parseIssueJsonArray<IssueLabel>(i.labelsJson)) {
        if (!labelMap.has(l.name.toLowerCase())) labelMap.set(l.name.toLowerCase(), l)
      }
    }
    const labels: ValueOption[] = [
      {
        value: '__nolabel__',
        label: t('common.noLabel'),
        icon: <span className="w-2 h-2 rounded-full bg-[var(--border-strong)] shrink-0" />
      },
      ...Array.from(labelMap.values())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((l) => ({
          value: l.name,
          label: l.name,
          color: l.color,
          icon: (
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                backgroundColor: l.color ? `#${l.color.replace(/^#/, '')}` : 'var(--border-strong)'
              }}
            />
          )
        }))
    ]

    // Issue type
    const issueTypes: ValueOption[] = [
      { value: 'parent', label: t('filter.typeParent') },
      { value: 'sub_issue', label: t('filter.typeSubIssue') },
      { value: 'has_sub_issues', label: t('filter.typeHasSubs') }
    ]

    // Repositories
    const repoSet = new Set<string>()
    for (const i of issues) {
      if (i.repoNameWithOwner) repoSet.add(i.repoNameWithOwner)
    }
    const repos: ValueOption[] = Array.from(repoSet)
      .sort((a, b) => a.localeCompare(b))
      .map((r) => ({
        value: r,
        label: r.split('/').pop() || r,
        icon: <FolderGit2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
      }))

    // Updated windows
    const updated: ValueOption[] = [
      { value: '24h', label: t('filter.updated24h') },
      { value: '7d', label: t('filter.updated7d') },
      { value: '30d', label: t('filter.updated30d') }
    ]

    return {
      status: statuses,
      priority: priorities,
      assignee: assignees,
      agent: agents,
      agent_status: agentStatuses,
      label: labels,
      issue_type: issueTypes,
      repo: repos,
      updated,
      content: []
    }
  }, [issues, statusOptions, priorityOptions, snapshot?.accounts, t])

  const q = query.trim().toLowerCase()

  const currentItems = useMemo(() => {
    if (selectedField === 'content') {
      return []
    }
    if (selectedField) {
      const opts = optionsByField[selectedField] ?? []
      return q
        ? opts.filter(
            (o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)
          )
        : opts
    }
    const matchingFields = FIELD_ORDER.filter((f) => {
      if (!q) return true
      const label = t(f.labelKey).toLowerCase()
      return label.includes(q) || f.field.includes(q)
    })
    return matchingFields
  }, [selectedField, optionsByField, q, t])

  const showQuickContentRow = !selectedField && query.trim().length > 0
  const totalNavCount =
    selectedField === 'content'
      ? query.trim()
        ? 1
        : 0
      : currentItems.length + (showQuickContentRow ? 1 : 0)

  useEffect(() => {
    setActiveIdx(0)
  }, [selectedField, query])

  const selectValueOption = (field: FilterField, opt: ValueOption) => {
    addFilter({
      field,
      operator: 'is',
      value: opt.value,
      label: opt.label,
      color: opt.color,
      avatarUrl: opt.avatarUrl
    })
    setQuery('')
    setSelectedField(null)
    onClose()
  }

  const applyContentSearch = () => {
    const trimmed = query.trim()
    if (!trimmed) return
    addFilter({
      field: 'content',
      operator: 'is',
      value: trimmed,
      label: trimmed
    })
    setQuery('')
    setSelectedField(null)
    onClose()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      if (selectedField) {
        setSelectedField(null)
        setQuery('')
      } else {
        onClose()
      }
      return
    }
    if (e.key === 'ArrowLeft' && selectedField && !query) {
      e.preventDefault()
      setSelectedField(null)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (totalNavCount > 0) setActiveIdx((i) => (i + 1) % totalNavCount)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (totalNavCount > 0) setActiveIdx((i) => (i - 1 + totalNavCount) % totalNavCount)
      return
    }
    if (e.key === 'Enter' || (e.key === 'ArrowRight' && !selectedField && !query)) {
      e.preventDefault()
      if (selectedField === 'content') {
        applyContentSearch()
        return
      }
      if (!selectedField) {
        if (showQuickContentRow && activeIdx === 0) {
          applyContentSearch()
          return
        }
        const fieldIdx = showQuickContentRow ? activeIdx - 1 : activeIdx
        const target = (currentItems as typeof FIELD_ORDER)[fieldIdx]
        if (target) {
          setSelectedField(target.field)
          setQuery('')
        }
        return
      }
      const targetOpt = (currentItems as ValueOption[])[activeIdx]
      if (targetOpt) {
        selectValueOption(selectedField, targetOpt)
      }
    }
  }

  const activeFieldMeta = selectedField
    ? FIELD_ORDER.find((f) => f.field === selectedField) ?? null
    : null

  return (
    <div
      ref={menuRef}
      onClick={(e) => e.stopPropagation()}
      className={`absolute ${anchorClassName} w-[252px] rounded-[11px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] border border-[var(--border-subtle)] overflow-hidden z-50 select-none`}
    >
      {/* Top input row */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)]">
        {activeFieldMeta ? (
          <button
            type="button"
            onClick={() => {
              setSelectedField(null)
              setQuery('')
            }}
            className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] shrink-0"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>{t(activeFieldMeta.labelKey)}</span>
          </button>
        ) : null}

        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            selectedField === 'content' ? t('filter.contentPrompt') : t('filter.addFilter')
          }
          className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />

        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-semibold text-[var(--text-muted)] shrink-0">
          F
        </kbd>
      </div>

      {/* Options list */}
      <div className="p-1 max-h-[340px] overflow-y-auto space-y-0.5">
        {selectedField === 'content' ? (
          query.trim() ? (
            <button
              type="button"
              onClick={applyContentSearch}
              className="w-full h-[30px] px-2.5 rounded-[7px] bg-[var(--bg-hover)] flex items-center gap-2 text-[12px] font-medium text-[var(--text-primary)] text-left"
            >
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span className="truncate">{t('filter.contentContains', { q: query.trim() })}</span>
            </button>
          ) : (
            <div className="px-2.5 py-3 text-[11.5px] text-[var(--text-muted)]">
              {t('filter.contentPrompt')}
            </div>
          )
        ) : !selectedField ? (
          <>
            {showQuickContentRow && (
              <button
                type="button"
                onMouseEnter={() => setActiveIdx(0)}
                onClick={applyContentSearch}
                className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center gap-2 text-[12px] font-medium text-left transition-colors ${
                  activeIdx === 0
                    ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                <span className="truncate">{t('filter.contentContains', { q: query.trim() })}</span>
              </button>
            )}

            {(currentItems as typeof FIELD_ORDER).map((item, rawIdx) => {
              const idx = showQuickContentRow ? rawIdx + 1 : rawIdx
              const active = idx === activeIdx
              return (
                <button
                  key={item.field}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    setSelectedField(item.field)
                    setQuery('')
                  }}
                  className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between gap-2 text-[12.5px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    {renderFilterFieldIcon(item.field)}
                    <span className="truncate">{t(item.labelKey)}</span>
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                </button>
              )
            })}

            {totalNavCount === 0 && (
              <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--text-muted)]">
                {t('filter.noMatches')}
              </div>
            )}
          </>
        ) : (
          <>
            {(currentItems as ValueOption[]).map((opt, idx) => {
              const active = idx === activeIdx
              const alreadySelected = filters.some(
                (f) => f.field === selectedField && f.value.toLowerCase() === opt.value.toLowerCase()
              )
              return (
                <button
                  key={opt.value}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => selectValueOption(selectedField, opt)}
                  className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between gap-2 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {opt.icon}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {alreadySelected && (
                    <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                  )}
                </button>
              )
            })}

            {currentItems.length === 0 && (
              <div className="px-2.5 py-3 text-center text-[11.5px] text-[var(--text-muted)]">
                {t('filter.noMatches')}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
