import React, { useEffect, useState } from 'react'
import { ExternalLink, GitPullRequest, Link2, Search, Unlink } from 'lucide-react'
import type { LinkedIssueSummary, TaskIssueRow, RailWorkspace } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

export function TaskIssueLinker({
  workspace,
  workstreamId
}: {
  workspace: RailWorkspace
  workstreamId?: string
}): React.ReactElement | null {
  const { t } = useI18n()
  const revision = useRailStore((state) => state.localRevision)
  const bumpLocalRevision = useRailStore((state) => state.bumpLocalRevision)
  const [tasks, setTasks] = useState<TaskIssueRow[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState('')
  const [reference, setReference] = useState('')
  const [lookupIssue, setLookupIssue] = useState<LinkedIssueSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!workstreamId) {
      setTasks([])
      setSelectedTaskId('')
      return
    }
    let cancelled = false
    setError(null)
    setLookupIssue(null)
    void window.rail
      .listTaskIssues({ workspaceRoot: workspace.root, workstreamId })
      .then((rows) => {
        if (cancelled) return
        setTasks(rows)
        setSelectedTaskId((previous) => {
          if (previous && rows.some((row) => row.id === previous)) return previous
          return rows[0]?.id ?? ''
        })
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [workspace.root, workstreamId, revision])

  if (!workstreamId) return null

  const selectedTask = tasks.find((task) => task.id === selectedTaskId)

  const lookup = async (): Promise<void> => {
    if (!reference.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const issue = await window.rail.lookupTaskIssue({
        workspaceRoot: workspace.root,
        workstreamId,
        reference: reference.trim()
      })
      setLookupIssue(issue)
    } catch (err) {
      setLookupIssue(null)
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const link = async (): Promise<void> => {
    if (!selectedTaskId || !reference.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await window.rail.linkTaskIssue({
        workspaceRoot: workspace.root,
        workstreamId,
        taskId: selectedTaskId,
        reference: reference.trim()
      })
      setTasks((previous) => previous.map((task) => task.id === result.task.id ? result.task : task))
      setLookupIssue(result.issue)
      setReference('')
      bumpLocalRevision()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const unlink = async (taskId: string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await window.rail.unlinkTaskIssue({
        workspaceRoot: workspace.root,
        workstreamId,
        taskId
      })
      setTasks((previous) => previous.map((task) => task.id === result.task.id ? result.task : task))
      if (taskId === selectedTaskId) setLookupIssue(null)
      bumpLocalRevision()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const issueStateLabel = (issue: LinkedIssueSummary): string =>
    issue.state === 'closed' ? t('properties.taskIssueStateClosed') : t('properties.taskIssueStateOpen')

  return (
    <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-3 select-text">
      <h2 className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
        <GitPullRequest className="w-3.5 h-3.5 text-[var(--text-muted)]" />
        {t('properties.taskIssues')}
      </h2>
      {tasks.length === 0 ? (
        <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
          {t('properties.taskIssueEmpty')}
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <label className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]" htmlFor="task-issue-task">
              {t('properties.taskIssueTask')}
            </label>
            <select
              id="task-issue-task"
              value={selectedTaskId}
              onChange={(event) => {
                setSelectedTaskId(event.target.value)
                setLookupIssue(null)
                setError(null)
              }}
              className="w-full h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none text-[length:var(--fs-xs)] text-[var(--text-primary)]"
            >
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                </option>
              ))}
            </select>
          </div>
          {selectedTask?.githubIssue && (
            <div className="flex items-center gap-1.5 rounded-[7px] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--fs-xs)]">
              <Link2 className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <button
                type="button"
                onClick={() => void window.rail.openExternal(selectedTask.githubIssue!.url)}
                title={t('common.openInGithub')}
                className="inline-flex items-center gap-1 min-w-0 text-[var(--accent-text)] hover:underline truncate"
              >
                <span className="truncate">
                  {selectedTask.githubIssue.owner}/{selectedTask.githubIssue.repo}#{selectedTask.githubIssue.number}
                </span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void unlink(selectedTask.id)}
                title={t('properties.taskIssueUnlink')}
                aria-label={t('properties.taskIssueUnlink')}
                className="ml-auto inline-flex items-center gap-1 h-[22px] px-1.5 rounded-[5px] text-[var(--text-secondary)] hover:text-red-500 hover:bg-[var(--bg-hover)] disabled:opacity-45 shrink-0"
              >
                <Unlink className="w-3 h-3" />
              </button>
            </div>
          )}
          <div className="space-y-1.5">
            <input
              value={reference}
              onChange={(event) => {
                setReference(event.target.value)
                setLookupIssue(null)
                setError(null)
              }}
              placeholder={t('properties.taskIssueRefPlaceholder')}
              aria-label={t('properties.taskIssueRefPlaceholder')}
              className="w-full h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] outline-none text-[length:var(--fs-xs)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy || !reference.trim()}
                onClick={() => void lookup()}
                className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] disabled:opacity-45 text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Search className="w-3 h-3" />
                {t('properties.taskIssueLookup')}
              </button>
              <button
                type="button"
                disabled={busy || !reference.trim() || !selectedTaskId}
                onClick={() => void link()}
                className="inline-flex items-center gap-1 h-[26px] px-2 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-medium"
              >
                <Link2 className="w-3 h-3" />
                {t('properties.taskIssueLink')}
              </button>
            </div>
            {lookupIssue && (
              <div className="rounded-[7px] bg-[var(--bg-surface)] px-2 py-1.5 text-[length:var(--fs-xs)] text-[var(--text-secondary)] break-words">
                {t('properties.taskIssueLookupResult', {
                  title: lookupIssue.title,
                  state: issueStateLabel(lookupIssue)
                })}
              </div>
            )}
            {error && <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{error}</div>}
          </div>
        </>
      )}
    </section>
  )
}
