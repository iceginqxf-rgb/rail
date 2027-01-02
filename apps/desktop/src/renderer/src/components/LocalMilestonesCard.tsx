import React, { useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Link2,
  Plus,
  Unlink
} from 'lucide-react'
import {
  buildLocalMilestones,
  milestoneProgress,
  taskIdentity,
  taskTargetDate,
  unassignedChildCandidates
} from '../../../shared/local-milestones'
import type { LocalTaskRow } from '../../../shared/types'
import { ESCAPE_PRIORITY } from '../../../shared/escape-stack'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { CreateMilestoneModal } from './CreateMilestoneModal'
import { MiniProgressRing, ProgressRingPill, StatusIcon } from './StatusIcons'
import { TaskDetailDrawer } from './TaskDetailDrawer'

const PREVIEW_LIMIT = 4

interface LocalMilestonesUi {
  scopeKey: string
  createOpen: boolean
  expanded: Record<string, boolean>
  previewExpanded: boolean
  childDraft: Record<string, string>
  attachOpenId: string | null
  attachQuery: string
  busyKey: string | null
  error: string | null
  detailTaskKey: string | null
}

function initialMilestonesUi(scopeKey: string): LocalMilestonesUi {
  return {
    scopeKey,
    createOpen: false,
    expanded: {},
    previewExpanded: false,
    childDraft: {},
    attachOpenId: null,
    attachQuery: '',
    busyKey: null,
    error: null,
    detailTaskKey: null
  }
}

