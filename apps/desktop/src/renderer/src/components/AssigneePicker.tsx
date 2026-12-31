import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Send } from 'lucide-react'
import type { IssueAssignee, RailIssue, RailSnapshot } from '../../../shared/types'
import { useI18n } from '../i18n'
import { UnassignedAvatar } from './StatusIcons'

export function collectAssigneeCandidates(snapshot: RailSnapshot | null): IssueAssignee[] {
  if (!snapshot) return []
  const byLogin = new Map<string, IssueAssignee>()

  for (const acc of snapshot.accounts) {
    if (!acc.login) continue
    const key = acc.login.toLowerCase()
    const prev = byLogin.get(key)
    if (!prev || (!prev.avatarUrl && acc.avatarUrl)) {
      byLogin.set(key, { login: acc.login, avatarUrl: acc.avatarUrl })
    }
  }

  for (const issue of snapshot.issues) {
    try {
      const arr = JSON.parse(issue.assigneesJson) as IssueAssignee[]
      if (!Array.isArray(arr)) continue
      for (const a of arr) {
        if (!a?.login) continue
        const key = a.login.toLowerCase()
        const prev = byLogin.get(key)
        if (!prev || (!prev.avatarUrl && a.avatarUrl)) {
          byLogin.set(key, { login: a.login, avatarUrl: a.avatarUrl ?? '' })
        }
      }
    } catch {
      // ignore malformed json
    }
  }

  return Array.from(byLogin.values())
}

interface Props {
  issue: RailIssue
  candidates: IssueAssignee[]
  anchorRect: DOMRect
  onClose: () => void
  onSelect: (assignees: IssueAssignee[]) => void
}

interface AssigneeChoice {
  key: string
  label: string
  assignee: IssueAssignee | null
  shortcut?: string
  isCustom?: boolean
}

function parseIssueAssignees(issue: RailIssue): IssueAssignee[] {
  try {
    const arr = JSON.parse(issue.assigneesJson) as IssueAssignee[]
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

export function AssigneePicker({
  issue,
  candidates,
  anchorRect,
  onClose,
  onSelect
}: Props): React.ReactElement {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const currentAssignees = useMemo(() => parseIssueAssignees(issue), [issue])
  const currentFirstLogin = currentAssignees[0]?.login.toLowerCase() ?? null

  const baseChoices = useMemo<AssigneeChoice[]>(() => {
    const merged = new Map<string, IssueAssignee>()
    for (const c of candidates) {
      merged.set(c.login.toLowerCase(), c)
    }
    for (const a of currentAssignees) {
      const k = a.login.toLowerCase()
      if (!merged.has(k)) merged.set(k, a)
    }

    const list = Array.from(merged.values())
    const rows: AssigneeChoice[] = [
      { key: '__none__', label: t('common.unassigned'), assignee: null, shortcut: '0' }
    ]
    list.forEach((a, idx) => {
      rows.push({
        key: a.login.toLowerCase(),
        label: a.login,
        assignee: a,
        shortcut: idx < 9 ? String(idx + 1) : undefined
      })
    })
    return rows
  }, [candidates, currentAssignees, t])

  const { filtered, customChoice } = useMemo(() => {
    const q = query.trim()
    const ql = q.toLowerCase()
    if (!ql) {
      return { filtered: baseChoices, customChoice: null as AssigneeChoice | null }
    }
    const matched = baseChoices.filter(
      (c) => c.label.toLowerCase().includes(ql) || c.shortcut === ql
    )
    const exactExists = baseChoices.some(
      (c) => c.assignee && c.assignee.login.toLowerCase() === ql
    )
    const custom: AssigneeChoice | null = exactExists
      ? null
      : {
          key: `__custom__:${q}`,
          label: `Assign to "${q}"`,
          assignee: { login: q, avatarUrl: '' },
          isCustom: true
        }
    return { filtered: matched, customChoice: custom }
  }, [baseChoices, query])

  const allNavigable = useMemo(
    () => (customChoice ? [...filtered, customChoice] : filtered),
    [filtered, customChoice]
  )

  useEffect(() => {
    const idx = allNavigable.findIndex((c) =>
      currentFirstLogin ? c.assignee?.login.toLowerCase() === currentFirstLogin : c.assignee === null
    )
    setActiveIdx(idx >= 0 ? idx : 0)
  }, [allNavigable, currentFirstLogin])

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
  const estimatedHeight = Math.min(340, 64 + Math.max(1, allNavigable.length) * 32 + (customChoice ? 26 : 0))
  const left = Math.max(12, Math.min(anchorRect.left, window.innerWidth - popoverWidth - 12))
  const top =
    anchorRect.bottom + estimatedHeight + 12 > window.innerHeight
      ? Math.max(12, anchorRect.top - estimatedHeight - 4)
      : anchorRect.bottom + 6

  const choose = (choice: AssigneeChoice) => {
    onSelect(choice.assignee ? [choice.assignee] : [])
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
      setActiveIdx((i) => (allNavigable.length > 0 ? (i + 1) % allNavigable.length : 0))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) =>
        allNavigable.length > 0 ? (i - 1 + allNavigable.length) % allNavigable.length : 0
      )
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const item = allNavigable[activeIdx]
      if (item) choose(item)
      return
    }
    if (!query && /^[0-9]$/.test(e.key)) {
      const match = baseChoices.find((c) => c.shortcut === e.key)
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
          placeholder={t('picker.assigneePlaceholder')}
          className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-ui)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
        />
        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px] font-medium text-[var(--text-muted)]">
          A
        </kbd>
      </div>

      <div className="px-1.5 pt-1 space-y-0.5 max-h-[260px] overflow-y-auto">
        {filtered.map((choice, idx) => {
          const isCurrent = choice.assignee
            ? currentAssignees.some(
                (a) => a.login.toLowerCase() === choice.assignee!.login.toLowerCase()
              )
            : currentAssignees.length === 0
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
                {choice.assignee === null ? (
                  <UnassignedAvatar size={16} />
                ) : choice.assignee.avatarUrl ? (
                  <img
                    src={choice.assignee.avatarUrl}
                    alt={choice.assignee.login}
                    className="w-4 h-4 rounded-full object-cover shrink-0 bg-[var(--bg-surface)]"
                  />
                ) : (
                  <span className="w-4 h-4 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-[9.5px] font-semibold flex items-center justify-center uppercase shrink-0">
                    {choice.assignee.login.slice(0, 1)}
                  </span>
                )}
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

        {customChoice && (
          <div className="pt-1.5 mt-1 border-t border-[var(--border-subtle)]">
            <div className="px-2 pb-1 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
              {t('picker.githubUser')}
            </div>
            <button
              type="button"
              onMouseEnter={() => setActiveIdx(filtered.length)}
              onClick={() => choose(customChoice)}
              className={`w-full h-[30px] px-2 rounded-[6px] flex items-center gap-2.5 text-[length:var(--fs-ui)] transition-colors ${
                activeIdx === filtered.length
                  ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Send className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
              <span className="truncate font-normal text-[var(--text-primary)]">
                {customChoice.label}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
