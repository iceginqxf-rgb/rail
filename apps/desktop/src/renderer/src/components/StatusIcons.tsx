import React from 'react'
import { normalizeStatusKey } from '../../../shared/helpers'
import { translate, useI18n, type ResolvedLanguage } from '../i18n'

export function StatusIcon({
  statusName,
  size = 14
}: {
  statusName: string
  size?: number
}): React.ReactElement {
  const key = normalizeStatusKey(statusName)
  const lower = statusName.trim().toLowerCase()

  if (key === 'done') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle cx="7" cy="7" r="6" fill="var(--status-done)" />
        <path
          d="M4.35 7.25L6.1 9L9.7 5.2"
          stroke="var(--status-cutout)"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (key === 'duplicate' || lower.includes('duplicate')) {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle cx="7" cy="7" r="6" fill="var(--status-canceled)" />
        <path
          d="M5.1 9.1L7.3 4.9M6.9 9.1L9.1 4.9"
          stroke="var(--status-cutout)"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    )
  }

  if (key === 'canceled') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle cx="7" cy="7" r="6" fill="var(--status-canceled)" />
        <path
          d="M4.85 4.85L9.15 9.15M9.15 4.85L4.85 9.15"
          stroke="var(--status-cutout)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    )
  }

  if (key === 'in_progress') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle cx="7" cy="7" r="5.5" stroke="var(--status-progress)" strokeWidth="1.45" />
        <path d="M7 3.8A3.2 3.2 0 0 1 7 10.2V3.8Z" fill="var(--status-progress)" />
      </svg>
    )
  }

  if (key === 'in_review') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle cx="7" cy="7" r="5.5" stroke="var(--status-review)" strokeWidth="1.45" />
        <path d="M7 3.8A3.2 3.2 0 1 1 3.8 7H7V3.8Z" fill="var(--status-review)" />
      </svg>
    )
  }

  if (key === 'backlog') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
        <circle
          cx="7"
          cy="7"
          r="5.5"
          stroke="var(--status-backlog)"
          strokeWidth="1.45"
          strokeDasharray="1.4 2.056"
        />
      </svg>
    )
  }

  // Default Todo
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" className="shrink-0">
      <circle cx="7" cy="7" r="5.5" stroke="var(--status-todo)" strokeWidth="1.45" />
    </svg>
  )
}

export type PriorityTier = 'none' | 'urgent' | 'high' | 'medium' | 'low'

export function resolvePriorityTier(priorityName: string | null | undefined): PriorityTier {
  const norm = (priorityName ?? '').trim().toLowerCase()
  if (!norm || norm === 'none' || norm === 'no priority') return 'none'
  if (norm === 'p0' || norm.includes('urgent')) return 'urgent'
  if (norm === 'p1' || norm.includes('high')) return 'high'
  if (norm === 'p2' || norm.includes('medium') || norm.includes('normal')) return 'medium'
  if (norm === 'p3' || norm.includes('low')) return 'low'
  return 'medium'
}

export function PriorityBadge({
  priorityName,
  showLabel = true,
  subtleWhenEmpty = true
}: {
  priorityName: string | null
  showLabel?: boolean
  subtleWhenEmpty?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const tier = resolvePriorityTier(priorityName)
  const isEmpty = tier === 'none'
  const label = priorityName ?? ''
  const bars = tier === 'high' ? 3 : tier === 'medium' ? 2 : tier === 'low' ? 1 : 0

  return (
    <span
      className={`inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] ${
        isEmpty && subtleWhenEmpty ? 'opacity-35 group-hover:opacity-85 transition-opacity' : ''
      }`}
      title={priorityName ? t('icon.priority', { label }) : t('icon.setPriority')}
    >
      {isEmpty ? (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="shrink-0">
          <rect x="1.3" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
          <rect x="5.8" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
          <rect x="10.3" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
        </svg>
      ) : tier === 'urgent' ? (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="shrink-0">
          <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--priority-active)" />
          <rect x="6.35" y="3.5" width="1.3" height="4.4" rx="0.65" fill="var(--status-cutout)" />
          <circle cx="7" cy="9.8" r="0.8" fill="var(--status-cutout)" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="shrink-0">
          <rect
            x="1.5"
            y="7.6"
            width="2.3"
            height="4.2"
            rx="0.65"
            fill={bars >= 1 ? 'var(--priority-active)' : 'var(--priority-inactive)'}
          />
          <rect
            x="5.75"
            y="5.0"
            width="2.3"
            height="6.8"
            rx="0.65"
            fill={bars >= 2 ? 'var(--priority-active)' : 'var(--priority-inactive)'}
          />
          <rect
            x="10.0"
            y="2.4"
            width="2.3"
            height="9.4"
            rx="0.65"
            fill={bars >= 3 ? 'var(--priority-active)' : 'var(--priority-inactive)'}
          />
        </svg>
      )}
      {showLabel && label && <span className="text-[var(--text-primary)]">{label}</span>}
    </span>
  )
}

