import { LOCALE_NATIVE_LABELS, SUPPORTED_LOCALES, formatTimeShort, resolveLocale, type UiLanguagePreference } from '../../../ui/i18n/translate';
import type { DelegationMode, DetectedCliInfo, ReasoningEffort, WorkerProfileSelection, WorkerProvider } from '../../../ui/types';
import {
  bestAvailableCli, buildModelOptions, firstModel, resolveEffortChoices,
  selectedServiceTier, serviceTierOptions, supportsServiceTier,
} from '../../../ui/utils/cli-models';
import { MODES, resolvePendingMode } from '../../../ui/utils/delegation-mode';
import { WORKER_ROLES, workerRoleLabelKey } from '../../../ui/utils/worker-roles';
import { brandSvg } from './icons';
import type { OverridableRole, RoleDrafts } from './sidebar';
import {
  FILL, SIZE, SPACE, badge, button, buttonWhen, callout, caption, card, chevron, column, confirmation, dim, fixed, flatButton, flexible, floatingToggle, framed, hairline, hung, inset,
  isDesktop, isNarrow, listRow, picture, pillButton, ph, px, py, roleBadge, row, sectionTitle, segmented, select, setting, soft, spacer, text, textButton,
  type Node, type Option, type Tone, type View,
} from './kit';

/** On the desktop app the name stands at the left and the picker at the right edge. Elsewhere the picker draws both. */
function pickSetting(v: View, label: string, ...[key, value, options, pick]: [string, string, Parameters<typeof select>[3], (value: string) => void]): Node {
  return isDesktop(v) ? line(v, label, select(v, key, value, options, pick, undefined, { right: true, bare: true })) : select(v, key, value, options, pick, label);
}

/** A setting as one row of a frame. */
const line = (v: View, label: string, control: Node): Node => setting(v, label, control, LINE_LOOK);
const LINE_LOOK = { height: SIZE.line, paddingLeft: SPACE.card, paddingRight: px(6) };

/** What stands in a frame between its rows. */
const block = (v: View, children: Parameters<typeof column>[1], props: Record<string, unknown> = {}): Node =>
  column(v, children, { paddingX: SPACE.card, paddingY: py(10), rowGap: SPACE.blocks, ...props });

const note = (v: View, value: string, props: Record<string, unknown> = {}) => (isDesktop(v) ? caption : dim)(v, value, props);

export function knownProjects(v: View): Node | null {
  const { sb } = v;
  const projects = sb.snapshot.knownProjects ?? [];
  if (projects.length === 0) return null;
  return column(v, [
    sectionTitle(v, sb.t('app.knownProjects')),
    ...projects.map((p) => listRow(v, `known:${p.workspaceRoot}`, p.title, {
      title: flexible(v, p.title, isDesktop(v) ? { size: 'footnote', weight: 'medium' } : {}),
      under: note(v, p.workspaceRoot, { mono: true, wrap: 'truncate-start' }),
      act: () => sb.run(sb.bind(p.workspaceRoot)),
    })),
  ]);
}

function project(v: View): Node {
  const { sb } = v;
  const { snapshot, t } = sb;
  const { workspaceRoot, initialized, title } = snapshot.state;
  const [label, tone]: [string, Tone | undefined] = !workspaceRoot ? [t('settings.status.none'), undefined]
    : initialized ? [t('settings.status.active'), 'success'] : [t('settings.status.uninitialized'), 'warning'];
  const name = title || 'Workstream';
  const where = workspaceRoot || t(snapshot.workspaceBlockedReason ? 'app.nonProjectTitle' : 'settings.waitingContext');
  const disconnect = workspaceRoot && button(v, 'disconnect', t('settings.disconnect'), () => sb.disconnect());
  return card(v, [
    ...(isDesktop(v) ? [row(v, [
      column(v, [
        text(v, name, { size: 'caption', weight: 'semibold', wrap: 'truncate-end' }), caption(v, where, { wrap: 'truncate-start' }),
      ], { flexGrow: 1, flexShrink: 1, minWidth: 0, rowGap: py(2) }),
      badge(v, label, tone), disconnect,
    ], { columnGap: SPACE.gap })] : [
      row(v, [flexible(v, name, { weight: 'semibold' }), badge(v, label, tone), disconnect]),
      note(v, where, { mono: true }),
    ]),
    snapshot.requiresProjectConfirmation && workspaceRoot &&
      button(v, 'confirm-project', t('app.connectTitle'), () => sb.run(sb.bind(workspaceRoot))),
    !workspaceRoot && button(v, 'connect-project', t('app.connect'), () => sb.run(sb.connect())),
    !workspaceRoot && knownProjects(v),
  ]);
}

