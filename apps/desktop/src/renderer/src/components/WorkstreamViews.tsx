import { useEffect, useMemo, useRef } from 'react'
import { ChevronRight, Inbox } from 'lucide-react'
import { App as WorkstreamApp } from '@rail/ui/App'
import styles from '@rail/ui/styles.css?inline'
import { withWorkstreamStatusFilters, workstreamStatusSelections } from '../../../shared/project-views'
import type { ProjectView } from '../../../shared/project-navigation'
import { ElectronIpcBridge } from '../bridge/electron-ipc-bridge'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

// Keep the sidebar's document-level tokens and resets inside its desktop panel.
// Native @scope keeps popover positioning and document event handlers intact.
const scopedStyles = `@scope (.rail-workstream) {
  ${styles.replaceAll(':root', ':scope').replace(/html,\s*body,\s*#root/g, ':scope')}
}

/* Desktop settings own these screens; hide the embedded copy until it is redirected. */
.rail-workstream .ws-content .ws-pane-pad:has(fieldset) {
  visibility: hidden;
}
`

function restoreEmbeddedSettings(host: ParentNode): boolean {
  const pane = host.querySelector('.ws-content .ws-pane-pad')
  if (!pane || !pane.querySelector('fieldset')) return false
  useRailStore.getState().setSettingsOpen(true)
  const buttons = host.querySelectorAll('.ws-inline-callout button')
  for (const button of buttons) {
    if ((button.textContent ?? '').trim().startsWith('←')) {
      ;(button as HTMLButtonElement).click()
      break
    }
  }
  return true
}

export function GlobalInboxView(): React.ReactElement {
  const { t, resolvedLanguage } = useI18n()
  const inbox = useRailStore((s) => s.globalInbox)
  const selectWorkstream = useRailStore((s) => s.selectWorkstream)
  useEffect(() => {
    void useRailStore.getState().loadGlobalInbox()
  }, [])
  if (!inbox.items.length) {
    return (
      <div className="m-auto text-center text-[var(--text-muted)] text-[length:var(--fs-ui)]">
        <Inbox className="mx-auto mb-3 w-7 h-7" />
        {t('workspace.empty')}
      </div>
    )
  }
  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 py-2">
      {inbox.items.map((item) => (
        <button
          key={JSON.stringify([item.workspaceRoot, item.workstreamId, item.kind, item.id])}
          type="button"
          onClick={() => selectWorkstream(item.workspaceRoot, item.workstreamId ?? null, 'inbox')}
          className="w-full text-left rounded-lg hover:bg-[var(--bg-hover)] flex items-center gap-3 p-3"
        >
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 text-[length:var(--fs-sm)] text-[var(--text-muted)]">
              <span className="font-medium truncate text-[var(--accent-text)]">{item.projectName}</span>
              <span className="shrink-0">{t(`workspace.${item.kind}`)}</span>
              <span className="ml-auto">{new Date(item.createdAt).toLocaleDateString(resolvedLanguage)}</span>
            </div>
            <div className="mt-1 text-[length:var(--fs-base)] line-clamp-2 break-words">
              {item.kind === 'question'
                ? item.questions.map((question) => question.question).join(' ')
                : item.note || item.target}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--text-muted)]" />
        </button>
      ))}
    </div>
  )
}

export function WorkstreamViews({
  root,
  workstreamId,
  view
}: {
  root: string
  workstreamId?: string
  view: ProjectView
}): React.ReactElement | null {
  const { t } = useI18n()
  const theme = useRailStore((s) => s.snapshot?.settings.resolvedTheme)
  const select = useRailStore((s) => s.setActiveTab)
  const filters = useRailStore((s) => s.filters)
  const setFilters = useRailStore((s) => s.setFilters)
  const hostRef = useRef<HTMLDivElement>(null)
  const bridge = useMemo(() => new ElectronIpcBridge(root, workstreamId), [root, workstreamId])
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const intercept = (): void => {
      restoreEmbeddedSettings(host)
    }
    intercept()
    if (typeof MutationObserver === 'undefined') return
    const observer = new MutationObserver(intercept)
    observer.observe(host, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [root, workstreamId])
  const statusSelection = useMemo(() => workstreamStatusSelections(filters), [filters])
  const controlledStatusKeys = useMemo(
    () => statusSelection.filter((item) => item.operator !== 'is_not').map((item) => item.key),
    [statusSelection]
  )
  const controlledExcludedStatusKeys = useMemo(
    () => statusSelection.filter((item) => item.operator === 'is_not').map((item) => item.key),
    [statusSelection]
  )
  if (view === 'overview' || view === 'activity') return null
  return (
    <div ref={hostRef} className="rail-workstream min-h-0 h-full" data-theme={theme}>
      <style>{scopedStyles}</style>
      <WorkstreamApp
        key={`${root}::${workstreamId ?? ''}`}
        bridge={bridge}
        embeddedTab={view}
        onNavigate={select}
        confirmReviewedHead={(number, oid) =>
          window.confirm(t('drawer.confirmReviewedHead', { number, oid }))
        }
        controlledStatusKeys={controlledStatusKeys}
        controlledExcludedStatusKeys={controlledExcludedStatusKeys}
        onControlledStatusesChange={(selection) => setFilters(withWorkstreamStatusFilters(filters, selection))}
      />
    </div>
  )
}
