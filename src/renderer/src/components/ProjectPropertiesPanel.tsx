import React, { useMemo, useState } from 'react'
import { Box, Calendar, ExternalLink, Plus } from 'lucide-react'
import { buildIssueTreeForProject, isCompletedStatus, normalizeStatusKey } from '../../../shared/helpers'
import type {
  IssueAssignee,
  IssueLabel,
  ProjectFieldOption,
  RailIssue,
  RailProject,
  RepoSummary
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import {
  formatShortDate,
  MiniProgressRing,
  PriorityBadge,
  StatusIcon,
  UnassignedAvatar
} from './StatusIcons'

type BreakdownTab = 'assignees' | 'labels'

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

export function ProjectPropertiesPanel({
  project,
  issues,
  repos
}: {
  project: RailProject
  issues: RailIssue[]
  statusOptions: ProjectFieldOption[]
  repos: RepoSummary[]
}): React.ReactElement {
  const {
    snapshot,
    projectUpdates,
    setProjectDefaultRepo,
    setActiveTab,
    addFilter,
    selectIssue,
    openCreateIssueModal
  } = useRailStore()

  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>('assignees')
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({})
  const { t, resolvedLanguage: lang } = useI18n()

  const account = snapshot?.accounts.find((a) => a.login === project.accountLogin)
  const accRepos = repos.filter((r) => r.accountLogin === project.accountLogin)
  const updates = projectUpdates[project.id] ?? []

  const stats = useMemo(() => {
    const scope = issues.length
    let started = 0
    let completed = 0

    for (const issue of issues) {
      const key = normalizeStatusKey(issue.statusName || 'Todo')
      if (issue.state === 'CLOSED' || isCompletedStatus(issue.statusName || 'Todo')) {
        completed++
      } else if (key === 'in_progress' || key === 'in_review') {
        started++
      }
    }

    const completedPct = scope > 0 ? Math.round((completed / scope) * 100) : 0
    const startedPct = scope > 0 ? Math.round((started / scope) * 100) : 0
    return { scope, started, completed, completedPct, startedPct }
  }, [issues])

  const milestones = useMemo(
    () =>
      buildIssueTreeForProject(issues)
        .topLevel.filter((n) => n.progressTotal > 0 || n.children.length > 0)
        .slice(0, 4),
    [issues]
  )

  const assigneeRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; avatarUrl?: string; total: number; completed: number }
    >()

    for (const issue of issues) {
      const assignees = parseJsonArray<IssueAssignee>(issue.assigneesJson)
      const isDone = issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)
      if (assignees.length === 0) {
        const cur = map.get('__unassigned__') ?? {
          key: '__unassigned__',
          label: t('common.unassigned'),
          total: 0,
          completed: 0
        }
        cur.total += 1
        if (isDone) cur.completed += 1
        map.set('__unassigned__', cur)
      } else {
        for (const a of assignees) {
          const cur = map.get(a.login) ?? {
            key: a.login,
            label: a.login,
            avatarUrl: a.avatarUrl,
            total: 0,
            completed: 0
          }
          cur.total += 1
          if (isDone) cur.completed += 1
          map.set(a.login, cur)
        }
      }
    }

    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
  }, [issues, t])

  const labelRows = useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; color?: string; total: number; completed: number }
    >()

    for (const issue of issues) {
      const labels = parseJsonArray<IssueLabel>(issue.labelsJson)
      const isDone = issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)
      if (labels.length === 0) {
        const cur = map.get('__nolabel__') ?? {
          key: '__nolabel__',
          label: t('common.noLabel'),
          total: 0,
          completed: 0
        }
        cur.total += 1
        if (isDone) cur.completed += 1
        map.set('__nolabel__', cur)
      } else {
        for (const l of labels) {
          const cur = map.get(l.name) ?? {
            key: l.name,
            label: l.name,
            color: l.color,
            total: 0,
            completed: 0
          }
          cur.total += 1
          if (isDone) cur.completed += 1
          map.set(l.name, cur)
        }
      }
    }

    return Array.from(map.values())
      .sort((a, b) => b.total - a.total)
      .slice(0, 5)
  }, [issues, t])

  const latestIssue = useMemo(
    () =>
      [...issues].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0] ?? null,
    [issues]
  )

  const toggleSection = (key: string) =>
    setCollapsedSections((s) => ({ ...s, [key]: !s[key] }))

  const activeEndY = Math.max(12, 74 - Math.round(stats.completedPct * 0.56))
  const startedEndY = Math.max(
    10,
    74 - Math.round((stats.completedPct + stats.startedPct) * 0.56)
  )

  return (
    <aside className="w-[352px] shrink-0 bg-[var(--bg-trough)] overflow-y-auto p-3 space-y-2.5 select-none">
      {/* Card 1: Properties */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('properties')}
            className="inline-flex items-center gap-1.5 text-[var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.title')}</span>
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.properties ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => openCreateIssueModal()}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('header.newIssueTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {!collapsedSections.properties && (
          <div className="space-y-2.5 text-[var(--fs-ui)]">
            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.status')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                <StatusIcon statusName={project.closed ? 'Done' : 'In Progress'} size={13} />
                <span>{project.closed ? t('properties.completed') : t('properties.inProgress')}</span>
              </span>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.priority')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                <PriorityBadge priorityName={null} showLabel={false} subtleWhenEmpty={false} />
                <span>{t('common.noPriority')}</span>
              </span>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.lead')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)] min-w-0">
                {account?.avatarUrl && (
                  <img src={account.avatarUrl} alt="" className="w-4 h-4 rounded-full shrink-0" />
                )}
                <span className="truncate">{project.accountLogin}</span>
              </span>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.dates')}
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)] tabular-nums">
                <Calendar className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                <span>{formatShortDate(project.updatedAt, lang) || t('common.today')}</span>
              </span>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.repo')}
              </span>
              <select
                value={project.defaultRepoId ?? ''}
                onChange={(e) => {
                  const r = accRepos.find((item) => item.id === e.target.value)
                  void setProjectDefaultRepo(project.id, r?.id ?? null, r?.nameWithOwner ?? null)
                }}
                className="w-full h-[26px] -ml-1.5 px-1.5 rounded-md bg-transparent hover:bg-[var(--bg-hover)] border border-transparent hover:border-[var(--border-subtle)] focus:border-[var(--border-strong)] text-[var(--fs-ui)] font-medium text-[var(--text-primary)] focus:outline-none truncate transition-colors"
                title={t('properties.repoTooltip')}
              >
                <option value="">{t('properties.unboundRepo')}</option>
                {accRepos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nameWithOwner}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-[82px_1fr] items-center gap-2">
              <span className="text-[var(--text-muted)] text-[var(--fs-sm)]">
                {t('properties.github')}
              </span>
              <button
                onClick={() => void window.rail.openExternal(project.url)}
                className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] tabular-nums w-fit"
              >
                <span>#{project.number}</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Card 2: Milestones */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('milestones')}
            className="inline-flex items-center gap-1.5 text-[var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.milestones')}</span>
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.milestones ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => openCreateIssueModal()}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            title={t('properties.newMilestoneTooltip')}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {!collapsedSections.milestones && (
          milestones.length === 0 ? (
            <p className="text-[var(--fs-meta)] leading-relaxed text-[var(--text-muted)]">
              {t('properties.milestonesEmpty')}
            </p>
          ) : (
            <div className="space-y-1">
              {milestones.map((node) => {
                const pct =
                  node.progressTotal > 0 ? node.progressCompleted / node.progressTotal : 0
                return (
                  <button
                    key={node.issue.projectItemId}
                    onClick={() => selectIssue(node.issue.projectItemId)}
                    className="w-full px-1.5 py-1 -mx-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <MiniProgressRing pct={pct} size={13} />
                      <span className="text-[var(--fs-ui)] font-medium tracking-[-0.006em] text-[var(--text-primary)] truncate">
                        {node.issue.title}
                      </span>
                    </span>
                    <span className="text-[var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                      {node.progressCompleted}/{node.progressTotal}
                    </span>
                  </button>
                )
              })}
            </div>
          )
        )}
      </section>

      {/* Card 3: Progress + Burn-up SVG + Assignees/Labels breakdown */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-3.5">
        <button
          onClick={() => toggleSection('progress')}
          className="inline-flex items-center gap-1.5 text-[var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
        >
          <span>{t('properties.progress')}</span>
          <span className="text-[9px] text-[var(--text-muted)]">
            {collapsedSections.progress ? '▸' : '▾'}
          </span>
        </button>

        {!collapsedSections.progress && (
          <>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <div className="flex items-center gap-1.5 text-[var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[var(--text-muted)]" />
                  <span>{t('properties.scope')}</span>
                </div>
                <div className="text-[var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.scope}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[#E5A00D]" />
                  <span>{t('properties.started')}</span>
                </div>
                <div className="text-[var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.started}
                </div>
              </div>

              <div>
                <div className="flex items-center gap-1.5 text-[var(--fs-meta)] font-medium text-[var(--text-muted)]">
                  <span className="w-1.5 h-1.5 rounded-xs bg-[#5E6AD2]" />
                  <span>{t('properties.completedMetric')}</span>
                </div>
                <div className="text-[var(--fs-title)] font-semibold tracking-[-0.02em] tabular-nums text-[var(--text-primary)] mt-0.5 pl-3">
                  {stats.completed}
                </div>
              </div>
            </div>

            {/* Linear-style burn-up chart SVG */}
            <div className="space-y-1.5">
              <svg viewBox="0 0 240 86" className="w-full h-[110px] overflow-visible">
                <defs>
                  <linearGradient id="railBurnupGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--text-muted)" stopOpacity="0.14" />
                    <stop offset="100%" stopColor="var(--text-muted)" stopOpacity="0.01" />
                  </linearGradient>
                </defs>
                {/* Area under scope plateau */}
                <path
                  d="M0,76 C12,34 18,12 24,12 L240,12 L240,76 Z"
                  fill="url(#railBurnupGrad)"
                />
                {/* Scope curve */}
                <path
                  d="M0,76 C12,34 18,12 24,12 L240,12"
                  fill="none"
                  stroke="var(--text-muted)"
                  strokeOpacity="0.45"
                  strokeWidth="1.25"
                />
                {/* Current day hairline */}
                <line
                  x1="34"
                  y1="12"
                  x2="34"
                  y2="76"
                  stroke="var(--border-strong)"
                  strokeWidth="1"
                />
                {/* Baseline */}
                <line
                  x1="0"
                  y1="76"
                  x2="240"
                  y2="76"
                  stroke="var(--border-subtle)"
                  strokeWidth="1"
                />
                {/* Started & Completed trend lines */}
                <path
                  d={`M0,76 Q18,74 34,${startedEndY}`}
                  fill="none"
                  stroke="#E5A00D"
                  strokeWidth="1.5"
                />
                <path
                  d={`M0,76 Q20,75 34,${activeEndY}`}
                  fill="none"
                  stroke="#5E6AD2"
                  strokeWidth="1.5"
                />
                {/* Vertical progress highlight at current day */}
                <line
                  x1="34"
                  y1="76"
                  x2="34"
                  y2={Math.min(activeEndY, startedEndY) - 6}
                  stroke="#5E6AD2"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
                <circle cx="34" cy={startedEndY} r="2.6" fill="#E5A00D" />
                <circle cx="34" cy={activeEndY} r="2.6" fill="#5E6AD2" />
              </svg>

              <div className="flex items-center justify-between text-[var(--fs-meta)] text-[var(--text-muted)] tabular-nums">
                <span>{formatShortDate(project.updatedAt, lang) || t('common.today')}</span>
                <span>{t('properties.target')}</span>
              </div>
            </div>

            {/* Assignees | Labels segmented tabs */}
            <div className="pt-1 space-y-2.5">
              <div className="grid grid-cols-2 p-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <button
                  onClick={() => setBreakdownTab('assignees')}
                  className={`h-[28px] rounded-full text-[var(--fs-sm)] font-medium transition-colors ${
                    breakdownTab === 'assignees'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('properties.assignees')}
                </button>
                <button
                  onClick={() => setBreakdownTab('labels')}
                  className={`h-[28px] rounded-full text-[var(--fs-sm)] font-medium transition-colors ${
                    breakdownTab === 'labels'
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {t('properties.labels')}
                </button>
              </div>

              <div className="space-y-1">
                {breakdownTab === 'assignees'
                  ? assigneeRows.map((row) => {
                      const pct = row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
                      return (
                        <button
                          key={row.key}
                          onClick={() => {
                            if (row.key !== '__unassigned__') {
                              setActiveTab('issues')
                              addFilter({
                                field: 'assignee',
                                operator: 'is',
                                value: row.label,
                                label: row.label,
                                avatarUrl: row.avatarUrl
                              })
                            }
                          }}
                          className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            {row.avatarUrl ? (
                              <img
                                src={row.avatarUrl}
                                alt={row.label}
                                className="w-4 h-4 rounded-full shrink-0"
                              />
                            ) : (
                              <UnassignedAvatar size={15} />
                            )}
                            <span className="text-[var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                              {row.label}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                            <MiniProgressRing pct={pct / 100} size={13} />
                            <span>{t('properties.pctOfTotal', { pct, total: row.total })}</span>
                          </span>
                        </button>
                      )
                    })
                  : labelRows.map((row) => {
                      const pct = row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
                      return (
                        <button
                          key={row.key}
                          onClick={() => {
                            if (row.key !== '__nolabel__') {
                              setActiveTab('issues')
                              addFilter({
                                field: 'label',
                                operator: 'is',
                                value: row.label,
                                label: row.label,
                                color: row.color
                              })
                            }
                          }}
                          className="w-full px-1 py-1 -mx-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{
                                backgroundColor: row.color
                                  ? `#${row.color.replace(/^#/, '')}`
                                  : 'var(--border-strong)'
                              }}
                            />
                            <span className="text-[var(--fs-sm)] font-medium text-[var(--text-primary)] truncate">
                              {row.label}
                            </span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-[var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                            <MiniProgressRing pct={pct / 100} size={13} />
                            <span>{t('properties.pctOfTotal', { pct, total: row.total })}</span>
                          </span>
                        </button>
                      )
                    })}
              </div>
            </div>
          </>
        )}
      </section>

      {/* Card 4: Activity */}
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <button
            onClick={() => toggleSection('activity')}
            className="inline-flex items-center gap-1.5 text-[var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]"
          >
            <span>{t('properties.activity')}</span>
            <span className="text-[9px] text-[var(--text-muted)]">
              {collapsedSections.activity ? '▸' : '▾'}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('activity')}
            className="text-[var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            {t('properties.seeAll')}
          </button>
        </div>

        {!collapsedSections.activity && (
          <div className="space-y-2">
            {updates[0] ? (
              <button
                onClick={() => setActiveTab('activity')}
                className="w-full text-left text-[var(--fs-sm)] font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] line-clamp-2 transition-colors"
              >
                {updates[0].body}
              </button>
            ) : latestIssue ? (
              <button
                onClick={() => selectIssue(latestIssue.projectItemId)}
                className="w-full flex items-center gap-2 text-left text-[var(--fs-sm)] font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)] transition-colors"
              >
                <StatusIcon statusName={latestIssue.statusName} size={12} />
                <span className="truncate">
                  #{latestIssue.number} {latestIssue.title}
                </span>
              </button>
            ) : null}

            <div className="flex items-center gap-2 text-[var(--fs-sm)] text-[var(--text-secondary)]">
              <Box className="w-3.5 h-3.5 text-[#E5A00D] shrink-0" />
              <span className="truncate">
                <span className="font-medium text-[var(--text-primary)]">
                  {project.accountLogin}
                </span>{' '}
                {t('properties.createdVerb', {
                  date: formatShortDate(project.updatedAt, lang) || t('common.today')
                })}
              </span>
            </div>
          </div>
        )}
      </section>
    </aside>
  )
}
