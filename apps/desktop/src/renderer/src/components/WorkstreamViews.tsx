import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, Inbox } from 'lucide-react'
import type { WorkstreamBrief } from '@rail/core/brief'
import { App as WorkstreamApp } from '@rail/ui/App'
import styles from '@rail/ui/styles.css?inline'
import { workstreamStatusSelections } from '../../../shared/project-views'
import type { RailProject } from '../../../shared/types'
import type { ProjectView } from '../../../shared/project-navigation'
import { ElectronIpcBridge } from '../bridge/electron-ipc-bridge'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

// Keep the sidebar's document-level tokens and resets inside its desktop panel.
// Native @scope keeps popover positioning and document event handlers intact.
const scopedStyles = `@scope (.rail-workstream) {
  ${styles.replaceAll(':root', ':scope').replace(/html,\s*body,\s*#root/g, ':scope')}
}`

export function GlobalInboxView() {
  const { t, resolvedLanguage } = useI18n()
  const inbox = useRailStore(s => s.globalInbox)
  const selectLocal = useRailStore(s => s.selectLocal)
  if (!inbox.items.length) return (
    <div className="m-auto text-center text-[var(--text-muted)] text-[length:var(--fs-ui)]">
      <Inbox className="mx-auto mb-3 w-7 h-7" />
      {t('workspace.empty')}
    </div>
  )
  return (
    <div className="overflow-y-auto px-3 py-2">
      {inbox.items.map(item => (
        <button key={JSON.stringify([item.workspaceRoot, item.kind, item.id])}
          onClick={() => selectLocal(item.workspaceRoot, 'inbox', item.boardId)}
          className="w-full text-left rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-3 p-3">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-[length:var(--fs-sm)] text-[var(--text-muted)]">
              <span className="font-medium truncate text-[var(--accent-text)]">{item.projectName}</span>
              <span className="shrink-0">{t(`workspace.${item.kind}`)}</span>
              <span className="ml-auto">{new Date(item.createdAt).toLocaleDateString(resolvedLanguage)}</span>
            </div>
            <div className="mt-1 text-[length:var(--fs-base)] line-clamp-2 break-words">
              {item.kind === 'question' ? item.questions.map(q => q.question).join(' ') : item.note || item.target}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
        </button>
      ))}
    </div>
  )
}

export function ConnectRepository({ project }: { project: RailProject }) {
  const { t } = useI18n()
  const { snapshot, pickAndBindLocalRepo, setProjectDefaultRepo, showToast } = useRailStore()
  const repo = project.defaultRepoNameWithOwner
  const repos = snapshot?.repos.filter(r => r.accountLogin === project.accountLogin) ?? []
  const bind = async () => {
    if (!repo) return
    try {
      const result = await pickAndBindLocalRepo(repo)
      if (!result.canceled && !result.validation?.valid) showToast(t('workspace.error'), 'waiting')
    } catch {
      showToast(t('workspace.error'), 'waiting')
    }
  }
  return (
    <div className="m-auto flex flex-col items-center gap-3 p-5 text-[length:var(--fs-ui)]">
      {repo ? <span className="break-all">{repo}</span> : (
        <select className="max-w-full" value="" onChange={event => {
          const chosen = repos.find(r => r.id === event.target.value)
          if (chosen) void setProjectDefaultRepo(project.id, chosen.id, chosen.nameWithOwner)
        }}>
          <option value="">{t('workspace.noRepo')}</option>
          {repos.map(r => <option key={r.id} value={r.id}>{r.nameWithOwner}</option>)}
        </select>
      )}
      <button disabled={!repo} onClick={() => void bind()}
        className="rounded-md px-3 py-1.5 bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] disabled:opacity-50">
        {t('workspace.bind')}
      </button>
    </div>
  )
}

