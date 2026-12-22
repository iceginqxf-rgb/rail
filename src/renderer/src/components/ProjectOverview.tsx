import React, { useEffect, useMemo, useState } from 'react'
import { Box, Calendar, ExternalLink, FolderGit2, PenSquare, Plus, RefreshCw } from 'lucide-react'
import { getProjectMilestones } from '../../../shared/helpers'
import type { RailIssue, RailProject } from '../../../shared/types'
import { isRetryableUserError, resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { formatShortDate, PriorityBadge, ProgressRingPill, StatusIcon } from './StatusIcons'

export function ProjectOverview({
  project,
  issues,
  compact = false
}: {
  project: RailProject
  issues: RailIssue[]
  compact?: boolean
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const {
    snapshot,
    projectNotes,
    setProjectNote,
    setActiveTab,
    selectIssue,
    openCreateIssueModal,
    workflowSyncByProjectId,
    workflowSyncBusyByProjectId,
    workflowSyncErrorByProjectId,
    checkProjectWorkflowSync,
    setupProjectWorkflowSync
  } = useRailStore()

  const wfStatus = workflowSyncByProjectId[project.id] ?? null
  const wfBusy = workflowSyncBusyByProjectId[project.id]
  const wfError = workflowSyncErrorByProjectId[project.id] ?? null

  useEffect(() => {
    void checkProjectWorkflowSync(project.id, { expectedRepo: project.defaultRepoNameWithOwner })
  }, [project.id, project.defaultRepoNameWithOwner, checkProjectWorkflowSync])

  const account = snapshot?.accounts.find((a) => a.login === project.accountLogin)
  const storedNote = projectNotes[project.id]
  const currentDescription = storedNote !== undefined ? storedNote : project.shortDescription || ''
  const [editingDesc, setEditingDesc] = useState(false)
  const [draftDesc, setDraftDesc] = useState(currentDescription)

  const milestones = useMemo(() => getProjectMilestones(issues), [issues])

  const saveDescription = () => {
    setProjectNote(project.id, draftDesc)
    setEditingDesc(false)
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)]">
      <div
        className={`max-w-[720px] mx-auto ${
          compact ? 'px-4 py-5 space-y-5' : 'px-8 py-10 space-y-6'
        }`}
      >
        {/* Yellow cube badge + project title + subtitle */}
        <div className="space-y-2.5">
          <div className="w-8 h-8 rounded-[8px] bg-[#E5A00D]/12 border border-[#E5A00D]/25 flex items-center justify-center">
            <Box className="w-4 h-4 text-[#E5A00D]" />
          </div>

          <h1
            className={`font-semibold tracking-tight text-[var(--text-primary)] ${
              compact ? 'text-[19px]' : 'text-[22px]'
            }`}
          >
            {project.title}
          </h1>

          {project.shortDescription && (
            <p className="text-[length:var(--fs-base)] text-[var(--text-secondary)] leading-relaxed">
              {project.shortDescription}
            </p>
          )}
        </div>

        {/* Inline pill metadata bar (Linear Image 2 style) */}
        <div className="flex flex-wrap items-center gap-2 text-[length:var(--fs-meta)]">
          <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
            <StatusIcon statusName={project.closed ? 'Done' : 'In Progress'} size={13} />
            <span>{project.closed ? t('properties.completed') : t('properties.inProgress')}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
            <PriorityBadge priorityName={null} showLabel={false} subtleWhenEmpty={false} />
            <span>{t('common.noPriority')}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)]">
            {account?.avatarUrl && (
              <img src={account.avatarUrl} alt="" className="w-3.5 h-3.5 rounded-full shrink-0" />
            )}
            <span>{project.accountLogin}</span>
          </span>

          <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] tabular-nums">
            <Calendar className="w-3 h-3 text-[var(--text-muted)]" />
            <span>
              {t('overview.updatedAt', {
                date: formatShortDate(project.updatedAt, lang) || t('common.today')
              })}
            </span>
          </span>

          {project.defaultRepoNameWithOwner && (
            <>
              <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] max-w-full min-w-0">
                <FolderGit2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                <span className="truncate">{project.defaultRepoNameWithOwner}</span>
              </span>

              {wfBusy === 'checking' && !wfStatus ? (
                <span className="inline-flex items-center h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-muted)]">
                  {t('properties.autoSyncChecking')}
                </span>
              ) : wfStatus?.ready ? (
                <span className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[#22C55E]/12 border border-[#22C55E]/25 text-[#22A06B] font-medium">
                  {wfBusy === 'setting_up' ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#22C55E]" />
                  )}
                  <span>
                    {wfBusy === 'setting_up'
                      ? t('properties.autoSyncEnabling')
                      : t('overview.autoSyncActive')}
                  </span>
                </span>
              ) : (
                <button
                  type="button"
                  disabled={wfBusy === 'setting_up'}
                  onClick={() => void setupProjectWorkflowSync({ projectId: project.id })}
                  className="inline-flex items-center gap-1.5 h-[26px] px-2.5 rounded-full bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] text-[var(--text-primary)] font-medium disabled:opacity-45 transition-colors"
                >
                  <RefreshCw className={`w-3 h-3 ${wfBusy === 'setting_up' ? 'animate-spin' : ''}`} />
                  <span>
                    {wfBusy === 'setting_up'
                      ? t('properties.autoSyncEnabling')
                      : wfStatus?.hasWorkflow && !wfStatus.projectNumberMatches
                        ? t('overview.autoSyncUpdate')
                        : t('overview.autoSyncEnable')}
                  </span>
                </button>
              )}
            </>
          )}

          <button
            onClick={() => void window.rail.openExternal(project.url)}
            className="inline-flex items-center gap-1 h-[26px] px-2 rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            title={t('header.openProjectInGithub')}
          >
            <ExternalLink className="w-3 h-3" />
            <span>{t('properties.github')}</span>
          </button>
        </div>

        {wfError && (
          <div className="flex items-center gap-2 text-[length:var(--fs-meta)] leading-snug text-amber-600 dark:text-amber-400">
            <span className="break-words">
              {t(resolveUserErrorMessageKey(wfError.raw, wfError.context))}
            </span>
            {isRetryableUserError(wfError.raw) && (
              <button
                type="button"
                disabled={Boolean(wfBusy)}
                onClick={() => {
                  if (wfError.context === 'workflow_setup') {
                    void setupProjectWorkflowSync({ projectId: project.id })
                  } else {
                    void checkProjectWorkflowSync(project.id, {
                      expectedRepo: project.defaultRepoNameWithOwner,
                      force: true
                    })
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-current/25 hover:bg-amber-500/10 font-medium shrink-0 disabled:opacity-45 transition-colors"
              >
                <RefreshCw className={`w-2.5 h-2.5 ${wfBusy ? 'animate-spin' : ''}`} />
                <span>{t('common.retry')}</span>
              </button>
            )}
          </div>
        )}

        {/* Full-width Write project update card button */}
        <button
          onClick={() => setActiveTab('activity')}
          className="w-full h-[46px] rounded-[10px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] flex items-center justify-center gap-2 text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <PenSquare className="w-3.5 h-3.5" />
          <span>{t('overview.writeUpdate')}</span>
        </button>

        {/* Editable Description section */}
        <section className="space-y-2 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)]">
              {t('overview.description')}
            </h2>
            {!editingDesc && (
              <button
                onClick={() => {
                  setDraftDesc(currentDescription)
                  setEditingDesc(true)
                }}
                className="text-[length:var(--fs-meta)] text-[var(--text-muted)] hover:text-[var(--text-primary)] px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
              >
                {t('common.edit')}
              </button>
            )}
          </div>

          {editingDesc ? (
            <div className="space-y-2">
              <textarea
                value={draftDesc}
                onChange={(e) => setDraftDesc(e.target.value)}
                rows={4}
                placeholder={t('overview.descPlaceholder')}
                className="w-full p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[length:var(--fs-base)] text-[var(--text-primary)] outline-none resize-y"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  onClick={() => setEditingDesc(false)}
                  className="px-2.5 py-1 rounded-md text-[length:var(--fs-meta)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  {t('common.cancel')}
                </button>
                <button
                  onClick={saveDescription}
                  className="px-3 py-1 rounded-md bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium"
                >
                  {t('overview.saveDesc')}
                </button>
              </div>
            </div>
          ) : (
            <div
              onClick={() => {
                setDraftDesc(currentDescription)
                setEditingDesc(true)
              }}
              className="rounded-[8px] px-3 py-2.5 -mx-3 hover:bg-[var(--bg-hover)] cursor-text text-[length:var(--fs-base)] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap transition-colors"
            >
              {currentDescription || (
                <span className="text-[var(--text-muted)]">
                  {t('overview.descEmpty')}
                </span>
              )}
            </div>
          )}
        </section>

        {/* Milestones (parent epics with progress rings) */}
        <section className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex items-center justify-between">
            <h2 className="text-[length:var(--fs-ui)] font-medium text-[var(--text-secondary)]">
              {t('properties.milestones')}
            </h2>
            <button
              onClick={() => openCreateIssueModal()}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('overview.milestoneBadge')}</span>
            </button>
          </div>

          {milestones.length === 0 ? (
            <p className="text-[length:var(--fs-sm)] text-[var(--text-muted)] py-1">
              {t('overview.milestonesEmpty')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-hidden">
              {milestones.map((node) => (
                <button
                  key={node.issue.projectItemId}
                  onClick={() => selectIssue(node.issue.projectItemId)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)] text-left transition-colors"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <StatusIcon statusName={node.issue.statusName} size={14} />
                    <span className="text-[length:var(--fs-meta)] text-[var(--text-muted)] tabular-nums shrink-0">
                      #{node.issue.number}
                    </span>
                    <span className="text-[length:var(--fs-base)] font-medium text-[var(--text-primary)] truncate">
                      {node.issue.title}
                    </span>
                  </span>

                  <ProgressRingPill
                    completed={node.progressCompleted}
                    total={node.progressTotal}
                  />
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
