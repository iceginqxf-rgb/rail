import { useState } from 'react'
import { RefreshCw, Terminal } from 'lucide-react'
import { availableWorkerCount, type WorkerCliId } from '../../../shared/settings-api'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

export function WorkerCliSection() {
  const { t } = useI18n()
  const { workerClis, workerBusy, refreshWorkers } = useRailStore()
  const [selected, setSelected] = useState<WorkerCliId | null>(null)

  return (
    <section className="pb-3 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
      <div className="flex justify-between items-center gap-2 mb-2">
        <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
          {t('settings.workerCount', { count: availableWorkerCount(workerClis) ?? '—' })}
        </h3>
        <button className="inline-flex items-center gap-1 text-[var(--accent-text)] disabled:opacity-50"
          disabled={workerBusy} onClick={() => void refreshWorkers()}>
          <RefreshCw className={`size-3 ${workerBusy ? 'animate-spin' : ''}`} />
          {t('dispatch.refreshEnvBtn')}
        </button>
      </div>
      {workerClis?.map(cli => (
        <div key={cli.provider} className="py-1.5">
          <div className="flex items-center gap-2">
            {cli.provider === 'pi' ? <Terminal className="size-3.5" />
              : <AgentProviderIcon provider={cli.provider === 'droid' ? 'factory' : cli.provider} size={14} />}
            <span className="shrink-0 font-medium text-[var(--text-secondary)]">{cli.label}</span>
            {cli.available ? (
              <span title={cli.path ?? undefined} className="truncate ml-auto font-mono select-text">
                {cli.version} {cli.path}
              </span>
            ) : cli.installState === 'installing' ? (
              <span>{t('settings.workerInstalling')}</span>
            ) : (
              <>
                <span>{t(cli.installState === 'error' ? 'settings.workerInstallFailed' : 'dispatch.notInstalled')}</span>
                {cli.installCommand && (
                  <button className="ml-auto text-[var(--accent-text)]"
                    aria-expanded={selected === cli.provider}
                    onClick={() => setSelected(selected === cli.provider ? null : cli.provider)}>
                    {t('settings.workerInstall')}
                  </button>
                )}
              </>
            )}
          </div>
          {!cli.available && cli.installCommand && cli.installState !== 'installing' && selected === cli.provider && (
            <div className="mt-2 p-2 rounded-md bg-[var(--bg-surface)] space-y-2">
              <code className="block break-all select-text">{cli.installCommand}</code>
              <div className="flex items-center justify-between gap-2">
                {cli.docsUrl && (
                  <button className="text-[var(--accent-text)]"
                    onClick={() => void window.rail.openExternal(cli.docsUrl!)}>
                    {t('dispatch.installDocsLink')}
                  </button>
                )}
                <button disabled={workerBusy} onClick={() => {
                  setSelected(null)
                  void refreshWorkers(cli.provider)
                }} className="rounded-md px-2 py-1 bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] disabled:opacity-50">
                  {t('settings.workerConfirm', { agent: cli.label })}
                </button>
              </div>
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
