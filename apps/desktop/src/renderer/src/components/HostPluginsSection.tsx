import { useEffect } from 'react'
import { ChevronRight, Copy, RefreshCw, Terminal, Users } from 'lucide-react'
import grokIcon from '@lobehub/icons-static-svg/icons/grokbot.svg'
import { availableWorkerCount } from '../../../shared/settings-api'
import { canSyncHostPlugin, type HostPluginStatus } from '../../../shared/host-plugins'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

const action = 'inline-flex items-center justify-center gap-1 px-2 py-1 rounded-md bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] text-[length:var(--fs-meta)] font-medium disabled:opacity-50'

function HostRow({ host }: { host: HostPluginStatus }) {
  const { t } = useI18n()
  const { hostPluginBusy, hostPluginFailed, syncHostPlugin, showToast } = useRailStore()
  const { id, installState, detail, setup } = host
  const writable = canSyncHostPlugin(id)
  const ready = installState === 'synced'
  const copy = async (field: 'connectorJson' | 'setupPrompt') => {
    const fresh = await syncHostPlugin('grok-bot')
    if (fresh?.installState !== 'synced' || !fresh.setup) return
    try {
      await navigator.clipboard.writeText(fresh.setup[field])
      showToast(t('dispatch.installCopiedCmd'))
    } catch {
      showToast(t('settings.copyFailed'), 'waiting')
    }
  }

  return (
    <li className="py-3 space-y-1 text-[length:var(--fs-xs)] text-[var(--text-muted)]">
      <div className="flex flex-wrap items-center gap-1.5">
        {host.brand === 'grok'
          ? <img src={grokIcon} alt="" className="size-4 dark:invert" />
          : <AgentProviderIcon provider={host.brand} size={16} />}
        <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
          {host.displayName}
        </h3>
        <span className={ready ? 'text-[var(--accent-text)]' : 'text-[var(--text-secondary)]'}>
          {t(`settings.hostState.${installState}`)}
        </span>
        <button
          type="button"
          className={`ml-auto ${writable && !ready
            ? 'px-2 py-1 rounded-md text-[length:var(--fs-meta)] font-medium bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] disabled:opacity-50'
            : action}`}
          disabled={!!hostPluginBusy}
          onClick={() => void syncHostPlugin(id)}
        >
          {hostPluginBusy === id ? t('settings.hostWorking')
            : writable ? t('settings.hostSync') : t('dispatch.refreshEnvBtn')}
        </button>
      </div>
      <div className="tabular-nums break-words">
        {t('settings.hostVersions', {
          installed: host.installedVersion ?? '—', source: host.sourceVersion ?? '—', count: host.symlinkCount
        })}
      </div>
      <div className="truncate font-mono select-text" title={host.targetPath}>
        {host.targetPath}
      </div>
      {!ready && (
        <p className="text-[var(--text-secondary)] break-words">
          {t(`settings.hostReason.${detail}`)} {host.missingFile}
        </p>
      )}
      {id === 'claude-code' && <p>{t('settings.claudeHint')}</p>}
      {id === 'grok-bot' && setup && (
        <>
          <p>{t('settings.grokHint')}</p>
          <div className="truncate font-mono select-text" title={setup.skillPath}>{setup.skillPath}</div>
          <div className="flex flex-wrap gap-2 pt-1">
            <button className={action} disabled={!!hostPluginBusy || hostPluginFailed}
              onClick={() => void copy('connectorJson')}>
              <Copy className="size-3" />{t('settings.grokJson')}
            </button>
            <button className={action} disabled={!!hostPluginBusy || hostPluginFailed}
              onClick={() => void copy('setupPrompt')}>
              <Copy className="size-3" />{t('settings.grokPrompt')}
            </button>
          </div>
        </>
      )}
    </li>
  )
}

export function HostPluginsSection({ navigate }: { navigate: (tab: 'dispatch' | 'accounts') => void }) {
  const { t } = useI18n()
  const {
    hostPlugins, hostPluginBusy, hostPluginFailed, loadHostPlugins, workerClis, snapshot
  } = useRailStore()

  useEffect(() => { void loadHostPlugins() }, [loadHostPlugins])

  return (
    <section aria-busy={!!hostPluginBusy}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-[length:var(--fs-title)] text-[var(--text-primary)]">
          {t('settings.hostTitle')}
        </h2>
        <button className={action} disabled={!!hostPluginBusy} onClick={() => void loadHostPlugins()}>
          <RefreshCw className={`size-3 ${hostPluginBusy === 'list' ? 'animate-spin' : ''}`} />
          {t('dispatch.refreshEnvBtn')}
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2 mt-3">
        <button className={action} onClick={() => navigate('dispatch')}>
          <Terminal className="size-3" />{t('settings.workerCount', {
            count: availableWorkerCount(workerClis) ?? '—'
          })}<ChevronRight className="size-3" />
        </button>
        <button className={action} onClick={() => navigate('accounts')}>
          <Users className="size-3" />{t('settings.accountCount', {
            count: snapshot?.accounts.filter(account => account.enabled).length ?? 0
          })}<ChevronRight className="size-3" />
        </button>
      </div>
      {hostPluginFailed && (
        <p role="alert" className="mt-3 text-[length:var(--fs-xs)] text-red-500">
          {t('settings.hostFailed')}
        </p>
      )}
      <ul className="divide-y divide-[var(--border-subtle)]">
        {hostPlugins.map(host => <HostRow key={host.id} host={host} />)}
      </ul>
    </section>
  )
}