function language(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const picker = pickSetting(v, t('settings.language'), 'language', sb.languagePreference, [
    { value: 'auto', label: t('settings.languageAuto', { locale: LOCALE_NATIVE_LABELS[resolveLocale(sb.systemLocale)] }) },
    ...SUPPORTED_LOCALES.map((value) => ({ value, label: LOCALE_NATIVE_LABELS[value] })),
  ], (value) => sb.run(sb.changeLanguage(value as UiLanguagePreference)));
  const hint = note(v, t('settings.languageHint'));
  return isDesktop(v) ? column(v, [framed(v, [picker]), inset(v, hint)], { rowGap: SPACE.tight }) : card(v, [picker, hint]);
}

function modeBreakdown(v: View, mode: DelegationMode): Node {
  const { t } = v.sb;
  const info = MODES.find((m) => m.mode === mode)!;
  const nameOf = (role: (typeof info.stages)[number]['roles'][number]) => t(role === 'orchestrator' ? 'settings.roles.orchestrator' : workerRoleLabelKey(role));
  // As `.ws-mode-breakdown`: a line over each stage, and who does it at the right edge.
  if (isDesktop(v)) {
    return column(v, [
      text(v, t(info.summaryKey), { size: 'caption', weight: 'medium' }),
      ...info.stages.map((stage) => column(v, [
        hairline(v),
        row(v, [flexible(v, t(stage.labelKey), { size: 'caption', weight: 'semibold' }), ...stage.roles.map((role) => roleBadge(v, nameOf(role), role))], {
          columnGap: px(4), height: SIZE.tag, flexShrink: 0,
        }),
        note(v, t(stage.noteKey, { count: info.autoRetries })),
      ], { rowGap: py(4) })),
    ], { rowGap: py(6) });
  }
  return column(v, [
    text(v, t(info.summaryKey), { size: 'footnote' }),
    ...info.stages.map((stage) => column(v, [
      row(v, [
        text(v, t(stage.labelKey), { size: 'footnote', weight: 'semibold' }),
        ...stage.roles.map((role) => badge(v, nameOf(role))),
      ]),
      note(v, t(stage.noteKey, { count: info.autoRetries })),
    ])),
  ], { rowGap: 'xs' });
}

