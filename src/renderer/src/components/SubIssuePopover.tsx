import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { RailIssue } from '../../../shared/types'
import { useI18n } from '../i18n'
import { PriorityBadge, StatusIcon } from './StatusIcons'

interface Props {
  subIssues: RailIssue[]
  anchorRect: DOMRect
  onClose: () => void
  onSelectSubIssue: (sub: RailIssue) => void
  isInlineExpanded?: boolean
  onToggleInlineExpand?: () => void
}

export function SubIssuePopover({
  subIssues,
  anchorRect,
  onClose,
  onSelectSubIssue,
  isInlineExpanded,
  onToggleInlineExpand
}: Props): React.ReactElement {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return subIssues
    return subIssues.filter(
      (s) => s.title.toLowerCase().includes(q) || `#${s.number}`.includes(q)
    )
  }, [subIssues, query])

  useEffect(() => {
    setActiveIdx(0)
  }, [filtered])

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    window.addEventListener('mousedown', onMouseDown)
    return () => window.removeEventListener('mousedown', onMouseDown)
  }, [onClose])

  const popoverWidth = 380
  const estimatedHeight = Math.min(430, 88 + Math.max(1, filtered.length) * 34 + (onToggleInlineExpand ? 40 : 0))
  const left = Math.max(12, Math.min(anchorRect.left, window.innerWidth - popoverWidth - 12))
  const top =
    anchorRect.bottom + estimatedHeight + 12 > window.innerHeight
      ? Math.max(12, anchorRect.top - estimatedHeight - 6)
      : anchorRect.bottom + 6

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) =>
        filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
      )
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const target = filtered[activeIdx]
      if (target) {
        onSelectSubIssue(target)
        onClose()
      }
    }
  }

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      style={{ left, top, width: popoverWidth }}
      className="fixed rounded-[11px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] py-1.5 z-50 select-none overflow-hidden"
    >
      {/* Top search input row (1:1 Linear "Open sub-issue...") */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--border-subtle)]">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('picker.subIssuePlaceholder')}
          className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />
        <div className="flex items-center gap-1 shrink-0">
          <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
            ⌘
          </kbd>
          <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
            ⇧
          </kbd>
          <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
            ↓
          </kbd>
        </div>
      </div>

      <div className="px-3 pt-2 pb-1 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)]">
        {t('picker.navigation')}
      </div>

      <div className="px-1.5 pb-1 space-y-0.5 max-h-[320px] overflow-y-auto">
        {filtered.map((sub, idx) => {
          const isHighlighted = idx === activeIdx
          return (
            <button
              key={sub.projectItemId}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => {
                onSelectSubIssue(sub)
                onClose()
              }}
              className={`w-full h-[34px] px-2.5 rounded-[7px] flex items-center justify-between gap-2.5 text-left transition-colors ${
                isHighlighted
                  ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0 flex-1">
                <StatusIcon statusName={sub.statusName} size={14} />
                <span className="text-[length:var(--fs-meta)] text-[var(--text-id)] tabular-nums shrink-0">
                  #{sub.number}
                </span>
                <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                  {sub.title}
                </span>
              </span>
              <span className="shrink-0">
                <PriorityBadge
                  priorityName={sub.priorityName}
                  showLabel={false}
                  subtleWhenEmpty={false}
                />
              </span>
            </button>
          )
        })}

        {filtered.length === 0 && (
          <div className="px-2.5 py-2 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
            {t('picker.noMatchingSubIssue')}
          </div>
        )}
      </div>

      {onToggleInlineExpand && (
        <div className="mt-1 pt-1 px-1.5 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => {
              onToggleInlineExpand()
              onClose()
            }}
            className="w-full h-[30px] px-2.5 rounded-[6px] flex items-center gap-2 text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          >
            {isInlineExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            )}
            <span>
              {isInlineExpanded ? t('picker.collapseInlineSubs') : t('picker.expandInlineSubs')}
            </span>
          </button>
        </div>
      )}
    </div>
  )
}