function BriefView({ root, boardId, activity }: { root: string; boardId?: string; activity: boolean }) {
  const { t, resolvedLanguage } = useI18n()
  const select = useRailStore(s => s.setActiveTab)
  const revision = useRailStore(s => s.localRevision)
  const [brief, setBrief] = useState<WorkstreamBrief | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const api = window.rail.workstream
    let request = 0
    const load = async () => {
      const id = ++request
      try {
        const value = await api.getProjectBrief(root, boardId)
        if (id !== request) return
        setBrief(value)
        setFailed(Boolean(value.workspaceBlockedReason))
      } catch {
        if (id === request) setFailed(true)
      }
    }
    const unsubscribe = api.onUpdated(event => {
      if (event.scope === 'project' && event.workspaceRoot === root && event.boardId === boardId) void load()
    })
    let disposed = false
    void api.watchProject(root, boardId).then(() => {
      if (!disposed) void load()
    }).catch(() => { if (!disposed) setFailed(true) })
    return () => {
      disposed = true
      request++
      unsubscribe()
      void api.watchProject(null)
    }
  }, [root, boardId, revision])

  if (failed || !brief) return <p className="m-auto">{t(failed ? 'workspace.error' : 'workspace.loading')}</p>
  if (!brief.state.initialized) return (
    <button className="m-auto text-[var(--accent-text)]" onClick={() => select('tasks')}>{t('workspace.start')}</button>
  )
  const { ledger, workers, board } = brief
  return (
    <div className="overflow-y-auto">
      <div className="max-w-3xl mx-auto p-5 space-y-5 text-[length:var(--fs-ui)] break-words">
        {activity ? (
          <>
            {!ledger.recentHistory.length && <p>{t('workspace.noHistory')}</p>}
            {ledger.recentHistory.map(({ ts, text }, i) => (
              <article key={ts + i}>
                <time className="text-[var(--text-muted)]">{new Date(ts).toLocaleString(resolvedLanguage)}</time>
                <p className="mt-1 whitespace-pre-wrap">{text}</p>
              </article>
            ))}
          </>
        ) : (
          <>
            <h1 className="text-xl font-semibold">{brief.state.title}</h1>
            <div>
              <div className="flex justify-between mb-2">
                <button onClick={() => select('tasks')}>{t('workspace.progress', { done: board.doneTasksTotal, total: board.totalTasks })}</button>
                <span>{ledger.progressEstimate}%</span>
              </div>
              <div className="rounded-full bg-[var(--bg-hover)] overflow-hidden">
                <div className="h-1.5 bg-[var(--accent)]" style={{ width: ledger.progressEstimate + '%' }} />
              </div>
              <p className="mt-3 whitespace-pre-wrap">{ledger.current}</p>
            </div>
            <div className="flex flex-wrap gap-3">
              <button className="rounded-lg bg-[var(--bg-surface)] px-3 py-2 text-left" onClick={() => select('agents')}>
                {t('header.agents')} · {t('workspace.agents', { running: workers.running, waiting: workers.waiting, review: workers.unreviewed })}
              </button>
              <button className="rounded-lg bg-[var(--bg-surface)] px-3 py-2" onClick={() => select('inbox')}>
                {t('header.inbox')} · {brief.pendingQuestionsTotal + brief.attentionItemsTotal}
              </button>
            </div>
            <div>
              {brief.activeTasks.map(task => (
                <button key={task.id} className="flex w-full text-left gap-3 py-2 hover:bg-[var(--bg-hover)]" onClick={() => select('tasks')}>
                  <span className="text-[var(--text-muted)] shrink-0">{task.id}</span>
                  <span className="min-w-0">{task.title}</span>
                </button>
              ))}
              {brief.activeTasksTruncated && <button onClick={() => select('tasks')} className="text-[var(--accent-text)]">{t('header.tasks')} →</button>}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function WorkstreamViews({ root, boardId, view }: { root: string; boardId?: string; view: ProjectView }) {
  const { t } = useI18n()
  const theme = useRailStore(s => s.snapshot?.settings.resolvedTheme)
  const select = useRailStore(s => s.setActiveTab)
  const revision = useRailStore(s => s.localRevision)
  const filters = useRailStore(s => s.filters)
  const setWorkstreamStatusFilters = useRailStore(s => s.setWorkstreamStatusFilters)
  const bridge = useMemo(() => new ElectronIpcBridge(root, boardId), [root, boardId])
  const statusSelection = useMemo(() => workstreamStatusSelections(filters), [filters])
  const controlledStatusKeys = useMemo(
    () => statusSelection.filter(s => s.operator !== 'is_not').map(s => s.key),
    [statusSelection]
  )
  const controlledExcludedStatusKeys = useMemo(
    () => statusSelection.filter(s => s.operator === 'is_not').map(s => s.key),
    [statusSelection]
  )
  if (view === 'overview' || view === 'activity') return <BriefView root={root} boardId={boardId} activity={view === 'activity'} />
  return (
    <div className="rail-workstream min-h-0 h-full" data-theme={theme}>
      <style>{scopedStyles}</style>
      <WorkstreamApp
        key={revision} bridge={bridge} embeddedTab={view} onNavigate={select}
        confirmReviewedHead={(number, oid) => window.confirm(t('drawer.confirmReviewedHead', { number, oid }))}
        controlledStatusKeys={controlledStatusKeys}
        controlledExcludedStatusKeys={controlledExcludedStatusKeys}
        onControlledStatusesChange={(selection) => setWorkstreamStatusFilters(selection)}
      />
    </div>
  )
}