function modes(v: View): Node {
  const { sb } = v;
  const { settings: view, delegationMode: current, t } = sb;
  const pending = resolvePendingMode(current, view.requestedMode);
  const labelOf = (mode: DelegationMode) => t(MODES.find((m) => m.mode === mode)!.labelKey);
  const help = (mode: DelegationMode) => {
    const on = view.modeHelp === mode;
    const act = floatingToggle(v, on, () => { view.modeHelp = mode; });
    if (!isDesktop(v)) return pillButton(v, `mode-help:${mode}`, '?', act, { on });
    return v.el.Box({ flexShrink: 0, children: [flatButton(v, `mode-help:${mode}`, `${labelOf(mode)} ?`, act, [
      // A press is one line high at least, so the disc sits in a box of that height.
      row(v, [fixed(v, '?', { weight: 'medium', dimColor: !on })], {
        borderStyle: 'round', borderColor: on ? '#8b8f9acc' : '#8b8f9a66', padding: 0, height: ph(18), width: px(18), justifyContent: 'center',
      }),
    ], { height: 1 })] });
  };
  const picker = segmented(v, MODES.map(({ mode }) => ({
      key: `mode:${mode}`,
      label: labelOf(mode),
      on: mode === current,
      act: floatingToggle(v, isDesktop(v) && pending === mode, () => {
        view.requestedMode = resolvePendingMode(current, mode);
      }),
      after: help(mode),
    })), true);
  const confirm = () => {
    view.requestedMode = null;
    sb.run(sb.changeMode(pending!));
  };
  const cancel = () => {
    view.requestedMode = null;
  };
  const title = pending && t('settings.mode.confirm.title', { mode: labelOf(pending) });
  if (isDesktop(v)) {
    const shown = pending ?? view.modeHelp;
    return hung(v, picker, shown && [column(v, [
      text(v, title || labelOf(shown), { size: 'footnote', weight: 'semibold' }),
      modeBreakdown(v, shown),
      pending && row(v, [
        spacer(v), button(v, 'mode-cancel', t('settings.mode.confirm.cancel'), cancel),
        button(v, 'mode-confirm', t('settings.mode.confirm.ok'), confirm, { variant: 'primary' }),
      ], { columnGap: SPACE.gap, paddingTop: py(4) }),
    ], { paddingX: px(8), paddingY: py(6), rowGap: py(4) })], {});
  }
  return column(v, [
    picker,
    view.modeHelp && card(v, [text(v, labelOf(view.modeHelp), { weight: 'semibold' }), modeBreakdown(v, view.modeHelp)]),
    pending && confirmation(v, 'mode', title || '', [modeBreakdown(v, pending)], confirm, cancel),
  ], { rowGap: 'xs' });
}

function cliOptions(v: View): Option[] {
  const { t, snapshot } = v.sb;
  return snapshot.detectedClis.map((cli) => {
    const state = t(cli.native ? 'settings.badge.builtin' : cli.available ? 'settings.badge.ready' : 'settings.badge.missing');
    return isDesktop(v)
      ? { value: cli.provider as string, label: cli.label, mark: () => picture(v, brandSvg(cli.provider), '', null), state }
      : { value: cli.provider as string, label: `${cli.label} · ${state}` };
  });
}

/** Keeps the effort when the model takes it, and otherwise uses that model's default. */
function withModel(cli: DetectedCliInfo | undefined, profile: WorkerProfileSelection, model: string): WorkerProfileSelection {
  const { options, defaultEffort } = resolveEffortChoices(cli, model);
  const keep = options.some((o) => o.value === profile.reasoningEffort);
  return { ...profile, model, reasoningEffort: keep ? profile.reasoningEffort : (defaultEffort as ReasoningEffort) };
}

