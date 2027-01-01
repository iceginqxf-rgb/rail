import { useState } from 'react'
import { RefreshCw, Terminal } from 'lucide-react'
import {
  unifiedStateLabelKeys, workerCliState, type WorkerCliId
} from '../../../shared/settings-api'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

const subtleButton =
  'inline-flex items-center justify-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50'
const primaryButton =
  'inline-flex items-center justify-center gap-1 rounded-md bg-[var(--btn-primary-bg)] px-2 py-1 text-[length:var(--fs-meta)] font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50'
const badgeClass =
  'inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-[1px] text-[10.5px] font-medium leading-tight text-[var(--text-secondary)]'

export function WorkerCliSection() {
  const { t } = useI18n()
  const { workerClis, workerBusy, refreshWorkers } = useRailStore()
  const [selected, setSelected] = useState<WorkerCliId | null>(null)

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
          {t('settings.workerLocalTitle')}
        </h3>
        <button type="button" className={subtleButton} disabled={workerBusy}
          onClick={() => void refreshWorkers()}>
          <RefreshCw className={`size-3 ${workerBusy ? 'animate-spin' : ''}`} />
          {t('dispatch.refreshEnvBtn')}
        </button>
      </div>
      {workerClis?.map(cli => {
        const state = workerCliState(cli)
        const installing = cli.installState === 'installing'
        const canAct = !installing && state !== 'latest' && !!cli.installCommand
        const actionLabel = state === 'repair'
          ? t('settings.hostActionRepair')
          : state === 'updatable'
            ? t('settings.hostActionUpdate')
            : t('settings.hostActionInstall')
        return (
          <div key={cli.provider} className="py-2 border-t border-[var(--border-subtle)]">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-[var(--text-secondary)]">
                {cli.provider === 'pi'
                  ? <Terminal className="size-3.5" />
                  : <AgentProviderIcon provider={cli.provider === 'droid' ? 'factory' : cli.provider} size={14} />}
              </span>
              <span className="shrink-0 font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
                {cli.label}
              </span>
              {cli.available && cli.version && (
                <span className="text-[length:var(--fs-xs)] tabular-nums text-[var(--text-muted)]">
                  v{cli.version}
                </span>
              )}
              {installing ? (
                <span className={`ml-auto ${badgeClass}`} aria-busy="true">
                  {t('settings.workerInstalling')}
                </span>
              ) : (
                <>
                  <span className={`ml-auto ${badgeClass}`}>
                    {t(unifiedStateLabelKeys[state])}
                  </span>
                  {canAct ? (
                    <button
                      type="button"
                      className={primaryButton}
                      disabled={workerBusy}
                      aria-expanded={selected === cli.provider}
                      onClick={() => setSelected(selected === cli.provider ? null : cli.provider)}
                    >
                      {actionLabel}
                    </button>
                  ) : null}
                </>
              )}
            </div>
            {canAct && selected === cli.provider && (
              <div className="mt-2 p-2 rounded-md bg-[var(--bg-surface)] space-y-2">
                <code className="block break-all select-text text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
                  {cli.installCommand}
                </code>
                <div className="flex items-center justify-between gap-2">
                  {cli.docsUrl ? (
                    <button type="button" className={subtleButton}
                      onClick={() => void window.rail.openExternal(cli.docsUrl!)}>
                      {t('dispatch.installDocsLink')}
                    </button>
                  ) : <span />}
                  <button type="button" disabled={workerBusy} className={primaryButton}
                    onClick={() => {
                      setSelected(null)
                      void refreshWorkers(cli.provider)
                    }}>
                    {t('settings.workerConfirm', { agent: cli.label })}
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })}
    </section>
  )
}
