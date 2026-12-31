import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { DispatchAgentCliInfo } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

export function WorkerCliSection({ refresh }: { refresh: () => Promise<void> }) {
  const { t } = useI18n()
  const { snapshot, dispatchEnv, installAgentCli, showToast } = useRailStore()
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const terminals = dispatchEnv?.terminals.filter(item => item.installed) ?? []
  const terminal = terminals.find(item => item.id === snapshot?.settings.preferredTerminal) ?? terminals[0]

  async function install(agent: DispatchAgentCliInfo) {
    if (!terminal || busy) return
    setBusy(true)
    try {
      const result = await installAgentCli({ agentCli: agent.id, terminalApp: terminal.id })
      if (!result.ok) throw new Error()
      showToast(t('toast.agentInstallStarted', { agent: agent.label, terminal: terminal.label }))
      setSelected(null)
    } catch {
      showToast(t('settings.workerFailed'), 'waiting')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="py-3 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
      <div className="flex justify-between items-center gap-2 mb-2">
        <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
          {t('settings.workerCount', {
            count: dispatchEnv?.agents.filter(agent => agent.installed).length ?? '—'
          })}
        </h3>
        <button className="inline-flex items-center gap-1 text-[var(--accent-text)] disabled:opacity-50"
          disabled={busy} onClick={() => {
            setBusy(true)
            void refresh().finally(() => setBusy(false))
          }}>
          <RefreshCw className={`size-3 ${busy ? 'animate-spin' : ''}`} />
          {t('dispatch.refreshEnvBtn')}
        </button>
      </div>
      {dispatchEnv?.agents.map(agent => (
        <div key={agent.id} className="py-1.5">
          <div className="flex items-center gap-2">
            <AgentProviderIcon provider={agent.provider} size={14} />
            <span className="shrink-0 font-medium text-[var(--text-secondary)]">{agent.label}</span>
            {agent.installed ? (
              <span title={agent.binaryPath ?? undefined} className="truncate ml-auto font-mono select-text">
                {agent.binaryPath}
              </span>
            ) : (
              <>
                <span>{t('dispatch.notInstalled')}</span>
                <button className="ml-auto text-[var(--accent-text)]"
                  aria-expanded={selected === agent.id}
                  onClick={() => setSelected(selected === agent.id ? null : agent.id)}>
                  {t('settings.workerInstall')}
                </button>
              </>
            )}
          </div>
          {!agent.installed && selected === agent.id && (
            <div className="mt-2 p-2 rounded-md bg-[var(--bg-surface)] space-y-2">
              <code className="block break-all select-text">{agent.installCommand}</code>
              <button className="text-[var(--accent-text)]"
                onClick={() => void window.rail.openExternal(agent.docsUrl)}>
                {t('dispatch.installDocsLink')}
              </button>
              {dispatchEnv.supported && terminal && (
                <>
                  <p>{t('dispatch.installConfirmDesc', { terminal: terminal.label })}</p>
                  <button disabled={busy} onClick={() => void install(agent)}
                    className="rounded-md px-2 py-1 bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] disabled:opacity-50">
                    {t('dispatch.installConfirmBtn', { terminal: terminal.label })}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      ))}
    </section>
  )
}
