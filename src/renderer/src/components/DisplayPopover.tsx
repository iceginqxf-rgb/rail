import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  ChevronDown,
  Kanban,
  LayoutList
} from 'lucide-react'
import type { CompletedIssuesWindow } from '../../../shared/issue-filters'
import { useI18n, type MessageKey } from '../i18n'
import {
  useRailStore,
  type DisplayProperties,
  type GroupingMode,
  type NestedSubIssuesMode,
  type OrderingMode
} from '../store/useRailStore'

interface PillSelectOption<T extends string> {
  value: T
  label: string
}

function PillSelect<T extends string>({
  value,
  options,
  onChange,
  widthClass = 'w-[144px]'
}: {
  value: T
  options: PillSelectOption<T>[]
  onChange: (next: T) => void
  widthClass?: string
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const activeOption = options.find((o) => o.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={ref} className={`relative ${widthClass} shrink-0`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`w-full h-[28px] px-2.5 rounded-full bg-[var(--bg-canvas)] border text-[12px] font-medium text-[var(--text-primary)] flex items-center justify-between gap-1.5 transition-colors ${
          open
            ? 'border-[var(--border-strong)] bg-[var(--bg-active-nav)]/40'
            : 'border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
        }`}
      >
        <span className="truncate">{activeOption?.label ?? value}</span>
        <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 min-w-full w-[166px] rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] border border-[var(--border-subtle)] p-1 z-50 space-y-0.5">
          {options.map((opt) => {
            const active = opt.value === value
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value)
                  setOpen(false)
                }}
                className={`w-full h-[28px] px-2.5 rounded-[7px] flex items-center justify-between gap-2 text-[12px] font-medium transition-colors ${
                  active
                    ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                }`}
              >
                <span className="truncate">{opt.label}</span>
                {active && <Check className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

const DISPLAY_PROPERTY_CHIPS: Array<{ key: keyof DisplayProperties; labelKey: MessageKey }> = [
  { key: 'id', labelKey: 'header.propId' },
  { key: 'status', labelKey: 'header.propStatus' },
  { key: 'assignee', labelKey: 'header.propAssignee' },
  { key: 'priority', labelKey: 'header.propPriority' },
  { key: 'labels', labelKey: 'header.propLabels' },
  { key: 'timeInStatus', labelKey: 'header.propTimeInStatus' },
  { key: 'repo', labelKey: 'header.propRepo' },
  { key: 'comments', labelKey: 'header.propComments' },
  { key: 'updated', labelKey: 'header.propUpdated' },
  { key: 'amp', labelKey: 'header.propAgent' }
]

export function DisplayPopover({
  onClose
}: {
  onClose?: () => void
}): React.ReactElement {
  const { t } = useI18n()
  const {
    activeTab,
    setActiveTab,
    viewLayout,
    setViewLayout,
    grouping,
    setGrouping,
    groupingDirection,
    toggleGroupingDirection,
    ordering,
    setOrdering,
    orderingDirection,
    toggleOrderingDirection,
    orderCompletedByRecency,
    setOrderCompletedByRecency,
    completedWindow,
    setCompletedWindow,
    showSubIssues,
    setShowSubIssues,
    nestedSubIssues,
    setNestedSubIssues,
    showEmptyGroups,
    setShowEmptyGroups,
    displayProperties,
    toggleDisplayProperty
  } = useRailStore()

  const renderToggle = (checked: boolean, onChange: (next: boolean) => void) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors ${
        checked ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
      }`}
    >
      <span
        className={`inline-block h-[14px] w-[14px] rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-[16px]' : 'translate-x-[2px]'
        }`}
      />
    </button>
  )

  const groupingOptions: PillSelectOption<GroupingMode>[] = [
    { value: 'status', label: t('header.groupStatus') },
    { value: 'priority', label: t('header.groupPriority') },
    { value: 'assignee', label: t('header.groupAssignee') },
    { value: 'agent', label: t('header.groupAgent') },
    { value: 'repo', label: t('header.groupRepo') },
    { value: 'none', label: t('header.groupNone') }
  ]

  const orderingOptions: PillSelectOption<OrderingMode>[] = [
    { value: 'priority', label: t('header.orderPriority') },
    { value: 'updated', label: t('header.orderUpdated') },
    { value: 'number', label: t('header.orderNumber') }
  ]

  const completedOptions: PillSelectOption<CompletedIssuesWindow>[] = [
    { value: 'all', label: t('header.completedAll') },
    { value: 'day', label: t('header.completedDay') },
    { value: 'week', label: t('header.completedWeek') },
    { value: 'month', label: t('header.completedMonth') },
    { value: 'hide', label: t('header.completedHidden') }
  ]

  const nestedOptions: PillSelectOption<NestedSubIssuesMode>[] = [
    { value: 'matching', label: t('header.nestedMatching') },
    { value: 'all', label: t('header.nestedAll') }
  ]

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="absolute right-0 top-full mt-1.5 w-[326px] max-w-[calc(100vw-24px)] rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] border border-[var(--border-subtle)] p-3 z-50 text-[12px] select-none"
    >
      {/* Linear full-pill List | Board segmented switcher */}
      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] mb-3">
        <button
          type="button"
          onClick={() => {
            setViewLayout('list')
            if (activeTab === 'overview' || activeTab === 'activity') {
              setActiveTab('issues')
            }
          }}
          className={`flex items-center justify-center gap-1.5 h-[28px] rounded-full text-[12px] font-medium transition-colors ${
            viewLayout === 'list'
              ? 'bg-[var(--bg-elevated)] shadow-2xs text-[var(--text-primary)] border border-[var(--border-subtle)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <LayoutList className="w-3.5 h-3.5" />
          <span>{t('header.list')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setViewLayout('board')
            if (activeTab === 'overview' || activeTab === 'activity') {
              setActiveTab('issues')
            }
          }}
          className={`flex items-center justify-center gap-1.5 h-[28px] rounded-full text-[12px] font-medium transition-colors ${
            viewLayout === 'board'
              ? 'bg-[var(--bg-elevated)] shadow-2xs text-[var(--text-primary)] border border-[var(--border-subtle)]'
              : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Kanban className="w-3.5 h-3.5" />
          <span>{t('header.board')}</span>
        </button>
      </div>

      {/* Section 1: Grouping, Ordering & Completed Recency */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-secondary)] font-medium">{t('header.grouping')}</span>
          <div className="flex items-center gap-1.5">
            {grouping !== 'none' && (
              <button
                type="button"
                onClick={toggleGroupingDirection}
                className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                title={groupingDirection === 'asc' ? t('header.sortAsc') : t('header.sortDesc')}
              >
                {groupingDirection === 'asc' ? (
                  <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                ) : (
                  <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <PillSelect value={grouping} options={groupingOptions} onChange={setGrouping} />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-secondary)] font-medium">{t('header.ordering')}</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleOrderingDirection}
              className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              title={orderingDirection === 'asc' ? t('header.sortAsc') : t('header.sortDesc')}
            >
              {orderingDirection === 'asc' ? (
                <ArrowUpNarrowWide className="w-3.5 h-3.5" />
              ) : (
                <ArrowDownWideNarrow className="w-3.5 h-3.5" />
              )}
            </button>
            <PillSelect value={ordering} options={orderingOptions} onChange={setOrdering} />
          </div>
        </div>

        <div className="flex items-center justify-between h-[26px]">
          <span className="text-[var(--text-secondary)] font-medium">
            {t('header.orderCompletedByRecency')}
          </span>
          {renderToggle(orderCompletedByRecency, setOrderCompletedByRecency)}
        </div>
      </div>

      <div className="my-2.5 border-t border-[var(--border-subtle)]" />

      {/* Section 2: Completed issues window & Show sub-issues */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[var(--text-secondary)] font-medium">
            {t('header.showCompleted')}
          </span>
          <PillSelect
            value={completedWindow}
            options={completedOptions}
            onChange={setCompletedWindow}
          />
        </div>

        <div className="flex items-center justify-between h-[26px]">
          <span className="text-[var(--text-secondary)] font-medium">
            {t('header.showSubIssues')}
          </span>
          {renderToggle(showSubIssues, setShowSubIssues)}
        </div>
      </div>

      <div className="my-2.5 border-t border-[var(--border-subtle)]" />

      {/* Section 3: View options + Display properties */}
      <div className="space-y-2.5">
        <div className="text-[11px] font-semibold text-[var(--text-muted)]">
          {viewLayout === 'list' ? t('header.listOptions') : t('header.boardOptions')}
        </div>

        {viewLayout === 'list' && showSubIssues && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[var(--text-secondary)] font-medium">
              {t('header.nestedSubIssues')}
            </span>
            <PillSelect
              value={nestedSubIssues}
              options={nestedOptions}
              onChange={setNestedSubIssues}
            />
          </div>
        )}

        <div className="flex items-center justify-between h-[26px]">
          <span className="text-[var(--text-secondary)] font-medium">
            {t('header.showEmptyGroups')}
          </span>
          {renderToggle(showEmptyGroups, setShowEmptyGroups)}
        </div>

        <div className="pt-0.5">
          <div className="text-[11px] font-medium text-[var(--text-muted)] mb-2">
            {t('header.displayProperties')}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {DISPLAY_PROPERTY_CHIPS.map((chip) => {
              const active = displayProperties[chip.key]
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => toggleDisplayProperty(chip.key)}
                  className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium border transition-colors ${
                    active
                      ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                      : 'bg-transparent border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  {t(chip.labelKey)}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {onClose && <span className="sr-only" onClick={onClose} />}
    </div>
  )
}
