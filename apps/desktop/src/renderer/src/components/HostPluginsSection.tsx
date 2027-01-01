import { useEffect } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import grokIcon from '@lobehub/icons-static-svg/icons/grokbot.svg'
import {
  HOST_PLUGIN_STATE_KEYS, buildHostSetupPrompt, canRunHostSync, filterInstalledHosts,
  hostPluginState, type HostPluginStatus
} from '../../../shared/host-plugins'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

const subtleButton =
  'inline-flex items-center justify-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50'
const primaryButton =
  'inline-flex items-center justify-center gap-1 rounded-md bg-[var(--btn-primary-bg)] px-2 py-1 text-[length:var(--fs-meta)] font-medium text-[var(--btn-primary-text)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-50'
const badgeClass =
  'inline-flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-[1px] text-[10.5px] font-medium leading-tight text-[var(--text-secondary)]'

function HostRow({ host }: { host: HostPluginStatus }) {
  const { t } = useI18n()
  const { hostPluginBusy, hostPluginFailed, syncHostPlugin, showToast } = useRailStore()
  const state = host.state ?? hostPluginState(host)
  const writable = canRunHostSync(host)
  const manual = host.updateMode === 'manual' && state !== 'latest'
  const manualRepair = !writable && !manual && state === 'repair'
  const busy = hostPluginBusy === host.id
  const actionLabel = state === 'installable'
    ? t('settings.hostActionInstall')
    : state === 'updatable'
      ? t('settings.hostActionUpdate')
      : t('settings.hostActionRepair')

  const copyPrompt = async () => {
    let prompt: string
    if (host.id === 'grok-bot') {
      let fresh: HostPluginStatus | undefined
      try {
        fresh = await syncHostPlugin('grok-bot')
      } catch {
        fresh = undefined
      }
      if (!fresh || fresh.installState !== 'synced' ||
        !fresh.setup?.connectorJson || !fresh.setup.skillPath) {
        showToast(t('settings.hostGrokCopyUnavailable'), 'waiting')
        return
      }
      try {
        prompt = buildHostSetupPrompt(host.id, fresh.setup)
      } catch {
        showToast(t('settings.hostGrokCopyUnavailable'), 'waiting')
        return
      }
    } else {
      prompt = buildHostSetupPrompt(host.id, host.setup)
    }
    try {
      await navigator.clipboard.writeText(prompt)
      showToast(t('settings.hostCopied'))
    } catch {
      showToast(t('settings.copyFailed'), 'waiting')
    }
  }

  return (
    <li className="py-3 flex flex-wrap items-center gap-2">
      <span className="shrink-0 text-[var(--text-secondary)]">
        {host.brand === 'grok'
          ? <img src={grokIcon} alt="" className="size-4 dark:invert" />
          : <AgentProviderIcon provider={host.brand} size={16} />}
      </span>
      <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
        {host.displayName}
      </h3>
      <span className={badgeClass}>{t(HOST_PLUGIN_STATE_KEYS[state])}</span>
      <span className="ml-auto flex items-center gap-1.5">
        <button type="button" className={subtleButton}
          disabled={!!hostPluginBusy || hostPluginFailed}
          onClick={() => void copyPrompt()}>
          <Copy className="size-3" />
          {t('settings.hostCopyPrompt')}
        </button>
        {writable && state !== 'latest' && (
          <button type="button" className={primaryButton}
            disabled={!!hostPluginBusy}
            onClick={() => void syncHostPlugin(host.id)}>
            {busy ? t('settings.hostWorking') : actionLabel}
          </button>
        )}
      </span>
      {manual && (
        <p className="basis-full text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
          {t('settings.hostManualUpdate')}
        </p>
      )}
      {manualRepair && (
        <p className="basis-full text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
          {t('settings.hostManualRepair')}
        </p>
      )}
    </li>
  )
}

export function HostPluginsSection() {
  const { t } = useI18n()
  const { hostPlugins, hostPluginBusy, hostPluginFailed, loadHostPlugins } = useRailStore()

  useEffect(() => { void loadHostPlugins() }, [loadHostPlugins])

  const installedHosts = filterInstalledHosts(hostPlugins)

  return (
    <section aria-busy={!!hostPluginBusy}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-[length:var(--fs-title)] text-[var(--text-primary)]">
          {t('settings.hostTitle')}
        </h2>
        <button type="button" className={subtleButton} disabled={!!hostPluginBusy}
          onClick={() => void loadHostPlugins()}>
          <RefreshCw className={`size-3 ${hostPluginBusy === 'list' ? 'animate-spin' : ''}`} />
          {t('settings.hostRefresh')}
        </button>
      </div>
      {hostPluginFailed && (
        <p role="alert" className="mt-3 text-[length:var(--fs-xs)] text-red-500">
          {t('settings.hostFailed')}
        </p>
      )}
      {installedHosts.length === 0 ? (
        <p className="py-6 text-[length:var(--fs-sm)] text-[var(--text-secondary)]">
          {t(hostPluginBusy === 'list' ? 'settings.hostsLoading' : 'settings.hostsEmpty')}
        </p>
      ) : (
        <ul className="divide-y divide-[var(--border-subtle)]">
          {installedHosts.map(host => <HostRow key={host.id} host={host} />)}
        </ul>
      )}
    </section>
  )
}
