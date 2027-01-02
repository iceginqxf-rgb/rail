import { useEffect, useMemo, useRef, useState } from 'react';
import { positionMenu } from './positionMenu';
import type {
  DelegationMode,
  ReasoningEffort,
  UiLanguagePreference,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRole,
  WorkstreamSnapshot,
} from '../types';
import {
  LOCALE_NATIVE_LABELS,
  SUPPORTED_LOCALES,
  resolveLocale,
  useI18n,
  type MessageKey,
} from '../i18n';
import {
  bestAvailableCli, buildModelOptions, firstModel, resolveEffortChoices,
  supportsServiceTier,
} from '../utils/cli-models';
import { MODES, resolvePendingMode } from '../utils/delegation-mode';
import { WORKER_ROLES } from '../utils/worker-roles';
import { SelectMenu, ServiceTierMenu } from './Controls';
import { AgentBrandIcon, IconChevronDown, IconRefresh } from './Icons';
import { KnownProjectList } from './KnownProjectList';
import { RoleChip } from './WorkerIdentity';
import { ModeBreakdown } from './ModeBreakdown';
import { ModeConfirmDialog } from './ModeConfirmDialog';

interface SettingsTabProps {
  snapshot: WorkstreamSnapshot;
  hostLocale: string;
  uiLanguage: UiLanguagePreference;
  onChangeLanguage: (next: UiLanguagePreference) => void;
  delegationMode: DelegationMode;
  onChangeDelegationMode: (mode: DelegationMode) => void;
  onSaveProfile: (profile: WorkerProfileSelection, roles: RoleDrafts) => void;
  onRefreshClis: (opts?: { silent?: boolean }) => void;
  onRefreshCliStatus: () => void;
  onInstallCli: (provider: WorkerProvider) => void;
  onDisconnectProject?: () => void;
  onSelectKnownProject?: (workspaceRoot: string) => void;
  saving?: boolean;
}

type OverridableRole = Exclude<WorkerRole, 'default'>;
type RoleDrafts = Partial<Record<OverridableRole, WorkerProfileSelection>>;

function ModeSelector({
  value,
  onChange,
}: {
  value: DelegationMode;
  onChange: (mode: DelegationMode) => void;
}) {
  const { t } = useI18n();
  const [pinned, setPinned] = useState<DelegationMode | null>(null);
  const [preview, setPreview] = useState<DelegationMode | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const openMode = preview ?? pinned;
  const openInfo = MODES.find((m) => m.mode === openMode);
  const [requested, setRequested] = useState<DelegationMode | null>(null);
  const pending = resolvePendingMode(value, requested);

  // Forget a request the snapshot has already satisfied, so a later external
  // mode change cannot bring the dialog back.
  useEffect(() => {
    if (requested === value) setRequested(null);
  }, [requested, value]);

  const close = () => {
    setPinned(null);
    setPreview(null);
  };

  useEffect(() => {
    if (!openMode) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMode]);

  return (
    <div className="ws-mode-wrap" ref={wrapRef}>
      <div className="ws-card ws-mode-seg" role="group" aria-label={t('settings.mode.title')}>
        {MODES.map(({ mode, labelKey }) => (
          <div key={mode} className={`ws-mode-option${value === mode ? ' active' : ''}`}>
            <button
              type="button"
              className="ws-mode-select"
              aria-pressed={value === mode}
              title={t(labelKey)}
              onClick={() => {
                close();
                setRequested(resolvePendingMode(value, mode));
              }}
            >
              {t(labelKey)}
            </button>
            <button
              type="button"
              className="ws-mode-help-btn"
              aria-label={t('settings.mode.helpAria', { mode: t(labelKey) })}
              aria-expanded={openMode === mode}
              aria-describedby={openMode === mode ? 'ws-mode-popover' : undefined}
              onClick={(e) => {
                e.stopPropagation();
                setPreview(null);
                setPinned(pinned === mode ? null : mode);
              }}
              onMouseEnter={() => setPreview(mode)}
              onMouseLeave={() => setPreview(null)}
              onFocus={(e) => {
                if (e.currentTarget.matches(':focus-visible')) setPreview(mode);
              }}
              onBlur={() => setPreview(null)}
            >
              ?
            </button>
          </div>
        ))}
      </div>
      {openInfo && (
        <div ref={(menu) => positionMenu(menu, close)} className="ws-mode-popover" id="ws-mode-popover" role="tooltip">
          <div className="ws-mode-popover-title">{t(openInfo.labelKey)}</div>
          <ModeBreakdown mode={openInfo.mode} />
        </div>
      )}
      {pending && (
        <ModeConfirmDialog
          mode={pending}
          onConfirm={() => {
            setRequested(null);
            onChange(pending);
          }}
          onCancel={() => setRequested(null)}
        />
      )}
    </div>
  );
}