function defaultWorker(v: View): Node {
  const { sb } = v;
  const { settings: view, snapshot, t } = sb;
  const saved = snapshot.profiles;
  const cliOf = (provider: string) => snapshot.detectedClis.find((c) => c.provider === provider);
  const offered = snapshot.detectedClis;
  // Without an installed CLI the server names the native subagent, and older settings may name Claude.
  const usable = (profile: WorkerProfileSelection): WorkerProfileSelection => {
    if (offered.length === 0 || offered.some((c) => c.provider === profile.provider)) return profile;
    const instead = bestAvailableCli(offered) ?? offered[0]!;
    return withModel(instead, { ...profile, provider: instead.provider }, firstModel(instead) ?? 'inherit');
  };
  const drawn = usable(view.profile ?? saved.defaultProfile);
  const cli = cliOf(drawn.provider);
  const profile = withModel(cli, drawn, drawn.model);
  const roles: RoleDrafts = view.roles ?? saved.roleOverrides ?? {};
  const missing = cli && !cli.available ? cli : null;
  const fallback = missing ? bestAvailableCli(offered) : null;
  const configured = WORKER_ROLES.filter((role) => saved.roleOverrides?.[role]).length;

  const edit = (next: WorkerProfileSelection) => {
    view.profile = next;
  };
  const editRole = (role: OverridableRole, next: WorkerProfileSelection | undefined) => {
    view.roles = { ...roles, [role]: next };
  };
  const changeProvider = (provider: string) => {
    if (provider === profile.provider) return;
    const next = cliOf(provider);
    const model = firstModel(next) ?? profile.model;
    edit({
      provider: provider as WorkerProvider,
      model,
      reasoningEffort: resolveEffortChoices(next, model).defaultEffort as ReasoningEffort,
    });
  };

  const roleCard = (role: OverridableRole) => {
    const draft = roles[role] && usable(roles[role]);
    const roleCli = draft && cliOf(draft.provider);
    const place = isDesktop(v) ? { right: true, bare: true } : {};
    return column(v, [
      pickSetting(v, t(workerRoleLabelKey(role)), `role:${role}`, draft?.provider ?? 'inherit',
        [{ value: 'inherit', label: t('settings.roles.inherit') }, ...cliOptions(v)],
        (provider) => {
          if (provider === 'inherit') return editRole(role, undefined);
          if (draft?.provider === provider) return;
          const next = cliOf(provider);
          const base = { provider: provider as WorkerProvider, model: '', reasoningEffort: draft?.reasoningEffort ?? profile.reasoningEffort };
          editRole(role, withModel(next, base, firstModel(next) ?? 'inherit'));
        }),
      draft && row(v, [
        select(v, `role-model:${role}`, draft.model, buildModelOptions(roleCli, draft.model),
          (model) => editRole(role, withModel(roleCli, draft, model)), undefined, place),
        select(v, `role-effort:${role}`, draft.reasoningEffort, resolveEffortChoices(roleCli, draft.model).options,
          (effort) => editRole(role, { ...draft, reasoningEffort: effort as ReasoningEffort }), undefined, place),
        supportsServiceTier(draft.provider) && select(v, `role-tier:${role}`, draft.serviceTier ?? 'inherit', serviceTierOptions(t),
          (value) => editRole(role, { ...draft, serviceTier: selectedServiceTier(value) }), undefined, place),
      ], isDesktop(v)
        ? { flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: SPACE.tight, paddingX: px(6), paddingBottom: py(6) }
        : { flexWrap: 'wrap', paddingLeft: 2 }),
    ]);
  };

  const rolesTitle = t('settings.roles.title');
  const configuredBadge = configured > 0 && badge(v, t('settings.roles.configured', { count: configured }));
  const foldRoles = () => {
    view.rolesOpen = !view.rolesOpen;
  };
  const pickers = [
    pickSetting(v, t('settings.model'), 'default-model', profile.model, buildModelOptions(cli, profile.model), (model) => edit(withModel(cli, profile, model))),
    pickSetting(v, t('settings.effort'), 'default-effort', profile.reasoningEffort, resolveEffortChoices(cli, profile.model).options,
      (effort) => edit({ ...profile, reasoningEffort: effort as ReasoningEffort })),
    supportsServiceTier(profile.provider) && pickSetting(v, t('settings.serviceTier'), 'default-tier',
      profile.serviceTier ?? 'inherit', serviceTierOptions(t),
      (value) => edit({ ...profile, serviceTier: selectedServiceTier(value) })),
  ];

  const warning = missing && callout(v, t('settings.cliMissing', { cli: missing.label }), 'warning', [
    missing.installCommand && button(v, 'default-install', t('settings.installNamed', { cli: missing.label }), () => sb.run(sb.installCli(missing.provider))),
    fallback && button(v, 'default-switch', t('settings.switchTo', { cli: fallback.label }), () => changeProvider(fallback.provider)),
  ]);
  const save = buttonWhen(v, !sb.saving, 'save', t(sb.saving ? 'settings.saving' : 'settings.save'),
    () => sb.run(sb.saveProfile(profile, roles)), { variant: 'primary' });
  const provider = pickSetting(v, t('settings.cli'), 'default-cli', profile.provider, cliOptions(v), changeProvider);
  const roleCards = view.rolesOpen ? WORKER_ROLES.map(roleCard) : [];
  if (isDesktop(v)) {
    return framed(v, [
      provider,
      warning && block(v, [warning]),
      ...pickers,
      flatButton(v, 'roles', rolesTitle, foldRoles, [
        flexible(v, rolesTitle, { size: 'caption' }), configuredBadge, chevron(v, !view.rolesOpen),
      ], { ...soft(FILL.none, SPACE.card, SIZE.line), paddingX: SPACE.card, width: '100%', columnGap: SPACE.tight }),
      ...roleCards,
      row(v, [save], { height: ph(40), paddingX: SPACE.card, justifyContent: 'flex-end' }),
    ]);
  }
  return card(v, [
    provider,
    warning,
    row(v, pickers, { flexWrap: 'wrap' }),
    listRow(v, 'roles', rolesTitle, {
      lead: [chevron(v, !view.rolesOpen)], title: flexible(v, rolesTitle), trail: [configuredBadge], act: foldRoles,
    }),
    ...roleCards,
    row(v, [save], { justifyContent: 'flex-end' }),
  ]);
}