export function LocalMilestonesCard({
  tasks,
  workspaceRoot,
  workstreamId,
  variant = 'full',
  disabled = false
}: {
  tasks: readonly LocalTaskRow[]
  workspaceRoot: string
  workstreamId?: string
  variant?: 'full' | 'preview'
  disabled?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const { createLocalMilestone, createLocalTask, setTaskParent } = useRailStore()
  const scopeKey = `${workspaceRoot}::${workstreamId ?? ''}`
  const canWrite = !disabled && Boolean(workstreamId)
  const scopeRef = useRef(scopeKey)
  const scopeVersion = useRef(0)
  if (scopeRef.current !== scopeKey) {
    scopeRef.current = scopeKey
    scopeVersion.current += 1
  }
  const [rawUi, setRawUi] = useState<LocalMilestonesUi>(initialMilestonesUi(scopeKey))
  const ui = rawUi.scopeKey === scopeKey ? rawUi : initialMilestonesUi(scopeKey)
  const updateUi = <K extends keyof LocalMilestonesUi>(
    key: K,
    value:
      | LocalMilestonesUi[K]
      | ((previous: LocalMilestonesUi[K]) => LocalMilestonesUi[K])
  ): void => {
    setRawUi((previous) => {
      const base = previous.scopeKey === scopeKey ? previous : initialMilestonesUi(scopeKey)
      const next =
        typeof value === 'function'
          ? (value as (previous: LocalMilestonesUi[K]) => LocalMilestonesUi[K])(base[key])
          : value
      return { ...base, scopeKey, [key]: next }
    })
  }
  const createOpen = canWrite && ui.createOpen
  const setCreateOpen = (
    value: boolean | ((previous: boolean) => boolean)
  ): void => updateUi('createOpen', value)
  const expanded = ui.expanded
  const setExpanded = (
    value:
      | Record<string, boolean>
      | ((previous: Record<string, boolean>) => Record<string, boolean>)
  ): void => updateUi('expanded', value)
  const previewExpanded = ui.previewExpanded
  const setPreviewExpanded = (
    value: boolean | ((previous: boolean) => boolean)
  ): void => updateUi('previewExpanded', value)
  const childDraft = ui.childDraft
  const setChildDraft = (
    value:
      | Record<string, string>
      | ((previous: Record<string, string>) => Record<string, string>)
  ): void => updateUi('childDraft', value)
  const attachOpenId = canWrite ? ui.attachOpenId : null
  const setAttachOpenId = (
    value: string | null | ((previous: string | null) => string | null)
  ): void => updateUi('attachOpenId', value)
  const attachQuery = canWrite ? ui.attachQuery : ''
  const setAttachQuery = (
    value: string | ((previous: string) => string)
  ): void => updateUi('attachQuery', value)
  const busyKey = ui.busyKey
  const setBusyKey = (
    value: string | null | ((previous: string | null) => string | null)
  ): void => updateUi('busyKey', value)
  const error = ui.error
  const setError = (
    value: string | null | ((previous: string | null) => string | null)
  ): void => updateUi('error', value)
  const detailTaskKey = ui.detailTaskKey
  const setDetailTaskKey = (
    value: string | null | ((previous: string | null) => string | null)
  ): void => updateUi('detailTaskKey', value)

  useEscapeLayer(attachOpenId !== null, () => {
    setAttachOpenId(null)
    setAttachQuery('')
  }, {
    priority: ESCAPE_PRIORITY.popover
  })

  const milestones = useMemo(() => buildLocalMilestones(tasks), [tasks])
  const detailTask = detailTaskKey
    ? tasks.find((task) => taskIdentity(task) === detailTaskKey) ?? null
    : null
  const hasMore = milestones.length > PREVIEW_LIMIT
  const visibleMilestones =
    variant === 'preview' && hasMore && !previewExpanded
      ? milestones.slice(0, PREVIEW_LIMIT)
      : milestones

  const openTask = (task: LocalTaskRow): void => {
    setDetailTaskKey(taskIdentity(task))
  }

  const reportError = (err: unknown): void => {
    setError(
      t('milestones.saveError', {
        message: err instanceof Error ? err.message : String(err)
      })
    )
  }

  const addChild = async (milestoneId: string): Promise<void> => {
    const title = (childDraft[milestoneId] ?? '').trim()
    if (!canWrite || scopeRef.current !== scopeKey || !title || busyKey) return
    const version = scopeVersion.current
    setBusyKey(`add:${milestoneId}`)
    setError(null)
    try {
      await createLocalTask({
        workspaceRoot,
        ...(workstreamId ? { workstreamId } : {}),
        title,
        parentTaskId: milestoneId
      })
      if (scopeVersion.current !== version) return
      setChildDraft((state) => ({ ...state, [milestoneId]: '' }))
      setExpanded((state) => ({ ...state, [milestoneId]: true }))
    } catch (err) {
      if (scopeVersion.current !== version) return
      reportError(err)
    } finally {
      if (scopeVersion.current === version) setBusyKey(null)
    }
  }

  const attachTask = async (milestoneId: string, taskId: string): Promise<void> => {
    if (!canWrite || scopeRef.current !== scopeKey || busyKey) return
    const version = scopeVersion.current
    setBusyKey(`attach:${taskId}`)
    setError(null)
    try {
      await setTaskParent({
        workspaceRoot,
        ...(workstreamId ? { workstreamId } : {}),
        taskId,
        parentTaskId: milestoneId
      })
      if (scopeVersion.current !== version) return
      setAttachOpenId(null)
      setAttachQuery('')
      setExpanded((state) => ({ ...state, [milestoneId]: true }))
    } catch (err) {
      if (scopeVersion.current !== version) return
      reportError(err)
    } finally {
      if (scopeVersion.current === version) setBusyKey(null)
    }
  }

  const unbindTask = async (taskId: string): Promise<void> => {
    if (!canWrite || scopeRef.current !== scopeKey || busyKey) return
    const version = scopeVersion.current
    setBusyKey(`unbind:${taskId}`)
    setError(null)
    try {
      await setTaskParent({
        workspaceRoot,
        ...(workstreamId ? { workstreamId } : {}),
        taskId,
        parentTaskId: null
      })
    } catch (err) {
      if (scopeVersion.current !== version) return
      reportError(err)
    } finally {
      if (scopeVersion.current === version) setBusyKey(null)
    }
  }

  const createMilestone = async (input: {
    title: string
    notes?: string
    targetDate?: string
  }): Promise<void> => {
    if (!canWrite || scopeRef.current !== scopeKey) return
    await createLocalMilestone({
      workspaceRoot,
      ...(workstreamId ? { workstreamId } : {}),
      ...input
    })
  }

  const renderCreateModal = (): React.ReactElement => (
    <CreateMilestoneModal
      open={createOpen && canWrite}
      onClose={() => setCreateOpen(false)}
      onCreate={createMilestone}
    />
  )

  const renderDrawer = (): React.ReactElement => (
    <TaskDetailDrawer
      task={detailTaskKey ? detailTask : null}
      tasks={tasks}
      workspaceRoot={workspaceRoot}
      workstreamId={workstreamId}
      disabled={!canWrite}
      onClose={() => setDetailTaskKey(null)}
    />
  )

  if (variant === 'preview') {
    return (
      <section className="rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-floating-card)] p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="inline-flex items-center gap-1.5 text-[length:var(--fs-base)] font-semibold tracking-[-0.012em] text-[var(--text-primary)]">
            <span>{t('properties.milestones')}</span>
            <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums">
              {milestones.length}
            </span>
          </h2>
          <button
            type="button"
            disabled={!canWrite}
            onClick={() => setCreateOpen(true)}
            aria-label={t('milestones.create')}
            title={t('milestones.create')}
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        {error && <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{error}</div>}

        {milestones.length === 0 ? (
          <p className="text-[length:var(--fs-meta)] leading-relaxed text-[var(--text-muted)]">
            {t('properties.milestonesEmpty')}
          </p>
        ) : (
          <div className="space-y-1">
            <div
              className={`-mx-1.5 px-1.5 space-y-1 ${
                previewExpanded && hasMore ? 'max-h-[260px] overflow-y-auto' : ''
              }`}
            >
              {visibleMilestones.map((milestone) => (
                <button
                  key={milestone.task.id}
                  type="button"
                  onClick={() => openTask(milestone.task)}
                  title={milestone.task.title}
                  className="w-full px-1.5 py-1 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center justify-between gap-2 text-left transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <MiniProgressRing pct={milestone.pct} size={13} />
                    {/^MILE-\d+$/i.test(milestone.task.id) && (
                      <span className="text-[length:var(--fs-meta)] font-medium text-[var(--accent-text)] tabular-nums shrink-0">
                        {milestone.task.id}
                      </span>
                    )}
                    <span
                      className={`text-[length:var(--fs-ui)] font-medium tracking-[-0.006em] truncate ${
                        milestone.done
                          ? 'text-[var(--text-secondary)]'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {milestone.task.title}
                    </span>
                  </span>
                  <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums shrink-0">
                    {milestone.completed}/{milestone.total}
                  </span>
                </button>
              ))}
            </div>
            {hasMore && (
              <button
                type="button"
                onClick={() => setPreviewExpanded((value) => !value)}
                aria-expanded={previewExpanded}
                className="w-full px-1.5 py-1 -mx-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] inline-flex items-center gap-1.5 text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
              >
                {previewExpanded ? (
                  <>
                    <ChevronUp className="w-3 h-3 shrink-0" />
                    <span>{t('properties.milestonesShowLess')}</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3 h-3 shrink-0" />
                    <span>
                      {t('properties.milestonesShowMore', {
                        count: milestones.length - PREVIEW_LIMIT
                      })}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
        {renderCreateModal()}
        {renderDrawer()}
      </section>
    )
  }

  return (
    <section className="space-y-2.5 pt-2 border-t border-[var(--border-subtle)]">
      <div className="flex items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-1.5 text-[length:var(--fs-ui)] font-semibold text-[var(--text-secondary)]">
          <span>{t('properties.milestones')}</span>
          <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] tabular-nums">
            {milestones.length}
          </span>
        </h2>
        <button
          type="button"
          disabled={!canWrite}
          onClick={() => setCreateOpen(true)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[length:var(--fs-meta)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-45"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t('milestones.create')}</span>
        </button>
      </div>

      {error && <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{error}</div>}

      {milestones.length === 0 ? (
        <p className="text-[length:var(--fs-sm)] text-[var(--text-muted)] py-1">
          {t('properties.milestonesEmpty')}
        </p>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] rounded-[8px] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] overflow-visible">
          {milestones.map((milestone) => {
            const milestoneId = milestone.task.id
            const isOpen = Boolean(expanded[milestoneId])
            const target = taskTargetDate(milestone.task)
            const live = milestoneProgress(milestone.task, tasks)
            const candidates = unassignedChildCandidates(tasks, milestoneId)
            const query = attachQuery.trim().toLowerCase()
            const visibleCandidates = query
              ? candidates.filter(
                  (candidate) =>
                    candidate.title.toLowerCase().includes(query) ||
                    candidate.id.toLowerCase().includes(query)
                )
              : candidates
            return (
              <div key={milestoneId} className="px-3.5 py-2.5 space-y-2">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={() => openTask(live.task)}
                    title={live.task.title}
                    className="flex-1 min-w-0 flex items-center gap-2.5 text-left rounded-[6px] hover:text-[var(--accent-text)] transition-colors"
                  >
                    <MiniProgressRing pct={live.pct} size={14} />
                    <StatusIcon statusName={live.task.status} size={14} />
                    {/^MILE-\d+$/i.test(live.task.id) && (
                      <span className="text-[length:var(--fs-meta)] font-medium text-[var(--accent-text)] tabular-nums shrink-0">
                        {live.task.id}
                      </span>
                    )}
                    <span
                      className={`text-[length:var(--fs-base)] font-medium truncate ${
                        live.done ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {live.task.title}
                    </span>
                    {target && (
                      <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] tabular-nums shrink-0">
                        {target}
                      </span>
                    )}
                  </button>
                  <ProgressRingPill completed={live.completed} total={live.total} />
                  <button
                    type="button"
                    onClick={() =>
                      setExpanded((state) => ({ ...state, [milestoneId]: !state[milestoneId] }))
                    }
                    aria-expanded={isOpen}
                    aria-label={isOpen ? t('milestones.collapse') : t('milestones.expand')}
                    title={isOpen ? t('milestones.collapse') : t('milestones.expand')}
                    className="p-1 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] shrink-0"
                  >
                    {isOpen ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {isOpen && (
                  <div className="pl-5 space-y-2">
                    {live.children.length === 0 ? (
                      <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                        {t('milestones.noChildren')}
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        {live.children.map((child) => (
                          <div
                            key={child.id}
                            className="group flex items-center gap-2 rounded-[6px] px-1.5 py-1 hover:bg-[var(--bg-hover)]"
                          >
                            <button
                              type="button"
                              onClick={() => openTask(child)}
                              className="flex-1 min-w-0 flex items-center gap-2 text-left"
                            >
                              <StatusIcon statusName={child.status} size={12} />
                              <span className="text-[length:var(--fs-meta)] text-[var(--text-primary)] truncate">
                                {child.title}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={busyKey !== null || !canWrite}
                              onClick={() => void unbindTask(child.id)}
                              title={t('milestones.unbind')}
                              aria-label={t('milestones.unbind')}
                              className="inline-flex items-center gap-1 h-[22px] px-1.5 rounded-[5px] text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] disabled:opacity-45 shrink-0"
                            >
                              <Unlink className="w-3 h-3" />
                              <span>{t('milestones.unbind')}</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <form
                      className="flex items-center gap-1.5"
                      onSubmit={(event) => {
                        event.preventDefault()
                        void addChild(milestoneId)
                      }}
                    >
                      <input
                        value={childDraft[milestoneId] ?? ''}
                        onChange={(event) =>
                          setChildDraft((state) => ({
                            ...state,
                            [milestoneId]: event.target.value
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key !== 'Enter') return
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return
                        }}
                        disabled={busyKey !== null || !canWrite}
                        placeholder={t('milestones.addChildPlaceholder')}
                        aria-label={t('milestones.addChildPlaceholder')}
                        className="flex-1 min-w-0 h-[28px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
                      />
                      <button
                        type="submit"
                        disabled={
                          busyKey !== null || !canWrite || !(childDraft[milestoneId] ?? '').trim()
                        }
                        className="h-[28px] px-2 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-xs)] font-medium disabled:opacity-45 shrink-0"
                      >
                        {t('milestones.add')}
                      </button>
                    </form>

                    <div className="relative">
                      <button
                        type="button"
                        disabled={busyKey !== null || !canWrite}
                        onClick={() => {
                          setAttachOpenId((current) =>
                            current === milestoneId ? null : milestoneId
                          )
                          setAttachQuery('')
                        }}
                        aria-expanded={attachOpenId === milestoneId}
                        className="inline-flex items-center gap-1.5 h-[24px] px-1.5 rounded-md text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-45"
                      >
                        <Link2 className="w-3 h-3" />
                        <span>{t('milestones.attachExisting')}</span>
                      </button>
                      {attachOpenId === milestoneId && (
                        <div className="mt-1 rounded-[8px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-1 space-y-0.5">
                          <input
                            value={attachQuery}
                            onChange={(event) => setAttachQuery(event.target.value)}
                            disabled={!canWrite}
                            placeholder={t('milestones.attachSearchPlaceholder')}
                            aria-label={t('milestones.attachSearchPlaceholder')}
                            className="w-full h-[26px] px-2 mb-1 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-xs)] text-[var(--text-primary)] outline-none disabled:opacity-60"
                          />
                          <div className="max-h-[180px] overflow-y-auto space-y-0.5">
                            {candidates.length === 0 ? (
                              <div className="px-2 py-1.5 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                                {t('milestones.attachEmpty')}
                              </div>
                            ) : visibleCandidates.length === 0 ? (
                              <div className="px-2 py-1.5 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
                                {t('milestones.attachNoMatch')}
                              </div>
                            ) : (
                              visibleCandidates.map((candidate) => (
                                <button
                                  key={candidate.id}
                                  type="button"
                                  disabled={busyKey !== null || !canWrite}
                                  onClick={() => void attachTask(milestoneId, candidate.id)}
                                  className="w-full px-2 py-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] flex items-center gap-2 text-left disabled:opacity-45"
                                >
                                  <StatusIcon statusName={candidate.status} size={12} />
                                  <span className="text-[length:var(--fs-meta)] text-[var(--text-primary)] truncate">
                                    {candidate.title}
                                  </span>
                                </button>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {renderCreateModal()}
      {renderDrawer()}
    </section>
  )
}
