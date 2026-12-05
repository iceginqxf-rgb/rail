import React, { useState } from 'react'
import { Plus, X } from 'lucide-react'
import type { IssueFilterCondition, FilterField } from '../../../shared/issue-filters'
import type { AgentProviderId, ProjectFieldOption, RailIssue } from '../../../shared/types'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'
import { FilterMenu, renderFilterFieldIcon } from './FilterMenu'
import { PriorityBadge, StatusIcon, UnassignedAvatar } from './StatusIcons'

const FIELD_LABEL_KEYS: Record<FilterField, MessageKey> = {
  status: 'filter.fieldStatus',
  priority: 'filter.fieldPriority',
  assignee: 'filter.fieldAssignee',
  agent: 'filter.fieldAgent',
  agent_status: 'filter.fieldAgentStatus',
  label: 'filter.fieldLabel',
  issue_type: 'filter.fieldIssueType',
  repo: 'filter.fieldRepo',
  updated: 'filter.fieldUpdated',
  content: 'filter.fieldContent'
}

function ValueVisual({ cond }: { cond: IssueFilterCondition }): React.ReactNode {
  if (cond.field === 'status') {
    return <StatusIcon statusName={cond.value} size={12} />
  }
  if (cond.field === 'priority') {
    return (
      <PriorityBadge
        priorityName={cond.value === '__none__' ? null : cond.value}
        showLabel={false}
        subtleWhenEmpty={false}
      />
    )
  }
  if (cond.field === 'assignee') {
    if (cond.value === '__unassigned__') return <UnassignedAvatar size={13} />
    if (cond.avatarUrl) {
      return (
        <img
          src={cond.avatarUrl}
          alt={cond.label ?? cond.value}
          className="w-3.5 h-3.5 rounded-full object-cover shrink-0"
        />
      )
    }
    return null
  }
  if (cond.field === 'agent' && cond.value !== '__any__' && cond.value !== '__none__') {
    return <AgentProviderIcon provider={cond.value as AgentProviderId} size={12} />
  }
  if (cond.field === 'label') {
    return (
      <span
        className="w-2 h-2 rounded-full shrink-0"
        style={{
          backgroundColor: cond.color ? `#${cond.color.replace(/^#/, '')}` : 'var(--border-strong)'
        }}
      />
    )
  }
  return null
}

export function FilterBar({
  issues,
  statusOptions,
  priorityOptions
}: {
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  priorityOptions: ProjectFieldOption[]
}): React.ReactElement | null {
  const { t } = useI18n()
  const { filters, toggleFilterOperator, removeFilter, clearFilters } = useRailStore()
  const [addOpen, setAddOpen] = useState(false)

  if (filters.length === 0) return null

  return (
    <div className="min-h-[38px] px-4 py-1.5 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] select-none">
      <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
        {filters.map((cond) => {
          const isNeg = cond.operator === 'is_not'
          const opText =
            cond.field === 'content'
              ? isNeg
                ? t('filter.opNotContains')
                : t('filter.opContains')
              : isNeg
                ? t('filter.opIsNot')
                : t('filter.opIs')

          return (
            <div
              key={cond.id}
              className="inline-flex items-stretch h-[24px] rounded-[6px] border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11.5px] shadow-2xs overflow-hidden max-w-full"
            >
              <span className="inline-flex items-center gap-1 px-2 text-[var(--text-secondary)] font-medium bg-[var(--bg-surface)] border-r border-[var(--border-subtle)] shrink-0">
                {renderFilterFieldIcon(cond.field)}
                <span>{t(FIELD_LABEL_KEYS[cond.field])}</span>
              </span>

              <button
                type="button"
                onClick={() => toggleFilterOperator(cond.id)}
                className="px-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border-r border-[var(--border-subtle)] font-medium transition-colors shrink-0"
                title={t('filter.opToggleTooltip')}
              >
                {opText}
              </button>

              <span className="inline-flex items-center gap-1.5 px-2 text-[var(--text-primary)] font-medium min-w-0">
                <ValueVisual cond={cond} />
                <span className="truncate max-w-[160px]">{cond.label ?? cond.value}</span>
              </span>

              <button
                type="button"
                onClick={() => removeFilter(cond.id)}
                className="px-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border-l border-[var(--border-subtle)] flex items-center justify-center transition-colors shrink-0"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )
        })}

        <div className="relative">
          <button
            type="button"
            onClick={() => setAddOpen((v) => !v)}
            className="w-[24px] h-[24px] rounded-[6px] border border-dashed border-[var(--border-subtle)] hover:border-[var(--border-strong)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            title={t('filter.addMoreTooltip')}
          >
            <Plus className="w-3 h-3" />
          </button>

          {addOpen && (
            <FilterMenu
              issues={issues}
              statusOptions={statusOptions}
              priorityOptions={priorityOptions}
              onClose={() => setAddOpen(false)}
            />
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={clearFilters}
        className="text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] px-2 py-0.5 rounded-[5px] hover:bg-[var(--bg-hover)] shrink-0 transition-colors"
      >
        {t('common.clear')}
      </button>
    </div>
  )
}