function localClis(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const cliRow = (cli: DetectedCliInfo) => {
    const signedOut = cli.available && cli.authStatus === 'unauthenticated';
    const state = !cli.available
      ? cli.installState === 'installing' ? dim(v, t('settings.installing'))
        : cli.installCommand
          ? button(v, `install:${cli.provider}`, t(cli.installState === 'error' ? 'settings.retry' : 'settings.install'), () => sb.run(sb.installCli(cli.provider)))
          : badge(v, t('settings.badge.missing'), 'warning')
      : signedOut ? badge(v, t('settings.badge.unauthenticated'), 'warning')
      : badge(v, t('settings.badge.ready'), 'success');
    const copyable = signedOut ? cli.loginCommand : cli.installState === 'error' ? cli.installCommand : null;
    const about = !signedOut && cli.available && cli.authDetail;
    const flat = isDesktop(v);
    const small = flat ? 'caption' : 'footnote';
    const copy = copyable && textButton(v, `copy:${cli.provider}`, t('settings.copyCmd'), () => sb.run(sb.copy(copyable)), true);
    const recheck = signedOut &&
      textButton(v, `recheck:${cli.provider}`, flat ? t('settings.auth.recheck') : `↻ ${t('settings.auth.recheck')}`, () => sb.run(sb.refreshCliStatus()), true);
    const notes = [
      cli.installMessage && text(v, cli.installMessage, { size: small, ...(cli.installState === 'error' ? { color: 'error' } : { dimColor: true }) }),
      signedOut && cli.loginCommand && text(v, t('settings.auth.loginHint', { cmd: cli.loginCommand }), { size: small, color: 'warning' }),
      !flat && about && note(v, about),
      (copy || recheck) && row(v, [copy, recheck], flat ? { columnGap: SPACE.tight } : {}),
    ];
    const version = cli.version ? `v${cli.version}` : '';
    return column(v, [
      row(v, [
        picture(v, brandSvg(cli.provider), '', null),
        flat ? fixed(v, cli.label, { weight: 'medium', dimColor: false }) : text(v, cli.label),
        flexible(v, flat && about && !isNarrow(v) ? [version, about].filter(Boolean).join(' · ') : version, { dimColor: true, size: small }),
        state,
      ], flat ? { height: SIZE.line, columnGap: SPACE.gap } : {}),
      ...(flat ? [notes.some(Boolean) && column(v, notes, { paddingLeft: px(24), paddingBottom: py(10), rowGap: py(6) })] : notes),
    ], flat ? { paddingX: SPACE.card } : {});
  };
  return framed(v, sb.snapshot.detectedClis.map(cliRow));
}