export function SettingsTab({
  snapshot,
  hostLocale,
  uiLanguage,
  onChangeLanguage,
  delegationMode,
  onChangeDelegationMode,
  onSaveProfile,
  onRefreshClis,
  onRefreshCliStatus,
  onInstallCli,
  onDisconnectProject,
  onSelectKnownProject,
  saving,
}: SettingsTabProps) {
  const { t } = useI18n();
  const [provider, setProvider] = useState<WorkerProvider>(snapshot.profiles.defaultProfile.provider);
  const [model, setModel] = useState<string>(snapshot.profiles.defaultProfile.model);
  const [effort, setEffort] = useState<ReasoningEffort>(
    snapshot.profiles.defaultProfile.reasoningEffort
  );
  const [serviceTier, setServiceTier] = useState(snapshot.profiles.defaultProfile.serviceTier);
  const cliScanRef = useRef(false);
  const savedRoles = JSON.stringify(snapshot.profiles.roleOverrides ?? {});
  const [roleDrafts, setRoleDrafts] = useState<RoleDrafts>(() => JSON.parse(savedRoles));
  const [rolesOpen, setRolesOpen] = useState(false);
  const configuredRoleCount = WORKER_ROLES.filter((role) => snapshot.profiles.roleOverrides?.[role]).length;

  // Keyed on the serialized value so the 3s snapshot poll does not discard
  // unsaved edits.
  useEffect(() => {
    setRoleDrafts(JSON.parse(savedRoles));
  }, [savedRoles]);

  // Keep the worker form in sync when the server auto-selects a different
  // available profile (e.g. saved CLI missing -> pickBestAvailableProfile).
  useEffect(() => {
    const dp = snapshot.profiles.defaultProfile;
    setProvider(dp.provider);
    setModel(dp.model);
    setEffort(dp.reasoningEffort);
    setServiceTier(dp.serviceTier);
  }, [
    snapshot.profiles.defaultProfile.provider,
    snapshot.profiles.defaultProfile.model,
    snapshot.profiles.defaultProfile.reasoningEffort,
    snapshot.profiles.defaultProfile.serviceTier,
  ]);

  const hasWorkspace = Boolean(snapshot.state.workspaceRoot);
  const initialized = snapshot.state.initialized === true && hasWorkspace;
  const editable = initialized && !snapshot.requiresProjectConfirmation;

  // Silently refresh CLI detection once when the Settings tab mounts so
  // versions / install states are fresh without a manual click.
  useEffect(() => {
    if (cliScanRef.current) return;
    cliScanRef.current = true;
    onRefreshClis({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedCli = snapshot.detectedClis.find((c) => c.provider === provider);

  const cliOptions = useMemo(
    () =>
      snapshot.detectedClis.map((cli) => ({
        value: cli.provider,
        label: cli.label,
        icon: <AgentBrandIcon provider={cli.provider} size={15} />,
        badge: cli.available
          ? cli.native
            ? t('settings.badge.builtin')
            : t('settings.badge.ready')
          : t('settings.badge.missing'),
      })),
    [snapshot.detectedClis, t]
  );

  const modelOptions = useMemo(
    () => buildModelOptions(selectedCli, model),
    [selectedCli, model]
  );

  // Per-model reasoning effort ladder for the default profile form. The
  // choices follow the selected CLI + model and the current value snaps back
  // to the model's default when it is not supported.
  const effortChoices = useMemo(
    () => resolveEffortChoices(selectedCli, model),
    [selectedCli, model]
  );
  useEffect(() => {
    if (!effortChoices.options.some((o) => o.value === effort)) {
      setEffort(effortChoices.defaultEffort as ReasoningEffort);
    }
  }, [effortChoices, effort]);

  const handleProviderChange = (next: WorkerProvider) => {
    if (provider === next) return;
    setProvider(next);
    setServiceTier(undefined);
    const nextCli = snapshot.detectedClis.find((c) => c.provider === next);
    const nextModel = firstModel(nextCli);
    if (nextModel) {
      setModel(nextModel);
      setEffort(resolveEffortChoices(nextCli, nextModel).defaultEffort as ReasoningEffort);
    }
  };

  const handleModelChange = (next: string) => {
    setModel(next);
    const choices = resolveEffortChoices(selectedCli, next);
    if (!choices.options.some((o) => o.value === effort)) {
      setEffort(choices.defaultEffort as ReasoningEffort);
    }
  };

  const setRoleDraft = (role: OverridableRole, selection: WorkerProfileSelection | null) => {
    setRoleDrafts((prev) => {
      const next = { ...prev };
      if (selection) next[role] = selection;
      else delete next[role];
      return next;
    });
  };

  const handleRoleProviderChange = (role: OverridableRole, next: string) => {
    if (next === 'inherit') {
      setRoleDraft(role, null);
      return;
    }
    if (roleDrafts[role]?.provider === next) return;
    const info = snapshot.detectedClis.find((c) => c.provider === next);
    const nextModel = firstModel(info) ?? 'inherit';
    const choices = resolveEffortChoices(info, nextModel);
    const prev = roleDrafts[role]?.reasoningEffort ?? effort;
    setRoleDraft(role, {
      provider: next as WorkerProvider,
      model: nextModel,
      reasoningEffort: choices.options.some((o) => o.value === prev)
        ? prev
        : (choices.defaultEffort as ReasoningEffort),
    });
  };

  const handleSave = () => onSaveProfile({ provider, model, reasoningEffort: effort, serviceTier }, roleDrafts);

  const missingCli = selectedCli && !selectedCli.available ? selectedCli : null;
  const fallbackCli = missingCli
    ? bestAvailableCli(snapshot.detectedClis)
    : null;

  const workspaceRoot = snapshot.state.workspaceRoot || '';
  const projectStatus = !workspaceRoot ? 'none' : initialized ? 'active' : 'uninitialized';
  const statusBadge =
    projectStatus === 'active' ? 'ok' : projectStatus === 'uninitialized' ? 'warn' : '';
  const statusLabelKey: MessageKey =
    projectStatus === 'active' ? 'settings.status.active' : projectStatus === 'uninitialized' ? 'settings.status.uninitialized' : 'settings.status.none';

  return (
    <div>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.project')}</span>
        </div>
        <div className="ws-card">
          <div className="ws-card-head">
            <div className="ws-card-title">
              {snapshot.state.title || 'Workstream'}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span className={`ws-badge ${statusBadge}`}>{t(statusLabelKey)}</span>
              {workspaceRoot && onDisconnectProject && (
                <button
                  type="button"
                  className="ws-btn ws-btn-sm"
                  title={t('settings.disconnectHint')}
                  onClick={() => onDisconnectProject()}
                >
                  {t('settings.disconnect')}
                </button>
              )}
            </div>
          </div>
          <div className="ws-mono ws-card-path">
            {workspaceRoot ||
              t(snapshot.workspaceBlockedReason ? 'app.nonProjectTitle' : 'settings.waitingContext')}
          </div>
          {snapshot.requiresProjectConfirmation && onSelectKnownProject && (
            <button type="button" className="ws-btn" onClick={() => onSelectKnownProject(workspaceRoot)}>
              {t('app.connectTitle')}
            </button>
          )}
          {!workspaceRoot &&
            onSelectKnownProject &&
            (snapshot.knownProjects?.length ?? 0) > 0 && (
              <div style={{ marginTop: 10 }}>
                <KnownProjectList
                  title={t('app.knownProjects')}
                  projects={snapshot.knownProjects ?? []}
                  onSelect={onSelectKnownProject}
                />
              </div>
            )}
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.appearance')}</span>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">{t('settings.language')}</label>
            <SelectMenu
              value={uiLanguage}
              options={[
                {
                  value: 'auto',
                  label: t('settings.languageAuto', {
                    locale: LOCALE_NATIVE_LABELS[resolveLocale(hostLocale)],
                  }),
                  sublabel: hostLocale,
                },
                ...SUPPORTED_LOCALES.map((loc) => ({
                  value: loc,
                  label: LOCALE_NATIVE_LABELS[loc],
                  sublabel: loc,
                })),
              ]}
              onChange={(val) => onChangeLanguage(val as UiLanguagePreference)}
            />
          </div>
          <div className="ws-field-help">
            {t('settings.languageHint')}
          </div>
        </div>
      </div>

      {!initialized && <div className="ws-description">{t('settings.initFirst')}</div>}
      <fieldset disabled={!editable} style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>
      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.mode.title')}</span>
        </div>
        <ModeSelector value={delegationMode} onChange={onChangeDelegationMode} />
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.defaultWorker')}</span>
        </div>
        <div className="ws-card">
          <div className="ws-field">
            <label className="ws-label">{t('settings.cli')}</label>
            <SelectMenu
              value={provider}
              options={cliOptions}
              onChange={(val) => handleProviderChange(val as WorkerProvider)}
            />
          </div>

          {missingCli && (
            <div className="ws-inline-callout">
              <span className="ws-inline-callout-text">
                {t('settings.cliMissing', { cli: missingCli.label })}
              </span>
              <span className="ws-inline-callout-actions">
                {missingCli.installCommand && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => onInstallCli(missingCli.provider)}
                  >
                    {t('settings.installNamed', { cli: missingCli.label })}
                  </button>
                )}
                {fallbackCli && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-sm"
                    onClick={() => handleProviderChange(fallbackCli.provider)}
                  >
                    {t('settings.switchTo', { cli: fallbackCli.label })}
                  </button>
                )}
              </span>
            </div>
          )}

          <div className="ws-grid-2">
            <div className="ws-field">
              <label className="ws-label">{t('settings.model')}</label>
              <SelectMenu
                searchable
                value={model}
                options={modelOptions}
                menuWidth={268}
                onChange={handleModelChange}
              />
            </div>

            <div className="ws-field">
              <label className="ws-label">{t('settings.effort')}</label>
              <SelectMenu
                align="right"
                value={effort}
                options={effortChoices.options}
                onChange={(val) => setEffort(val as ReasoningEffort)}
              />
            </div>
          </div>

          {supportsServiceTier(provider) && (
            <div className="ws-field">
              <label className="ws-label">{t('settings.serviceTier')}</label>
              <ServiceTierMenu value={serviceTier} onChange={setServiceTier} />
            </div>
          )}

          <button
            type="button"
            className="ws-roles-toggle"
            aria-expanded={rolesOpen}
            onClick={() => setRolesOpen((prev) => !prev)}
          >
            <span className="ws-roles-toggle-label">{t('settings.roles.title')}</span>
            {configuredRoleCount > 0 && (
              <span className="ws-badge">
                {t('settings.roles.configured', { count: configuredRoleCount })}
              </span>
            )}
            <span className="ws-roles-chevron">
              <IconChevronDown />
            </span>
          </button>

          {rolesOpen && (
            <div className="ws-roles-body">
              {WORKER_ROLES.map((role) => {
                const draft = roleDrafts[role];
                return (
                  <div key={role} className="ws-role-card">
                    <div className="ws-role-head">
                      <RoleChip role={role} />
                      <SelectMenu
                        compact
                        align="right"
                        menuWidth={200}
                        value={draft?.provider ?? 'inherit'}
                        options={[
                          { value: 'inherit', label: t('settings.roles.inherit') },
                          ...cliOptions,
                        ]}
                        onChange={(val) => handleRoleProviderChange(role, val)}
                      />
                    </div>
                    {draft && (
                      <div className="ws-role-detail">
                        <SelectMenu
                          compact
                          searchable
                          menuWidth={250}
                          value={draft.model}
                          options={buildModelOptions(
                            snapshot.detectedClis.find((c) => c.provider === draft.provider),
                            draft.model
                          )}
                          onChange={(val) => {
                            const cli = snapshot.detectedClis.find((c) => c.provider === draft.provider);
                            const choices = resolveEffortChoices(cli, val);
                            setRoleDraft(role, {
                              ...draft,
                              model: val,
                              reasoningEffort: choices.options.some((o) => o.value === draft.reasoningEffort)
                                ? draft.reasoningEffort
                                : (choices.defaultEffort as ReasoningEffort),
                            });
                          }}
                        />
                        <SelectMenu
                          compact
                          align="right"
                          menuWidth={120}
                          value={draft.reasoningEffort}
                          options={
                            resolveEffortChoices(
                              snapshot.detectedClis.find((c) => c.provider === draft.provider),
                              draft.model
                            ).options
                          }
                          onChange={(val) =>
                            setRoleDraft(role, {
                              ...draft,
                              reasoningEffort: val as ReasoningEffort,
                            })
                          }
                        />
                        {supportsServiceTier(draft.provider) && (
                          <ServiceTierMenu
                            compact
                            value={draft.serviceTier}
                            onChange={(tier) => setRoleDraft(role, { ...draft, serviceTier: tier })}
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
            <button
              className="ws-btn primary"
              disabled={saving}
              onClick={handleSave}
            >
              {saving ? t('settings.saving') : t('settings.save')}
            </button>
          </div>
        </div>
      </div>

      <div className="ws-section">
        <div className="ws-section-title">
          <span>{t('settings.localClis')}</span>
        </div>
        <div className="ws-card" style={{ padding: '4px 10px' }}>
          {snapshot.detectedClis.map((cli, idx) => {
            const installing = cli.installState === 'installing';
            const errored = cli.installState === 'error';
            const hasInstallCommand = Boolean(cli.installCommand);
            const unauthenticated =
              cli.available &&
              !cli.native &&
              cli.authStatus === 'unauthenticated';
            return (
              <div
                key={cli.provider}
                className="ws-cli-row"
                style={{
                  borderBottom:
                    idx === snapshot.detectedClis.length - 1
                      ? 'none'
                      : '1px solid var(--border-subtle)',
                }}
              >
                <div className="ws-cli-main">
                  <span className="ws-cli-line">
                    <AgentBrandIcon provider={cli.provider} size={15} />
                    <span style={{ fontWeight: 500 }}>{cli.label}</span>
                    {cli.version && (
                      <span className="ws-cli-version" title={cli.path || undefined}>
                        v{cli.version}
                      </span>
                    )}
                    {!cli.available && cli.path && (
                      <span className="ws-cli-version" title={cli.path}>
                        {cli.path}
                      </span>
                    )}
                  </span>
                  {cli.installMessage && (
                    <span
                      className={`ws-cli-msg${errored ? ' error' : ''}`}
                      title={cli.installMessage}
                    >
                      {cli.installMessage}
                      {errored && cli.installCommand && (
                        <button
                          type="button"
                          className="ws-cli-copy"
                          onClick={() => {
                            void navigator.clipboard?.writeText(cli.installCommand || '').catch(() => {});
                          }}
                          title={t('settings.copyCmdTitle')}
                        >
                          {t('settings.copyCmd')}
                        </button>
                      )}
                    </span>
                  )}
                  {unauthenticated && cli.loginCommand && (
                    <span className="ws-cli-msg warn">
                      {t('settings.auth.loginHint', { cmd: cli.loginCommand })}
                      <button
                        type="button"
                        className="ws-cli-copy"
                        onClick={() => {
                          void navigator.clipboard?.writeText(cli.loginCommand || '').catch(() => {});
                        }}
                        title={t('settings.copyLoginCmdTitle')}
                      >
                        {t('settings.copyCmd')}
                      </button>
                    </span>
                  )}
                  {!unauthenticated && cli.available && cli.authDetail && (
                    <span className="ws-cli-msg" title={cli.authDetail}>
                      {cli.authDetail}
                    </span>
                  )}
                </div>
                <div className="ws-cli-actions">
                  {!cli.available && installing ? (
                    <button type="button" className="ws-cli-install-btn" disabled>
                      <IconRefresh spin />
                      <span>{t('settings.installing')}</span>
                    </button>
                  ) : !cli.available && hasInstallCommand ? (
                    <button
                      type="button"
                      className="ws-cli-install-btn"
                      onClick={() => onInstallCli(cli.provider)}
                      title={cli.docsUrl || cli.installCommand || undefined}
                    >
                      {errored ? t('settings.retry') : t('settings.install')}
                    </button>
                  ) : !cli.available ? (
                    <span className="ws-badge warn">{t('settings.badge.missing')}</span>
                  ) : unauthenticated ? (
                    <>
                      <span className="ws-badge warn">{t('settings.badge.unauthenticated')}</span>
                      <button
                        type="button"
                        className="ws-cli-install-btn"
                        onClick={() => onRefreshCliStatus()}
                        title={t('settings.auth.recheckHint')}
                      >
                        <IconRefresh />
                        <span>{t('settings.auth.recheck')}</span>
                      </button>
                    </>
                  ) : cli.native ? (
                    <span className="ws-badge ok">{t('settings.badge.builtin')}</span>
                  ) : (
                    <span className="ws-badge ok">{t('settings.badge.ready')}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      </fieldset>
    </div>
  );
}
