import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import type { ProjectFieldOption, RailIssue } from '../../../shared/types'
import { useI18n } from '../i18n'
import { PriorityBadge, resolvePriorityTier, type PriorityTier } from './StatusIcons'

interface Props {
  issue: RailIssue
  priorityOptions: ProjectFieldOption[]
  anchorRect: DOMRect
  onClose: () => void
  onSelect: (optionId: string | null, priorityName: string | null) => void
}

interface PriorityChoice {
  key: string
  tier: PriorityTier
  label: string
  shortcut?: string
  optionId: string | null
  priorityName: string | null
}

const CANONICAL_TIERS: Array<{
  tier: PriorityTier
  label: string
  shortcut: string
  fallbackName: string | null
}> = [
  { tier: 'none', label: 'No priority', shortcut: '0', fallbackName: null },
  { tier: 'urgent', label: 'Urgent', shortcut: '1', fallbackName: 'Urgent' },
  { tier: 'high', label: 'High', shortcut: '2', fallbackName: 'High' },
  { tier: 'medium', label: 'Medium', shortcut: '3', fallbackName: 'Medium' },
  { tier: 'low', label: 'Low', shortcut: '4', fallbackName: 'Low' }
]

export function PriorityPicker({
  issue,
  priorityOptions,
  anchorRect,
  onClose,
  onSelect
}: Props): React.ReactElement {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const choices = useMemo<PriorityChoice[]>(() => {
    const matchedOptionIds = new Set<string>()
    const rows: PriorityChoice[] = CANONICAL_TIERS.map((canon) => {
      if (canon.tier === 'none') {
        const noneOpt = priorityOptions.find((o) => resolvePriorityTier(o.name) === 'none')
        if (noneOpt) matchedOptionIds.add(noneOpt.id)
        return {
          key: 'none',
          tier: 'none',
          label: 'No priority',
          shortcut: canon.shortcut,
          optionId: noneOpt?.id ?? null,
          priorityName: null
        }
      }
      const match = priorityOptions.find((o) => resolvePriorityTier(o.name) === canon.tier)
      if (match) matchedOptionIds.add(match.id)
      return {
        key: canon.tier,
        tier: canon.tier,
        label: canon.label,
        shortcut: canon.shortcut,
        optionId: match?.id ?? null,
        priorityName: match?.name ?? canon.fallbackName
      }
    })

    for (const opt of priorityOptions) {
      if (!matchedOptionIds.has(opt.id)) {
        rows.push({
          key: opt.id,
          tier: resolvePriorityTier(opt.name),
          label: opt.name,
          optionId: opt.id,
          priorityName: opt.name
        })
      }
    }

    return rows
  }, [priorityOptions])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return choices
    return choices.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        (c.priorityName ?? '').toLowerCase().includes(q) ||
        c.shortcut === q
    )
  }, [choices, query])

  const currentTier = resolvePriorityTier(issue.priorityName)

  useEffect(() => {
    const idx = filtered.findIndex((c) => c.tier === currentTier)
    setActiveIdx(idx >= 0 ? idx : 0)
  }, [filtered, currentTier])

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

  const popoverWidth = 232
  const estimatedHeight = 228
  const left = Math.max(12, Math.min(anchorRect.left, window.innerWidth - popoverWidth - 12))
  const top =
    anchorRect.bottom + estimatedHeight > window.innerHeight
      ? Math.max(12, anchorRect.top - estimatedHeight - 4)
      : anchorRect.bottom + 6

  const choose = (choice: PriorityChoice) => {
    onSelect(choice.optionId, choice.priorityName)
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
    if (!query && ['0', '1', '2', '3', '4'].includes(e.key)) {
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
      {/* Top search input row */}
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)]">
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t('picker.priorityPlaceholder')}
          className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />
        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
          P
        </kbd>
      </div>

      {/* Options list */}
      <div className="px-1.5 pt-1 space-y-0.5">
        {filtered.map((choice, idx) => {
          const isCurrent =
            choice.tier === 'none'
              ? currentTier === 'none'
              : choice.priorityName?.toLowerCase() === (issue.priorityName ?? '').toLowerCase() ||
                choice.tier === currentTier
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
                <PriorityBadge
                  priorityName={choice.tier === 'none' ? null : choice.priorityName}
                  showLabel={false}
                  subtleWhenEmpty={false}
                />
                <span className="truncate font-normal text-[var(--text-primary)]">
                  {choice.label}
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
            {t('picker.noMatchingPriority')}
          </div>
        )}
      </div>
    </div>
  )
}
