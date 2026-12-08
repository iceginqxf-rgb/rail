import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { normalizeStatusKey } from '../../../shared/helpers'
import type { ProjectFieldOption, RailIssue } from '../../../shared/types'
import { useI18n } from '../i18n'
import { formatTimeInStatus, StatusIcon } from './StatusIcons'

const WORKFLOW_ORDER = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled', 'duplicate']

function workflowRank(name: string): number {
  const lower = name.trim().toLowerCase()
  const key = lower.includes('duplicate') ? 'duplicate' : normalizeStatusKey(name)
  const idx = WORKFLOW_ORDER.indexOf(key)
  return idx >= 0 ? idx : WORKFLOW_ORDER.length
}

export function StatusHoverTooltip({
  statusName,
  updatedAt,
  anchorRect
}: {
  statusName: string
  updatedAt: string
  anchorRect: DOMRect
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const width = 212
  const estimatedHeight = 98
  const left = Math.max(12, Math.min(anchorRect.left - 8, window.innerWidth - width - 12))
  const top =
    anchorRect.bottom + estimatedHeight + 12 > window.innerHeight
      ? Math.max(12, anchorRect.top - estimatedHeight - 8)
      : anchorRect.bottom + 8

  return (
    <div
      style={{ left, top, width }}
      className="pointer-events-none fixed z-50 rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] select-none overflow-hidden"
    >
      <div className="px-3 py-2.5 space-y-2">
        <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">
          {t('header.propTimeInStatus')}
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="flex items-center gap-2 min-w-0 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)]">
            <StatusIcon statusName={statusName} size={14} />
            <span className="truncate">{statusName || 'Todo'}</span>
          </span>
          <span className="text-[length:var(--fs-meta)] tabular-nums text-[var(--text-secondary)] shrink-0">
            {formatTimeInStatus(updatedAt, lang)}
          </span>
        </div>
      </div>

      <div className="border-t border-[var(--border-subtle)] px-3 py-2 flex items-center justify-between text-[length:var(--fs-meta)]">
        <span className="text-[var(--text-secondary)]">{t('picker.changeStatus')}</span>
        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
          S
        </kbd>
      </div>
    </div>
  )
}

interface StatusChoice {
  key: string
  optionId: string | null
  name: string
  shortcut?: string
}

export function StatusPicker({
  issue,
  statusOptions,
  anchorRect,
  onClose,
  onSelect
}: {
  issue: RailIssue
  statusOptions: ProjectFieldOption[]
  anchorRect: DOMRect
  onClose: () => void
  onSelect: (optionId: string | null, statusName: string) => void
}): React.ReactElement {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const choices = useMemo<StatusChoice[]>(() => {
    const baseOptions: Array<{ id: string | null; name: string }> =
      statusOptions.length > 0
        ? statusOptions.map((o) => ({ id: o.id, name: o.name }))
        : [
            { id: null, name: 'Backlog' },
            { id: null, name: 'Todo' },
            { id: null, name: 'In Progress' },
            { id: null, name: 'In Review' },
            { id: null, name: 'Done' },
            { id: null, name: 'Canceled' }
          ]

    const sorted = [...baseOptions].sort((a, b) => workflowRank(a.name) - workflowRank(b.name))
    return sorted.map((opt, idx) => ({
      key: opt.id ?? opt.name,
      optionId: opt.id,
      name: opt.name,
      shortcut: idx < 9 ? String(idx + 1) : undefined
    }))
  }, [statusOptions])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return choices
    return choices.filter((c) => c.name.toLowerCase().includes(q) || c.shortcut === q)
  }, [choices, query])

  const currentNorm = normalizeStatusKey(issue.statusName)

  useEffect(() => {
    const idx = filtered.findIndex(
      (c) =>
        (issue.statusOptionId && c.optionId === issue.statusOptionId) ||
        c.name.toLowerCase() === issue.statusName.toLowerCase() ||
        normalizeStatusKey(c.name) === currentNorm
    )
    setActiveIdx(idx >= 0 ? idx : 0)
  }, [filtered, issue.statusOptionId, issue.statusName, currentNorm])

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

  const popoverWidth = 248
  const estimatedHeight = Math.min(340, 56 + Math.max(1, filtered.length) * 32)
  const left = Math.max(12, Math.min(anchorRect.left, window.innerWidth - popoverWidth - 12))
  const top =
    anchorRect.bottom + estimatedHeight > window.innerHeight
      ? Math.max(12, anchorRect.top - estimatedHeight - 4)
      : anchorRect.bottom + 6

  const choose = (choice: StatusChoice) => {
    onSelect(choice.optionId, choice.name)
    onClose()
  }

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
      const item = filtered[activeIdx]
      if (item) choose(item)
      return
    }
    if (!query && /^[1-9]$/.test(e.key)) {
      const match = choices.find((c) => c.shortcut === e.key)
      if (match) {
        e.preventDefault()
        choose(match)
      }
    }
  }

  return (
    <div
      ref={containerRef}
      onClick={(e) => e.stopPropagation()}
      style={{ left, top, width: popoverWidth }}
      className="fixed rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] py-1.5 z-50 select-none"
    >
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)]">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('picker.statusPlaceholder')}
          className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />
        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
          S
        </kbd>
      </div>

      <div className="px-1.5 pt-1 space-y-0.5 max-h-[280px] overflow-y-auto">
        {filtered.map((choice, idx) => {
          const isCurrent =
            (issue.statusOptionId && choice.optionId === issue.statusOptionId) ||
            choice.name.toLowerCase() === issue.statusName.toLowerCase() ||
            normalizeStatusKey(choice.name) === currentNorm
          const isHighlighted = idx === activeIdx

          return (
            <button
              key={choice.key}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => choose(choice)}
              className={`w-full h-[30px] px-2 rounded-[6px] flex items-center justify-between text-[length:var(--fs-ui)] transition-colors ${
                isHighlighted
                  ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <StatusIcon statusName={choice.name} size={14} />
                <span className="truncate font-normal text-[var(--text-primary)]">
                  {choice.name}
                </span>
              </span>

              <span className="flex items-center gap-2 shrink-0">
                {isCurrent && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                {choice.shortcut && (
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums w-3 text-right">
                    {choice.shortcut}
                  </span>
                )}
              </span>
            </button>
          )
        })}

        {filtered.length === 0 && (
          <div className="px-2.5 py-2 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
            {t('picker.noMatchingStatus')}
          </div>
        )}
      </div>
    </div>
  )
}
