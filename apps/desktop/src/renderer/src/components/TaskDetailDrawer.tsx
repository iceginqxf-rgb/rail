import React, { useEffect, useMemo, useState } from 'react'
import { X } from 'lucide-react'
import {
  isExplicitMilestone,
  isMilestoneTask,
  parentAssignmentErrorCode,
  taskIdentity,
  taskTargetDate,
  type ParentAssignmentErrorCode
} from '../../../shared/local-milestones'
import type { LocalTaskRow, UpdateLocalTaskInput } from '../../../shared/types'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n, type MessageKey } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { formatShortDate, StatusIcon } from './StatusIcons'

const STATUS_OPTIONS = ['backlog', 'todo', 'in_progress', 'in_review', 'staging', 'done', 'canceled'] as const
const PRIORITY_OPTIONS = ['Low', 'Medium', 'High', 'Urgent'] as const

const STATUS_LABEL_KEYS: Record<(typeof STATUS_OPTIONS)[number], MessageKey> = {
  backlog: 'taskDrawer.statusBacklog',
  todo: 'taskDrawer.statusTodo',
  in_progress: 'taskDrawer.statusInProgress',
  in_review: 'taskDrawer.statusInReview',
  staging: 'taskDrawer.statusStaging',
  done: 'taskDrawer.statusDone',
  canceled: 'taskDrawer.statusCanceled'
}

const PRIORITY_LABEL_KEYS: Record<(typeof PRIORITY_OPTIONS)[number], MessageKey> = {
  Low: 'taskDrawer.priorityLow',
  Medium: 'taskDrawer.priorityMedium',
  High: 'taskDrawer.priorityHigh',
  Urgent: 'taskDrawer.priorityUrgent'
}

const PARENT_ERROR_KEYS: Record<ParentAssignmentErrorCode, MessageKey> = {
  self: 'taskDrawer.parentErrorSelf',
  cycle: 'taskDrawer.parentErrorCycle',
  missing: 'taskDrawer.parentErrorMissing',
  nested: 'taskDrawer.parentErrorNested',
  children: 'taskDrawer.parentErrorChildren'
}

type EditableField = 'title' | 'status' | 'priority' | 'notes' | 'targetDate' | 'milestone' | 'parentTaskId'
type DraftDirtyState = Record<EditableField, boolean>

const CLEAN_DRAFT: DraftDirtyState = {
  title: false,
  status: false,
  priority: false,
  notes: false,
  targetDate: false,
  milestone: false,
  parentTaskId: false
}

