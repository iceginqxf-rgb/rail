import { useEffect, useMemo, useState } from 'react'
import type { CodexServiceTier, ReasoningEffort, WorkerProfileSelection } from '@rail/core/types'
import {
  workerProviders, workerRoleKeys,
  type WorkerCli, type WorkerCliId, type WorkerRoleKey
} from '../../../shared/settings-api'
import {
  CODEX_SERVICE_TIER_VALUES, buildGlobalWorkerProfilePatch, buildWorkerModelOptions,
  firstModel, normalizeDesktopProvider, normalizeServiceTier, resolveEffortChoices,
  resolveWorkerEffort, resolveWorkerModel, supportsServiceTier
} from '../../../shared/worker-profile'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

const selectClass =
  'h-[28px] w-full px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--border-strong)] disabled:opacity-50'
const primaryButton =
  'inline-flex items-center justify-center h-[28px] px-3 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-50'

function fallbackClis(): WorkerCli[] {
  return workerProviders.map(provider => ({
    provider,
    label: provider,
    available: false,
    suggestedModels: []
  }))
}

export function WorkerProfileSection() {
  const { t } = useI18n()
  const {
    workerClis, workerProfiles, workerProfileBusy,
    workerProfilesLoaded, workerProfilesError,
    saveWorkerProfiles, showToast
  } = useRailStore()

  const profileReady =
    workerProfiles !== null && workerProfilesLoaded !== false && !workerProfilesError
  const clis = workerClis ?? fallbackClis()
  const [provider, setProvider] = useState<WorkerProfileSelection['provider']>('codex')
  const [model, setModel] = useState('inherit')
  const [effort, setEffort] = useState<ReasoningEffort>('high')
  const [serviceTier, setServiceTier] = useState<CodexServiceTier | undefined>(undefined)
  const [roleDrafts, setRoleDrafts] = useState<Partial<Record<WorkerRoleKey, WorkerProfileSelection>>>({})
  const [syncedProfile, setSyncedProfile] = useState<typeof workerProfiles>(null)
  const [syncedClis, setSyncedClis] = useState<typeof workerClis>(null)

  useEffect(() => {
    if (!workerProfiles) return
    if (workerProfiles !== syncedProfile) {
      const defaultProfile = workerProfiles.defaultProfile
      if (workerClis === null) {
        // Keep the raw template until CLI detection reveals which providers exist.
        const rawRoles: Partial<Record<WorkerRoleKey, WorkerProfileSelection>> = {}
        for (const role of workerRoleKeys) {
          const item = workerProfiles.roleOverrides?.[role]
          if (item) rawRoles[role] = { ...item }
        }
        setProvider(defaultProfile.provider)
        setModel(defaultProfile.model)
        setEffort(defaultProfile.reasoningEffort)
        setServiceTier(defaultProfile.serviceTier)
        setRoleDrafts(rawRoles)
        setSyncedProfile(workerProfiles)
        setSyncedClis(workerClis)
        return
      }
      const loadedClis = workerClis
      const nextProvider = normalizeDesktopProvider(defaultProfile.provider, loadedClis)
      const cli = loadedClis.find(item => item.provider === nextProvider)
      const candidateModel = defaultProfile.provider === nextProvider
        ? defaultProfile.model
        : (firstModel(cli) ?? 'inherit')
      const nextModel = resolveWorkerModel(cli, candidateModel).model
      const choices = resolveEffortChoices(cli, nextModel)
      setProvider(nextProvider)
      setModel(nextModel)
      setEffort(
        choices.options.some(option => option.value === defaultProfile.reasoningEffort)
          ? defaultProfile.reasoningEffort
          : choices.defaultEffort
      )
      setServiceTier(normalizeServiceTier(nextProvider, defaultProfile.serviceTier))
      const roles: Partial<Record<WorkerRoleKey, WorkerProfileSelection>> = {}
      for (const role of workerRoleKeys) {
        const item = workerProfiles.roleOverrides?.[role]
        if (!item) continue
        const itemProvider = normalizeDesktopProvider(item.provider, loadedClis)
        const itemCli = loadedClis.find(cli => cli.provider === itemProvider)
        const itemCandidate = item.provider === itemProvider
          ? item.model
          : (firstModel(itemCli) ?? 'inherit')
        const itemModel = resolveWorkerModel(itemCli, itemCandidate).model
        const itemChoices = resolveEffortChoices(itemCli, itemModel)
        roles[role] = {
          provider: itemProvider,
          model: itemModel,
          reasoningEffort: itemChoices.options.some(option => option.value === item.reasoningEffort)
            ? item.reasoningEffort
            : itemChoices.defaultEffort,
          ...(normalizeServiceTier(itemProvider, item.serviceTier)
            ? { serviceTier: normalizeServiceTier(itemProvider, item.serviceTier) }
            : {})
        }
      }
      setRoleDrafts(roles)
      setSyncedProfile(workerProfiles)
      setSyncedClis(workerClis)
      return
    }
    if (workerClis === syncedClis) return
    setSyncedClis(workerClis)
    if (!workerClis) return

    const nextProvider = normalizeDesktopProvider(provider, workerClis)
    const nextCli = workerClis.find(item => item.provider === nextProvider)
    const nextModel = resolveWorkerModel(nextCli, model).model
    setProvider(nextProvider)
    setModel(nextModel)
    setEffort(resolveWorkerEffort(nextCli, nextModel, effort))
    setServiceTier(normalizeServiceTier(nextProvider, serviceTier))
    setRoleDrafts(prev => {
      const next: Partial<Record<WorkerRoleKey, WorkerProfileSelection>> = {}
      for (const role of workerRoleKeys) {
        const draft = prev[role]
        if (!draft) continue
        const itemProvider = normalizeDesktopProvider(draft.provider, workerClis)
        const itemCli = workerClis.find(cli => cli.provider === itemProvider)
        const itemModel = resolveWorkerModel(itemCli, draft.model).model
        next[role] = {
          provider: itemProvider,
          model: itemModel,
          reasoningEffort: resolveWorkerEffort(itemCli, itemModel, draft.reasoningEffort),
          ...(normalizeServiceTier(itemProvider, draft.serviceTier)
            ? { serviceTier: normalizeServiceTier(itemProvider, draft.serviceTier) }
            : {})
        }
      }
      return next
    })
    // Reconcile unresolved models only when the CLI list changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerProfiles, workerClis, syncedProfile, syncedClis])

  const cliFor = (id: WorkerProfileSelection['provider']): WorkerCli | undefined =>
    clis.find(item => item.provider === id)

  const modelOptions = useMemo(() => {
    const raw = buildWorkerModelOptions(cliFor(provider), model)
    return raw.length > 0 ? raw : [{ value: 'inherit', label: t('settings.workerModelInherit') }]
  }, [clis, provider, model, t])

  const effortChoices = useMemo(
    () => resolveEffortChoices(cliFor(provider), model),
    [clis, provider, model]
  )

  const handleProviderChange = (next: WorkerCliId) => {
    if (next === provider) return
    setProvider(next)
    setServiceTier(undefined)
    const nextCli = cliFor(next)
    const nextModel = firstModel(nextCli) ?? 'inherit'
    setModel(nextModel)
    setEffort(resolveEffortChoices(nextCli, nextModel).defaultEffort)
  }

  const handleModelChange = (next: string) => {
    setModel(next)
    const choices = resolveEffortChoices(cliFor(provider), next)
    if (!choices.options.some(option => option.value === effort)) {
      setEffort(choices.defaultEffort)
    }
  }

  const setRole = (role: WorkerRoleKey, selection: WorkerProfileSelection | null) => {
    setRoleDrafts(prev => {
      const next = { ...prev }
      if (selection) next[role] = selection
      else delete next[role]
      return next
    })
  }

  const handleRoleProviderChange = (role: WorkerRoleKey, value: string) => {
    if (value === 'inherit') {
      setRole(role, null)
      return
    }
    const nextProvider = value as WorkerCliId
    const nextCli = cliFor(nextProvider)
    const nextModel = firstModel(nextCli) ?? 'inherit'
    const choices = resolveEffortChoices(nextCli, nextModel)
    const previous = roleDrafts[role]?.reasoningEffort
    setRole(role, {
      provider: nextProvider,
      model: nextModel,
      reasoningEffort: previous && choices.options.some(option => option.value === previous)
        ? previous
        : choices.defaultEffort
    })
  }

  const save = async () => {
    if (!profileReady) return
    const loadedClis = workerClis ?? fallbackClis()
    const providerId = normalizeDesktopProvider(provider, workerClis)
    const defaultCli = loadedClis.find(item => item.provider === providerId)
    const defaultModel = resolveWorkerModel(defaultCli, model)
    if (!defaultModel.resolved) {
      showToast(t('settings.workerProfileModelUnavailable'), 'waiting')
      return
    }
    const roleChanges: Partial<Record<WorkerRoleKey, WorkerProfileSelection | null>> = {}
    for (const role of workerRoleKeys) {
      const draft = roleDrafts[role]
      if (!draft) {
        if (workerProfiles?.roleOverrides?.[role]) roleChanges[role] = null
        continue
      }
      const roleProvider = normalizeDesktopProvider(draft.provider, workerClis)
      const roleCli = loadedClis.find(item => item.provider === roleProvider)
      const roleModel = resolveWorkerModel(roleCli, draft.model)
      if (!roleModel.resolved) {
        showToast(t('settings.workerProfileModelUnavailable'), 'waiting')
        return
      }
      const normalizedTier = normalizeServiceTier(roleProvider, draft.serviceTier)
      roleChanges[role] = {
        provider: roleProvider,
        model: roleModel.model,
        reasoningEffort: resolveWorkerEffort(roleCli, roleModel.model, draft.reasoningEffort),
        ...(normalizedTier ? { serviceTier: normalizedTier } : {})
      }
    }
    try {
      await saveWorkerProfiles(buildGlobalWorkerProfilePatch(
        {
          provider: providerId,
          model: defaultModel.model,
          reasoningEffort: resolveWorkerEffort(defaultCli, defaultModel.model, effort),
          serviceTier: normalizeServiceTier(providerId, serviceTier)
        },
        roleChanges
      ))
      showToast(t('settings.workerProfileSaved'))
    } catch {
      showToast(t('settings.workerProfileFailed'), 'waiting')
    }
  }

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-[length:var(--fs-base)] text-[var(--text-primary)]">
          {t('settings.workerDefaultsTitle')}
        </h3>
        <button type="button" className={primaryButton} disabled={workerProfileBusy || !profileReady}
          onClick={() => void save()}>
          {workerProfileBusy ? t('settings.workerProfileSaving') : t('settings.workerProfileSave')}
        </button>
      </div>

      {workerProfilesError && (
        <p role="alert" className="text-[length:var(--fs-xs)] text-red-500">
          {t('settings.workerProfileLoadFailed')}
        </p>
      )}

      <div className="grid grid-cols-1 gap-2">
        <label className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
          <span>{t('settings.workerDefaultCli')}</span>
          <select className={selectClass} value={provider}
            onChange={event => handleProviderChange(event.target.value as WorkerCliId)}>
            {workerProviders.map(id => (
              <option key={id} value={id}>{cliFor(id)?.label ?? id}</option>
            ))}
          </select>
        </label>
        <label className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
          <span>{t('settings.workerModel')}</span>
          <select className={selectClass} value={model}
            onChange={event => handleModelChange(event.target.value)}>
            {modelOptions.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
          <span>{t('settings.workerReasoning')}</span>
          <select className={selectClass} value={effort}
            onChange={event => setEffort(event.target.value as ReasoningEffort)}>
            {effortChoices.options.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        {supportsServiceTier(provider) && (
          <label className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)]">
            <span>{t('settings.workerServiceTier')}</span>
            <select className={selectClass} value={serviceTier ?? ''}
              onChange={event => setServiceTier(
                event.target.value ? event.target.value as CodexServiceTier : undefined
              )}>
              <option value="">{t('settings.serviceTier.default')}</option>
              {CODEX_SERVICE_TIER_VALUES.map(tier => (
                <option key={tier} value={tier}>{t(`settings.serviceTier.${tier}`)}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
        <h4 className="font-medium text-[length:var(--fs-sm)] text-[var(--text-primary)]">
          {t('settings.workerRolesTitle')}
        </h4>
        {workerRoleKeys.map(role => {
          const draft = roleDrafts[role]
          const roleCli = draft ? cliFor(normalizeDesktopProvider(draft.provider, clis)) : undefined
          const roleModels = draft ? buildWorkerModelOptions(roleCli, draft.model) : []
          const roleEfforts = draft ? resolveEffortChoices(roleCli, draft.model) : undefined
          const roleModelOptions = roleModels.length > 0
            ? roleModels
            : [{ value: 'inherit', label: t('settings.workerModelInherit') }]
          return (
            <div key={role} className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="w-[72px] shrink-0 text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)]">
                  {t(`settings.workerRole.${role}`)}
                </span>
                <select className={selectClass} value={draft?.provider ?? 'inherit'}
                  onChange={event => handleRoleProviderChange(role, event.target.value)}>
                  <option value="inherit">{t('settings.workerRoleInherit')}</option>
                  {workerProviders.map(id => (
                    <option key={id} value={id}>{cliFor(id)?.label ?? id}</option>
                  ))}
                </select>
              </div>
              {draft && (
                <div className="grid grid-cols-2 gap-1.5 pl-[80px]">
                  <select className={selectClass} value={draft.model}
                    onChange={event => {
                      const nextModel = event.target.value
                      const choices = resolveEffortChoices(roleCli, nextModel)
                      setRole(role, {
                        ...draft,
                        model: nextModel,
                        reasoningEffort: choices.options.some(option => option.value === draft.reasoningEffort)
                          ? draft.reasoningEffort
                          : choices.defaultEffort
                      })
                    }}>
                    {roleModelOptions.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  <select className={selectClass} value={draft.reasoningEffort}
                    onChange={event => setRole(role, {
                      ...draft,
                      reasoningEffort: event.target.value as ReasoningEffort
                    })}>
                    {(roleEfforts?.options ?? []).map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                  {supportsServiceTier(draft.provider) && (
                    <select className={`${selectClass} col-span-2`} value={draft.serviceTier ?? ''}
                      onChange={event => setRole(role, {
                        ...draft,
                        serviceTier: event.target.value
                          ? event.target.value as CodexServiceTier
                          : undefined
                      })}>
                      <option value="">{t('settings.serviceTier.default')}</option>
                      {CODEX_SERVICE_TIER_VALUES.map(tier => (
                        <option key={tier} value={tier}>{t(`settings.serviceTier.${tier}`)}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