export function ProgressRingPill({
  completed,
  total,
  onClick
}: {
  completed: number
  total: number
  onClick?: (e: React.MouseEvent) => void
}): React.ReactElement {
  const { t } = useI18n()
  const pct = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0
  const r = 4.5
  const c = 2 * Math.PI * r
  const offset = c * (1 - pct)

  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 h-[22px] px-1.5 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[length:var(--fs-meta)] font-normal tabular-nums text-[var(--text-muted)] hover:text-[var(--text-secondary)] shrink-0 transition-colors"
      title={t('icon.subProgress', { completed, total })}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" className="shrink-0 -rotate-90">
        <circle
          cx="6"
          cy="6"
          r={r}
          fill="none"
          stroke="var(--border-strong)"
          strokeWidth="1.25"
        />
        {pct > 0 && (
          <circle
            cx="6"
            cy="6"
            r={r}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="1.25"
            strokeDasharray={c}
            strokeDashoffset={offset}
            strokeLinecap="round"
          />
        )}
      </svg>
      <span>
        {completed}/{total}
      </span>
    </button>
  )
}

export function MiniProgressRing({
  pct,
  size = 14
}: {
  pct: number
  size?: number
}): React.ReactElement {
  const clamped = Math.min(1, Math.max(0, pct))
  const r = 4.6
  const c = 2 * Math.PI * r
  const offset = c * (1 - clamped)

  return (
    <svg width={size} height={size} viewBox="0 0 12 12" className="shrink-0 -rotate-90">
      <circle
        cx="6"
        cy="6"
        r={r}
        fill="none"
        stroke="var(--border-strong)"
        strokeWidth="1.4"
      />
      {clamped > 0 && (
        <circle
          cx="6"
          cy="6"
          r={r}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="1.4"
          strokeDasharray={c}
          strokeDashoffset={offset}
          strokeLinecap="round"
        />
      )}
    </svg>
  )
}

export function UnassignedAvatar({ size = 16 }: { size?: number }): React.ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="shrink-0 text-[var(--text-muted)] opacity-60"
    >
      <circle
        cx="8"
        cy="8"
        r="6.25"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeDasharray="2 1.8"
      />
      <circle cx="8" cy="6.4" r="1.8" fill="currentColor" />
      <path
        d="M4.8 11.7C5.5 10.2 6.65 9.5 8 9.5C9.35 9.5 10.5 10.2 11.2 11.7"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function formatShortDate(iso: string, lang: ResolvedLanguage = 'en-US'): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString(lang, { month: 'short', day: 'numeric' })
}

export function formatTimeInStatus(iso: string, lang: ResolvedLanguage = 'en-US'): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return '—'
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60_000)
  const zh = lang === 'zh-CN'
  if (mins < 1) return zh ? '<1分钟' : '<1m'
  if (mins < 60) return zh ? `${mins}分钟` : `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return zh ? `${hours}小时` : `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 14) return zh ? `${days}天` : `${days}d`
  const weeks = Math.floor(days / 7)
  if (weeks < 8) return zh ? `${weeks}周` : `${weeks}w`
  const months = Math.max(1, Math.floor(days / 30))
  return zh ? `${months}个月` : `${months}mo`
}

export function formatRelativeTime(iso: string, lang: ResolvedLanguage = 'en-US'): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return ''
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return translate(lang, 'time.justNow')
  if (mins < 60) return translate(lang, 'time.minutesAgo', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return translate(lang, 'time.hoursAgo', { n: hours })
  const days = Math.floor(hours / 24)
  if (days < 14) return translate(lang, 'time.daysAgo', { n: days })
  return formatShortDate(iso, lang)
}