export function TaskDetailDrawer({
  task,
  tasks,
  workspaceRoot,
  workstreamId,
  onClose,
  disabled = false
}: {
  task: LocalTaskRow | null
  tasks: readonly LocalTaskRow[]
  workspaceRoot: string
  workstreamId?: string
  onClose: () => void
  disabled?: boolean
}): React.ReactElement | null {
  const { t, resolvedLanguage } = useI18n()
  const { updateLocalTask, setActiveTab } = useRailStore()
  const open = Boolean(task)
  const [title, setTitle] = useState(task?.title ?? '')
  const [status, setStatus] = useState(task?.status || 'todo')
  const [priority, setPriority] = useState(task?.priority || 'Medium')
  const [notes, setNotes] = useState(task?.notes ?? '')
  const [targetDate, setTargetDate] = useState(task ? taskTargetDate(task) ?? '' : '')
  const [milestone, setMilestone] = useState(task ? isExplicitMilestone(task) : false)
  const [parentTaskId, setParentTaskId] = useState<string>(task?.parentTaskId ?? '')
  const [draftDirty, setDraftDirty] = useState<DraftDirtyState>(CLEAN_DRAFT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const externalTargetDate = task ? taskTargetDate(task) ?? '' : ''
  const externalMilestone = task ? isExplicitMilestone(task) : false
  const identity = task ? taskIdentity(task) : null

  useEscapeLayer(open, onClose, { isModal: true })

  const markDirty = (field: EditableField): void => {
    setDraftDirty((previous) => previous[field] ? previous : { ...previous, [field]: true })
  }

  useEffect(() => {
    if (!task) return
    setTitle(task.title)
    setStatus(task.status || 'todo')
    setPriority(task.priority || 'Medium')
    setNotes(task.notes ?? '')
    setTargetDate(taskTargetDate(task) ?? '')
    setMilestone(isExplicitMilestone(task))
    setParentTaskId(task.parentTaskId ?? '')
    setDraftDirty(CLEAN_DRAFT)
    setError(null)
    setBusy(false)
  }, [identity])

  useEffect(() => {
    if (!task) return
    if (!draftDirty.title) setTitle(task.title)
    if (!draftDirty.status) setStatus(task.status || 'todo')
    if (!draftDirty.priority) setPriority(task.priority || 'Medium')
    if (!draftDirty.notes) setNotes(task.notes ?? '')
    if (!draftDirty.targetDate) setTargetDate(externalTargetDate)
    if (!draftDirty.milestone) setMilestone(externalMilestone)
    if (!draftDirty.parentTaskId) setParentTaskId(task.parentTaskId ?? '')
    setError(null)
    setBusy(false)
  }, [
    identity,
    task?.updatedAt,
    task?.title,
    task?.status,
    task?.priority,
    task?.notes,
    task?.parentTaskId,
    externalTargetDate,
    externalMilestone
  ])

  const milestoneOptions = useMemo(() => {
    if (!task) return []
    return tasks
      .filter((candidate) => candidate.id !== task.id)
      .filter((candidate) =>
        isMilestoneTask(candidate, tasks) && !parentAssignmentErrorCode(tasks, task.id, candidate.id)
      )
      .sort((a, b) => a.title.localeCompare(b.title))
  }, [tasks, task?.id])

  if (!task) return null

  const hasChildren = tasks.some((candidate) => candidate.parentTaskId === task.id)
  // A task with children is an implicit milestone: keep the explicit flag
  // locked so it cannot be nested, while a childless explicit milestone can
  // still be unmarked. A marked milestone must be unmarked before it can be
  // moved under another milestone.
  const parentLocked = hasChildren || milestone

  const save = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy || disabled) return
    const trimmed = title.trim()
    if (!trimmed) {
      setError(t('milestones.createEmptyError'))
      return
    }
    const nextParent = parentTaskId || null
    const parentChanged = draftDirty.parentTaskId && nextParent !== (task.parentTaskId ?? null)
    if (parentChanged) {
      const parentError = parentAssignmentErrorCode(tasks, task.id, nextParent)
      if (parentError) {
        setError(t(PARENT_ERROR_KEYS[parentError]))
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      const nextTargetDate = targetDate.trim()
      const patch: UpdateLocalTaskInput = {
        workspaceRoot,
        ...(workstreamId ? { workstreamId } : {}),
        taskId: task.id
      }
      let changed = false
      if (draftDirty.title && trimmed !== task.title) {
        patch.title = trimmed
        changed = true
      }
      if (draftDirty.status && status !== (task.status || 'todo')) {
        patch.status = status as UpdateLocalTaskInput['status']
        changed = true
      }
      const originalPriority = task.priority || 'Medium'
      if (draftDirty.priority && priority !== originalPriority) {
        patch.priority = priority as UpdateLocalTaskInput['priority']
        changed = true
      }
      if (draftDirty.notes && notes !== (task.notes ?? '')) {
        patch.notes = notes
        changed = true
      }
      if (draftDirty.targetDate && nextTargetDate !== (taskTargetDate(task) ?? '')) {
        patch.targetDate = nextTargetDate || null
        changed = true
      }
      if (draftDirty.milestone && milestone !== isExplicitMilestone(task)) {
        patch.milestone = milestone
        changed = true
      }
      if (parentChanged) {
        patch.parentTaskId = nextParent
        changed = true
      }
      if (changed) await updateLocalTask(patch)
      onClose()
    } catch (err) {
      setError(t('milestones.saveError', { message: err instanceof Error ? err.message : String(err) }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex justify-end bg-black/35 backdrop-blur-xs"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={t('taskDrawer.title')}
        onSubmit={(event) => void save(event)}
        onClick={(event) => event.stopPropagation()}
        className="h-full w-full max-w-[420px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] overflow-y-auto p-4 space-y-4"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums">{task.id}</div>
            <h2 className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">
              {t('taskDrawer.title')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            title={t('common.close')}
            className="w-[28px] h-[28px] rounded-md flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <label className="block space-y-1">
          <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
            {t('taskDrawer.titleLabel')}
          </span>
          <input
            value={title}
            onChange={(event) => {
              setTitle(event.target.value)
              markDirty('title')
            }}
            disabled={busy || disabled}
            aria-label={t('taskDrawer.titleLabel')}
            className="w-full h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
          />
        </label>

        <div className="grid grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.status')}
            </span>
            <span className="flex items-center gap-1.5">
              <StatusIcon statusName={status} size={13} />
              <select
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value)
                  markDirty('status')
                }}
                disabled={busy || disabled}
                aria-label={t('properties.status')}
                className="flex-1 min-w-0 h-[32px] px-2 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
              >
                {STATUS_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {t(STATUS_LABEL_KEYS[option])}
                  </option>
                ))}
              </select>
            </span>
          </label>

          <label className="block space-y-1">
            <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
              {t('properties.priority')}
            </span>
            <select
              value={priority}
              onChange={(event) => {
                setPriority(event.target.value)
                markDirty('priority')
              }}
              disabled={busy || disabled}
              aria-label={t('properties.priority')}
              className="w-full h-[32px] px-2 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {t(PRIORITY_LABEL_KEYS[option])}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
            {t('taskDrawer.milestone')}
          </span>
          <select
            value={parentTaskId}
            onChange={(event) => {
              setParentTaskId(event.target.value)
              markDirty('parentTaskId')
            }}
            disabled={busy || disabled || parentLocked || milestoneOptions.length === 0}
            aria-label={t('taskDrawer.milestone')}
            className="w-full h-[32px] px-2 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
          >
            <option value="">{t('taskDrawer.noMilestone')}</option>
            {milestoneOptions.map((option) => (
              <option key={option.id} value={option.id}>
                {option.title}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <input
              id={`task-milestone-${task.id}`}
              type="checkbox"
              checked={milestone}
              onChange={(event) => {
                setMilestone(event.target.checked)
                markDirty('milestone')
              }}
              disabled={busy || disabled || hasChildren}
              className="accent-[var(--accent)]"
            />
            <label
              htmlFor={`task-milestone-${task.id}`}
              className="text-[length:var(--fs-meta)] text-[var(--text-primary)]"
            >
              {t('taskDrawer.markMilestone')}
            </label>
          </div>
          {hasChildren && (
            <p className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
              {t('taskDrawer.milestoneHasChildrenHint')}
            </p>
          )}
        </div>

        <label className="block space-y-1">
          <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
            {t('taskDrawer.targetDate')}
          </span>
          <input
            type="date"
            value={targetDate}
            onChange={(event) => {
              setTargetDate(event.target.value)
              markDirty('targetDate')
            }}
            disabled={busy || disabled}
            aria-label={t('taskDrawer.targetDate')}
            className="w-full h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
            {t('taskDrawer.notes')}
          </span>
          <textarea
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value)
              markDirty('notes')
            }}
            disabled={busy || disabled}
            rows={5}
            placeholder={t('taskDrawer.notesPlaceholder')}
            aria-label={t('taskDrawer.notes')}
            className="w-full p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none resize-y disabled:opacity-60"
          />
        </label>

        <div className="space-y-1 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
          <div>
            {t('taskDrawer.createdAt')}: {formatShortDate(task.createdAt, resolvedLanguage) || '—'}
          </div>
          <div>
            {t('taskDrawer.updatedAt')}: {formatShortDate(task.updatedAt, resolvedLanguage) || '—'}
          </div>
        </div>

        {error && <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{error}</div>}

        <div className="flex items-center justify-between gap-2 pt-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab('tasks')
              onClose()
            }}
            className="text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] px-2 py-1 rounded-md"
          >
            {t('taskDrawer.viewInTasks')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={busy}
              className="h-[30px] px-3 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy || disabled}
              className="h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-45"
            >
              {t('common.save')}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
