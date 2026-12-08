import React, { useMemo, useState } from 'react'
import { Box } from 'lucide-react'
import { isCompletedStatus, normalizeStatusKey } from '../../../shared/helpers'
import type { RailIssue, RailProject } from '../../../shared/types'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore, type ProjectHealth } from '../store/useRailStore'
import { formatShortDate, StatusIcon } from './StatusIcons'

const HEALTH_META: Record<
  ProjectHealth,
  { labelKey: MessageKey; dotClass: string; badgeClass: string }
> = {
  on_track: {
    labelKey: 'activity.onTrack',
    dotClass: 'bg-[#22A06B]',
    badgeClass: 'text-[#22A06B] bg-[#22A06B]/10 border-[#22A06B]/25'
  },
  at_risk: {
    labelKey: 'activity.atRisk',
    dotClass: 'bg-[#E5A00D]',
    badgeClass: 'text-[#E5A00D] bg-[#E5A00D]/10 border-[#E5A00D]/25'
  },
  off_track: {
    labelKey: 'activity.offTrack',
    dotClass: 'bg-[#E5484D]',
    badgeClass: 'text-[#E5484D] bg-[#E5484D]/10 border-[#E5484D]/25'
  }
}

const HEALTH_ORDER: ProjectHealth[] = ['on_track', 'at_risk', 'off_track']

export function ProjectActivity({
  project,
  issues,
  compact = false
}: {
  project: RailProject
  issues: RailIssue[]
  compact?: boolean
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const { snapshot, projectUpdates, addProjectUpdate, selectIssue } = useRailStore()
  const [health, setHealth] = useState<ProjectHealth>('on_track')
  const [body, setBody] = useState('')

  const account = snapshot?.accounts.find((a) => a.login === project.accountLogin)
  const updates = projectUpdates[project.id] ?? []

  const stats = useMemo(() => {
    const scope = issues.length
    let started = 0
    let completed = 0
    for (const issue of issues) {
      const k = normalizeStatusKey(issue.statusName)
      if (issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)) {
        completed += 1
      } else if (k === 'in_progress' || k === 'in_review') {
        started += 1
      }
    }
    const pct = scope > 0 ? Math.round((completed / scope) * 100) : 0
    return { scope, started, completed, pct }
  }, [issues])

  const recentIssues = useMemo(
    () =>
      [...issues]
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
        .slice(0, 12),
    [issues]
  )

  const cycleHealth = () => {
    const idx = HEALTH_ORDER.indexOf(health)
    setHealth(HEALTH_ORDER[(idx + 1) % HEALTH_ORDER.length])
  }

  const handlePost = () => {
    if (!body.trim()) return
    addProjectUpdate(project.id, health, body, project.accountLogin)
    setBody('')
  }

  const healthInfo = HEALTH_META[health]

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div
        className={`max-w-[680px] mx-auto ${
          compact ? 'px-4 py-5 space-y-5' : 'px-6 py-8 space-y-6'
        }`}
      >
        {/* Linear-style Project Update composer card */}
        <div className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-3.5">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center px-2 py-0.5 rounded-[5px] bg-[var(--bg-active-nav)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)]">
              {t('activity.update')}
            </span>
            <button
              type="button"
              onClick={cycleHealth}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[length:var(--fs-meta)] font-medium transition-opacity hover:opacity-85 ${healthInfo.badgeClass}`}
              title={t('activity.healthTooltip')}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${healthInfo.dotClass}`} />
              <span>{t(healthInfo.labelKey)}</span>
            </button>
          </div>

          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={3}
            placeholder={t('activity.placeholder')}
            className="w-full bg-transparent text-[length:var(--fs-base)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none resize-none leading-relaxed"
          />

          {/* Left-bordered summary snapshot */}
          <div className="border-l-2 border-[var(--border-strong)] pl-3 py-0.5 space-y-1 text-[length:var(--fs-meta)]">
            <div className={`flex items-center ${compact ? 'gap-3' : 'gap-6'}`}>
              <span
                className={`text-[var(--text-muted)] shrink-0 ${
                  compact ? 'w-[64px]' : 'w-[82px]'
                }`}
              >
                {t('properties.lead')}
              </span>
              <span className="inline-flex items-center gap-1.5 text-[var(--text-primary)] min-w-0">
                {account?.avatarUrl && (
                  <img src={account.avatarUrl} alt="" className="w-3.5 h-3.5 rounded-full shrink-0" />
                )}
                <span className="truncate">{project.accountLogin}</span>
              </span>
            </div>
            <div className={`flex items-center ${compact ? 'gap-3' : 'gap-6'}`}>
              <span
                className={`text-[var(--text-muted)] shrink-0 ${
                  compact ? 'w-[64px]' : 'w-[82px]'
                }`}
              >
                {t('properties.scope')}
              </span>
              <span className="text-[var(--text-primary)] tabular-nums">
                {t('activity.scopeValue', { scope: stats.scope, started: stats.started })}
              </span>
            </div>
            <div className={`flex items-center ${compact ? 'gap-3' : 'gap-6'}`}>
              <span
                className={`text-[var(--text-muted)] shrink-0 ${
                  compact ? 'w-[64px]' : 'w-[82px]'
                }`}
              >
                {t('properties.progress')}
              </span>
              <span className="text-[var(--text-primary)] tabular-nums">
                {stats.pct}% ({stats.completed}/{stats.scope})
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="button"
              onClick={handlePost}
              disabled={!body.trim()}
              className="h-[28px] px-3 rounded-[6px] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] disabled:opacity-45 border border-[var(--border-subtle)] text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] transition-colors"
            >
              {t('activity.postUpdate')}
            </button>
          </div>
        </div>

        {/* Chronological updates & recent issue activity timeline */}
        <div className="space-y-4">
          {updates.map((upd) => {
            const info = HEALTH_META[upd.health]
            return (
              <div
                key={upd.id}
                className="rounded-[10px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] p-4 space-y-2"
              >
                <div className="flex items-center justify-between text-[length:var(--fs-meta)]">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-medium ${info.badgeClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${info.dotClass}`} />
                      <span>{t(info.labelKey)}</span>
                    </span>
                    <span className="text-[var(--text-secondary)] font-medium">
                      {upd.authorLogin}
                    </span>
                  </div>
                  <span className="text-[var(--text-muted)] tabular-nums">
                    {formatShortDate(upd.createdAt, lang) || t('common.today')}
                  </span>
                </div>
                <p className="text-[13px] text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">
                  {upd.body}
                </p>
              </div>
            )
          })}

          {recentIssues.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] px-1">
                {t('activity.recentIssues')}
              </div>
              <div className="space-y-0.5">
                {recentIssues.map((issue) => (
                  <button
                    key={issue.projectItemId}
                    onClick={() => selectIssue(issue.projectItemId)}
                    className="w-full px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-3 text-left transition-colors"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <StatusIcon statusName={issue.statusName} size={13} />
                      <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                        #{issue.number}
                      </span>
                      <span className="text-[length:var(--fs-ui)] font-normal text-[var(--text-primary)] truncate">
                        {issue.title}
                      </span>
                    </span>
                    <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0 whitespace-nowrap">
                      {formatShortDate(issue.updatedAt, lang)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Bottom created project entry */}
          <div className="flex items-center gap-2.5 px-2 py-2 text-[length:var(--fs-meta)] text-[var(--text-muted)]">
            <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
            <span>
              {t('properties.createdProject', {
                login: project.accountLogin,
                date: formatShortDate(project.updatedAt, lang) || t('common.today')
              })}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