function taskSource(v: View): Node {
  const { sb } = v;
  const { snapshot, settings: view, t } = sb;
  const { githubProject: gh, taskSource: source, workspaceRoot, initialized } = snapshot.state;
  const bound = gh.enabled && source === 'github_project';
  const busy = snapshot.workers.filter((w) => w.status === 'running' || w.status === 'pending').length;
  const chosen = view.projects?.find((p) => String(p.number) === view.selectedProject);

  if (view.confirming) {
    const action = view.confirming;
    return confirmation(
      v, 'source', t(`settings.taskSource.confirm.${action}Title`, { project: chosen?.title ?? `#${view.selectedProject}` }),
      [
        note(v, `• ${t(`settings.taskSource.confirm.${action}Isolation`)}`),
        note(v, `• ${t(`settings.taskSource.confirm.${action}Sync`)}`),
        busy > 0 && callout(v, t('settings.taskSource.busy', { count: busy }), 'warning'),
      ],
      () => sb.run(sb.switchTaskSource(action)),
      () => {
        view.confirming = null;
      },
      busy === 0
    );
  }

  const projectPicker = (options: Parameters<typeof select>[3], pick: (value: string) => void) => isDesktop(v)
    ? setting(v, t('settings.project'), select(v, 'project', view.selectedProject, options, pick, undefined, { right: true, bare: true }))
    : pickSetting(v, t('settings.project'), 'project', view.selectedProject, options, pick);
  const idle = !view.binding && busy === 0;
  // Bound: the card mirrors the project card — board name over `owner/repo #n`, a hairline, then a
  // status line and the unbind action. The mode name moved to the section title and the mode
  // description below the card, so the card itself stays at two type sizes.
  const body: Array<Node | null | false | undefined | ''> = bound ? [
    // As `project()`: the board name over `owner/repo #n` in one column, the badge at the right edge.
    ...(isDesktop(v) ? [row(v, [
      column(v, [
        text(v, gh.projectTitle || `Project #${gh.projectNumber}`, { size: 'caption', weight: 'semibold', wrap: 'truncate-end' }),
        note(v, `${gh.owner}/${gh.repo} #${gh.projectNumber}`, { wrap: 'truncate-start' }),
      ], { flexGrow: 1, flexShrink: 1, minWidth: 0, rowGap: py(2) }),
      badge(v, t('settings.connected'), 'success'),
    ], { columnGap: SPACE.gap })] : [
      row(v, [
        flexible(v, gh.projectTitle || `Project #${gh.projectNumber}`, { weight: 'semibold' }),
        badge(v, t('settings.connected'), 'success'),
      ]),
      note(v, `${gh.owner}/${gh.repo} #${gh.projectNumber}`),
    ]),
    ...(isDesktop(v) ? [column(v, [hairline(v)], { paddingTop: py(4), paddingBottom: py(2) })] : []),
    gh.lastError && callout(v, gh.lastError, 'error', [
      buttonWhen(v, !view.syncing, 'sync-retry', t(view.syncing ? 'settings.retrying' : 'settings.retry'), () => sb.run(sb.syncGitHub())),
    ]),
    // Desktop: the status keeps its full text and wraps inside its box; the row wraps so a long
    // status or a narrow pane drops the button onto its own line, still at the right edge.
    isDesktop(v) ? row(v, [
      v.el.Box({ flexGrow: 1, flexShrink: 1, minWidth: 0, children: [
        text(v, gh.syncing ? t('settings.syncing')
          : gh.lastSyncedAt ? `${t('settings.autoSync')} · ${t('settings.synced', { time: formatTimeShort(gh.lastSyncedAt, sb.locale.rawLocale) })}`
          : t('settings.autoSyncEnabled'), { size: 'caption', dimColor: true }),
      ] }),
      buttonWhen(v, idle, 'unbind', t(view.binding ? 'settings.taskSource.unbinding' : 'settings.taskSource.unbind'), () => {
        view.confirming = 'unbind';
      }),
    ], { flexWrap: 'wrap', justifyContent: 'flex-end', columnGap: SPACE.tight, rowGap: SPACE.blocks }) : row(v, [
      flexible(v, gh.syncing ? t('settings.syncing')
        : gh.lastSyncedAt ? `${t('settings.autoSync')} · ${t('settings.synced', { time: formatTimeShort(gh.lastSyncedAt, sb.locale.rawLocale) })}`
        : t('settings.autoSyncEnabled'), { dimColor: true, size: 'footnote' }),
      buttonWhen(v, idle, 'unbind', t(view.binding ? 'settings.taskSource.unbinding' : 'settings.taskSource.unbind'), () => {
        view.confirming = 'unbind';
      }),
    ], { flexWrap: 'wrap', justifyContent: 'space-between' }),
  ] : !sb.editable ? [
    note(v, t(workspaceRoot && !initialized ? 'settings.taskSource.initFirst' : 'settings.waitingContext')),
  ] : !view.projects || view.projects.length === 0 ? [
    note(v, t(view.projectsLoading ? 'settings.loadingProjects' : 'settings.noProjects')),
    !view.projectsLoading && button(v, 'projects-reload', t('settings.checkAgain'), () => sb.run(sb.loadProjects())),
  ] : [
    projectPicker(
      view.projects.map((p) => ({ value: String(p.number), label: `${p.title} #${p.number}${p.closed ? ` · ${t('settings.badge.closed')}` : ''}` })),
      (value) => {
        view.selectedProject = value;
      }),
    row(v, [
      buttonWhen(v, idle && Boolean(chosen), 'bind', t(view.binding ? 'settings.binding' : 'settings.bindProject'), () => {
        view.confirming = 'bind';
      }, { variant: 'primary' }),
    ], { justifyContent: 'flex-end' }),
  ];

  return card(v, [
    initialized && busy > 0 && callout(v, t('settings.taskSource.busy', { count: busy }), 'warning'),
    ...body,
  ]);
}

export function drawSettings(v: View): Node {
  const { sb } = v;
  const { t } = sb;
  const section = (title: string, body: Node) => column(v, [sectionTitle(v, title), body], isDesktop(v) ? { rowGap: py(2) } : {});
  return column(v, [
    section(t('settings.project'), project(v)),
    section(t(isDesktop(v) ? 'settings.appearance' : 'settings.language'), language(v)),
    !sb.snapshot.state.initialized && inset(v, note(v, t('settings.initFirst'))),
    sb.editable && section(t('settings.mode.title'), modes(v)),
    sb.editable && section(t('settings.defaultWorker'), defaultWorker(v)),
    section(t('settings.localClis'), localClis(v)),
    taskSourceSection(v),
  ], { rowGap: isDesktop(v) ? py(10) : 1 });
}

function taskSourceSection(v: View): Node {
  const { sb } = v;
  const { snapshot, t } = sb;
  const { githubProject: gh, taskSource: source, initialized } = snapshot.state;
  const bound = gh.enabled && source === 'github_project';
  // The mode is the state of the whole section, so it rides on the title once the workspace is
  // initialized; before that there is no mode to name. The description sits under the card the
  // way the language hint does, because it explains the mode, not the board.
  const title = initialized
    ? `${t('settings.taskSource.title')} · ${t(bound ? 'settings.githubProject' : 'settings.taskSource.native')}`
    : t('settings.taskSource.title');
  const body = taskSource(v);
  const hint = initialized ? note(v, t(bound ? 'settings.taskSource.githubDesc' : 'settings.taskSource.nativeDesc')) : null;
  // The hint sits under the card at the same gap the language hint keeps (SPACE.tight).
  return column(v, [
    sectionTitle(v, title),
    column(v, [body, hint && inset(v, hint)], isDesktop(v) ? { rowGap: SPACE.tight } : {}),
  ], isDesktop(v) ? { rowGap: py(2) } : {});
}
