import {
  resolveEffectiveLocale,
  translate,
  type Translate,
  type UiLanguagePreference,
} from '../../../ui/i18n/translate';
import type {
  BuiltinTabKey,
  CodexServiceTier,
  DelegationMode,
  HandoffRecord,
  MergeAndVerifyResult,
  MergeMethodUi,
  PendingQuestionSet,
  PullRequestSummary,
  ReasoningEffort,
  TaskStatus,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRole,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from '../../../ui/types';
import { getWaveState, type TimeWindow } from '../../../ui/utils/agent-groups';
import { workerProfilePatch } from '../../../ui/utils/cli-models';
import { createFallbackSnapshot } from '../../../ui/utils/fallback-snapshot';
import { taskLabel } from '../../../core/server/task-label';
import { resolveBackendAction, unhandledAnswers, type BackendAction } from '../../../ui/utils/inbox-actions';
import {
  answersMessage,
  mergeAndVerifyTarget,
  mergeFailureSummary,
  otherHostDescriptor,
  workerReportMessage,
  type BufferedInboxAnswer,
  takeOverMessage,
} from '../../../ui/utils/orchestrator-messages';
import type { TaskSortDirection, TaskSortField } from '../../../ui/utils/task-filter';
import { errorText, resultData, resultText, type Host } from './host';

export const POLL_MS = 3_000;

export type OverridableRole = Exclude<WorkerRole, 'default'>;
export type RoleDrafts = Partial<Record<OverridableRole, WorkerProfileSelection>>;

export type Tab =
  | { id: BuiltinTabKey; kind: 'builtin' }
  | { id: string; kind: 'session'; workerId: string; title: string; workstreamId?: string }
  | { id: string; kind: 'file'; path: string; title: string };

const PINNED: BuiltinTabKey[] = ['tasks', 'agents', 'inbox'];
const defaultTabs = (): Tab[] => PINNED.map((id) => ({ id, kind: 'builtin' }));

/**
 * A text field. Claude Code keeps what the person typed for as long as the drawn `value` stays the
 * same, so `seed` only moves when the text has to be put back or replaced.
 */
export class Field {
  text = '';
  seed = '';
  private revision = 0;

  key(name: string): string {
    return `${name}:${this.revision}`;
  }

  /** Replaces the text on screen. The new key makes the surface drop the old field. */
  set(text: string): void {
    this.text = text;
    this.seed = text;
    this.revision += 1;
  }

  /** Before the field is drawn again after being off screen. */
  resume(): void {
    this.seed = this.text;
  }
}

export interface Session {
  worker: WorkerRunMeta | null;
  workstreamId?: string;
  handoff: HandoffRecord | null;
  transcript: WorkerTranscript | null;
  loading: boolean;
  draft: Field;
  model: string;
  effort: ReasoningEffort;
  tierDraft?: CodexServiceTier | null;
  sending: boolean;
  error: string | null;
  open: Set<string>;
  page: { first: string; last: string } | null;
}

const tasksView = () => ({
  view: 'list' as 'list' | 'board',
  query: new Field(),
  filterOpen: false,
  /** The part of the floating filter on screen, and what narrows it. */
  filterPage: 'root' as 'root' | 'agent' | 'order',
  filterQuery: new Field(),
  statuses: [] as TaskStatus[],
  agentIds: [] as string[],
  sortField: 'updatedAt' as TaskSortField,
  sortDirection: 'desc' as TaskSortDirection,
  expanded: new Set<string>(),
  allEntities: new Set<string>(),
  collapsed: new Set<string>(),
});

const agentsView = () => ({
  query: new Field(),
  collapsed: new Set<string>(['archived']),
  idleWindow: 'all' as TimeWindow,
  archivedWindow: 'all' as TimeWindow,
  menu: null as string | null,
});

const inboxView = () => ({
  activeId: null as string | null,
  selected: new Map<string, string[]>(),
  custom: new Map<string, Field>(),
});

const prsView = () => ({
  prs: [] as PullRequestSummary[],
  repo: null as string | null,
  loaded: false,
  loading: false,
  error: null as string | null,
  query: new Field(),
  collapsed: new Set<string>(),
  method: new Map<number, MergeMethodUi>(),
  merging: new Set<number>(),
});

const settingsView = () => ({
  profile: null as WorkerProfileSelection | null,
  roles: null as RoleDrafts | null,
  rolesOpen: false,
  modeHelp: null as DelegationMode | null,
  requestedMode: null as DelegationMode | null,
  creatingWorkstream: false,
  newWorkstreamName: new Field(),
  newWorkstreamDescription: new Field(),
  newWorkstreamActivate: true,
  workstreamBusy: null as 'switch' | 'create' | null,
  workstreamError: null as string | null,
});

type SettingsPatch = {
  uiLanguage?: UiLanguagePreference;
  delegationMode?: DelegationMode;
  defaultProfile?: WorkerProfileSelection;
  roleOverrides?: Partial<Record<OverridableRole, WorkerProfileSelection | null>>;
};

/** State and actions of the Claude Code sidebar, the counterpart of `ui/App.tsx`. */
export class Sidebar {
  /** Replaced on every event, because the mods API belongs to the event that is running. */
  host!: Host;
  hostLocale = 'en';

  snapshot: WorkstreamSnapshot = createFallbackSnapshot();
  hydrated = false;
  /** Why the last read failed, shown until one succeeds. */
  error: string | null = null;

  tabs: Tab[] = defaultTabs();
  activeId: string = 'tasks';
  waveOpen = false;
  menuOpen = false;
  workstreamOpen = false;
  /** The picker whose list floats open on the desktop app, and what the person typed to narrow it. */
  popup: string | null = null;
  popupQuery = new Field();
  /** The key of the control that has the keyboard, as Claude Code tells it. */
  focused: string | null = null;
  /** How many rows a long group shows, once the person asked for more. */
  rowsShown = new Map<string, number>();
  /** What the person typed to narrow a list that is too long for one picker. */
  pickers = new Map<string, Field>();
  /** Whether Claude Code shows the pane now. The launcher above the prompt stands in while it does not. */
  placed = false;
  launcherDismissed = false;

  tasks = tasksView();
  agents = agentsView();
  inbox = inboxView();
  prs = prsView();
  settings = settingsView();
  sessions = new Map<string, Session>();
  files = new Map<string, { text?: string; error?: string }>();

  buffered: BufferedInboxAnswer[] = [];
  mergingSetId: string | null = null;
  private mergeLock: object | null = null;
  reporting = new Set<string>();
  saving = false;
  language: UiLanguagePreference | null = null;
  mode: DelegationMode | null = null;

  private root: string | null = null;
  /** Scope of the last applied snapshot, kept when connect clears root so an early poll still cleans up. */
  private lastScopeRoot: string | null = null;
  private lastScopeWorkstreamId = '';
  /** Set by Disconnect. The session's own project would otherwise bind again on the next poll. */
  private detached = false;
  private scopeGeneration = 0;
  private pollGeneration = 0;
  private pollSent = 0;
  private pollApplied = 0;
  private polling = false;
  private flushRefused = false;
  private drawn = '';
  private prsRequest = 0;

  get languagePreference(): UiLanguagePreference {
    return this.language ?? this.snapshot.profiles.uiLanguage ?? 'auto';
  }

  /** A mod always sees `en-US`, so the server's answer about the machine comes first. */
  get systemLocale(): string {
    return this.snapshot.systemLocale ?? this.hostLocale;
  }

  get locale() {
    return resolveEffectiveLocale(this.languagePreference, this.systemLocale);
  }

  get delegationMode(): DelegationMode {
    return this.mode ?? this.snapshot.profiles.delegationMode ?? 'default';
  }

  t: Translate = (key, vars) => translate(this.locale.locale, key, vars);

  get activeTab(): Tab {
    return this.tabs.find((tab) => tab.id === this.activeId) ?? this.tabs[0]!;
  }

  get otherOrchestrator() {
    return otherHostDescriptor(this.snapshot);
  }

  get editable(): boolean {
    const { state, requiresProjectConfirmation } = this.snapshot;
    return Boolean(state.workspaceRoot) && state.initialized === true && !requiresProjectConfirmation;
  }

  private args(): { workspaceRoot?: string } {
    return this.root ? { workspaceRoot: this.root } : {};
  }

  private call(tool: string, args: Record<string, unknown> = {}) {
    return this.host.call(tool, { ...args, ...this.args() });
  }

  private captureScope() {
    return {
      generation: this.scopeGeneration,
      root: this.root,
      bindingVersion: this.snapshot.pickerState?.bindingVersion,
      workstreamId: this.snapshot.workstream?.id ?? '',
    };
  }

  private scopeCurrent(scope: ReturnType<Sidebar['captureScope']>): boolean {
    return !this.detached &&
      scope.generation === this.scopeGeneration &&
      scope.root === this.root &&
      scope.bindingVersion === this.snapshot.pickerState?.bindingVersion &&
      scope.workstreamId === (this.snapshot.workstream?.id ?? '');
  }

  /** Runs an action from a press. Its failure is shown instead of being lost with the promise. */
  run(action: Promise<unknown>): void {
    action.catch((err: unknown) => this.host.toast(errorText(err))).finally(() => this.host.redraw());
  }

  // ---------------------------------------------------------------- Snapshot

  /** One beat of the timer that runs while the pane is open. */
  async tick(_now: number): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      await this.refresh();
      const tab = this.activeTab;
      if (tab.kind === 'session' && this.isLive(tab.workerId)) {
        await this.loadSession(tab.workerId);
        // Also moves the running time on, when nothing else has changed.
        this.host.redraw();
      }
    } finally {
      this.polling = false;
    }
  }

  async refresh(): Promise<void> {
    if (this.detached) return;
    const generation = this.pollGeneration;
    const poll = ++this.pollSent;
    const asked = this.root;
    try {
      const res = await this.host.call('app_get_snapshot', this.args());
      // A poll sent before the pane was bound again may name another project.
      if (generation !== this.pollGeneration || poll <= this.pollApplied) return;
      const snap = res.isError ? null : resultData<WorkstreamSnapshot>(res);
      if (!snap?.state) throw new Error(resultText(res) || 'The Workstream server sent no snapshot');
      if (asked && snap.state.workspaceRoot !== asked) return;
      this.pollApplied = poll;
      this.apply(snap, true);
      this.error = null;
    } catch (err) {
      if (generation === this.pollGeneration) this.error = errorText(err);
    }
    this.redrawIfChanged();
  }

  /** Open menus and half-made picks survive a poll that brought nothing new. */
  private redrawIfChanged(): void {
    const next = JSON.stringify([this.snapshot, this.hydrated, this.error]);
    if (next === this.drawn) return;
    this.drawn = next;
    this.host.redraw();
  }

  setPlaced(placed: boolean): void {
    if (placed === this.placed) return;
    this.placed = placed;
    this.host.redraw();
  }

  /** Only in a project that uses Workstream, and not once the person has put it away. */
  get launcherShown(): boolean {
    const { workspaceRoot, initialized } = this.snapshot.state;
    return this.hydrated && !this.placed && !this.launcherDismissed && Boolean(workspaceRoot) && initialized === true;
  }

  apply(snap: WorkstreamSnapshot, poll = false): void {
    const previous = this.lastScopeRoot;
    const next = snap.state.workspaceRoot || null;
    const before = this.snapshot;
    const previousWorkstream = this.lastScopeWorkstreamId;
    const rootChanged = Boolean(next && previous && next !== previous);
    const workstreamChanged = Boolean(next && next === previous &&
      previousWorkstream !== (snap.workstream?.id ?? ''));
    const workstreamListChanged = Boolean(next && next === previous && !workstreamChanged &&
      (before.workstreams ?? []).map((stream) => stream.id).join('\0') !==
      (snap.workstreams ?? []).map((stream) => stream.id).join('\0'));
    if (rootChanged) {
      // Invalidate in-flight polls and callbacks from the previous workspace.
      this.invalidateScope();
      this.resetProject();
    } else if (workstreamChanged) {
      // Invalidate in-flight polls and callbacks from the previous workstream.
      this.invalidateScope();
      this.resetWorkstream();
    } else if (workstreamListChanged) {
      // A newly created inactive workstream must not disturb the active scope.
      this.invalidatePolls();
    }
    const confirm = Boolean(
      snap.requiresProjectConfirmation || (poll && next === previous && before.requiresProjectConfirmation)
    );
    if (next) this.root = next;
    this.lastScopeRoot = next;
    this.lastScopeWorkstreamId = snap.workstream?.id ?? '';
    if (next !== previous) {
      this.prsRequest += 1;
      this.prs = prsView();
    }
    this.hydrated = true;
    this.snapshot = { ...snap, requiresProjectConfirmation: confirm };
    if (this.waveOpen && !getWaveState(this.snapshot).visible) this.waveOpen = false;
    if (this.activeId === 'prs' && !this.prs.loaded) this.run(this.loadPrs());

    // Answers left behind when the last question was withdrawn elsewhere still have to go out.
    if (this.buffered.length > 0 && !this.flushRefused && this.pendingQuestions().length === 0) {
      this.flushAnswers();
    }
  }

  pendingQuestions(): PendingQuestionSet[] {
    return this.snapshot.pendingQuestions.filter((q) => q.status === 'pending');
  }

  // ---------------------------------------------------------------- Project

  private resetProject(): void {
    this.tabs = defaultTabs();
    this.activeId = 'tasks';
    this.rowsShown.clear();
    this.pickers.clear();
    this.popup = null;
    this.workstreamOpen = false;
    this.tasks = tasksView();
    this.agents = agentsView();
    this.inbox = inboxView();
    this.prs = prsView();
    this.settings = settingsView();
    this.sessions.clear();
    this.files.clear();
    this.buffered = [];
    this.flushRefused = false;
    this.mergingSetId = null;
    this.mergeLock = null;
    this.reporting = new Set();
  }

  private resetWorkstream(): void {
    this.closeTabs((tab) => tab.kind === 'session');
    this.sessions.clear();
    this.inbox = inboxView();
    this.buffered = [];
    this.flushRefused = false;
    this.mergingSetId = null;
    this.mergeLock = null;
    this.reporting = new Set();
  }

  private invalidatePolls(): void {
    this.pollGeneration += 1;
  }

  private invalidateScope(): void {
    this.scopeGeneration += 1;
    this.pollGeneration += 1;
  }

  private advance(): number {
    this.saving = false;
    this.language = null;
    this.mode = null;
    this.invalidateScope();
    return this.scopeGeneration;
  }

  /** The project this Claude Code session runs in. */
  async connect(): Promise<void> {
    this.advance();
    this.detached = false;
    const before = this.root;
    this.root = null;
    await this.refresh();
    if (before && !this.root) this.resetProject();
    if (!this.snapshot.state.workspaceRoot) this.host.toast(this.t('app.connectHint'));
  }

  async bind(workspaceRoot: string): Promise<void> {
    const generation = this.advance();
    try {
      const res = await this.host.call('app_get_snapshot', { workspaceRoot });
      if (generation !== this.scopeGeneration) return;
      const snap = res.isError ? null : resultData<WorkstreamSnapshot>(res);
      // The server answers for the project, which is the main checkout when given a session worktree.
      if (!snap?.state?.workspaceRoot) throw new Error('Snapshot not loaded');
      this.detached = false;
      this.apply(snap);
    } catch {
      if (generation === this.scopeGeneration) this.host.toast(this.t('app.bindProjectFailed'));
    }
  }

  async init(workspaceRoot: string): Promise<void> {
    const generation = this.advance();
    const res = await this.host.call('app_init_workstream', { workspaceRoot }).catch(() => null);
    if (generation !== this.scopeGeneration) return;
    const snap = res && !res.isError ? resultData<WorkstreamSnapshot>(res) : null;
    if (!snap?.state) {
      this.host.toast(this.t('app.initFailed'));
      return;
    }
    this.apply(snap);
    if (!snap.workspaceBlockedReason) this.host.toast(this.t('app.initDone'));
  }

  /** Pane-side only. Nothing on the server or in the project changes. */
  disconnect(): void {
    this.advance();
    const { knownProjects, detectedClis, profiles, systemLocale } = this.snapshot;
    this.root = null;
    this.detached = true;
    this.resetProject();
    const empty = createFallbackSnapshot();
    this.snapshot = { ...empty, systemLocale, knownProjects, detectedClis, profiles: { ...empty.profiles, uiLanguage: profiles.uiLanguage } };
  }

  // ---------------------------------------------------------------- Tabs

  /** Whether something floats over the page on the desktop app. */
  get floating(): boolean {
    return this.waveOpen || this.menuOpenForPage;
  }

  get menuOpenForPage(): boolean {
    return this.popup !== null || this.menuOpen || this.workstreamOpen
      || (this.activeId === 'tasks' && this.tasks.filterOpen) || (this.activeId === 'agents' && this.agents.menu !== null)
      || (this.activeId === 'settings' && (this.settings.modeHelp !== null || this.settings.requestedMode !== null));
  }

  closeFloating(surface = 'desktop'): void {
    this.popup = null;
    this.menuOpen = false;
    this.workstreamOpen = false;
    if (surface === 'desktop') this.waveOpen = false;
    if (this.activeId !== 'settings' && this.settings.creatingWorkstream) {
      this.cancelWorkstreamCreate();
    }
    this.tasks.filterOpen = false;
    this.agents.menu = null;
    this.settings.modeHelp = null;
    this.settings.requestedMode = null;
  }

  select(id: string): void {
    if (this.workstreamOpen) {
      this.workstreamOpen = false;
      this.cancelWorkstreamCreate();
    }
    this.activeId = id;
    this.waveOpen = false;
    this.menuOpen = false;
    this.popup = null;
    this.tasks.query.resume();
    this.agents.query.resume();
    this.prs.query.resume();
    for (const field of [...this.inbox.custom.values(), ...this.pickers.values()]) field.resume();
    for (const session of this.sessions.values()) session.draft.resume();
    if (id === 'prs' && !this.prs.loaded && !this.prs.loading) this.run(this.loadPrs());
    if (id === 'settings') this.enterSettings();
  }

  open(id: BuiltinTabKey): void {
    if (!this.tabs.some((tab) => tab.id === id)) this.tabs.push({ id, kind: 'builtin' });
    this.select(id);
  }

  openSession(worker: WorkerRunMeta): void {
    const { workerId, title } = worker;
    const id = `agent:${workerId}`;
    const workstreamId = this.snapshot.workstream?.id ?? '';
    if (!this.tabs.some((tab) => tab.id === id)) {
      this.tabs.push({ id, kind: 'session', workerId, title, workstreamId });
    }
    if (!this.sessions.has(workerId)) {
      this.sessions.set(workerId, {
        worker,
        workstreamId,
        handoff: this.snapshot.handoffs[workerId] ?? null,
        transcript: null,
        loading: true,
        draft: new Field(),
        model: worker.model,
        effort: worker.reasoningEffort || 'high',
        sending: false,
        error: null,
        open: new Set(),
        page: null,
      });
    }
    this.select(id);
    this.run(this.loadSession(workerId).then(() => this.host.scrollToEnd()));
  }

  openFile(path: string): void {
    const file = path.replace(/^file:\/\//, '');
    const id = `file:${file}`;
    if (!this.tabs.some((tab) => tab.id === id)) {
      this.tabs.push({ id, kind: 'file', path: file, title: file.split('/').at(-1) || file });
    }
    this.select(id);
    this.run(this.loadFile(file));
  }

  async loadFile(path: string): Promise<void> {
    this.files.set(path, await this.host.readFile(path).then((text) => ({ text }), (err) => ({ error: errorText(err) })));
  }

  isPinned(id: string): boolean {
    return PINNED.some((key) => key === id);
  }

  close(id: string): void {
    this.closeTabs((tab) => tab.id === id && !this.isPinned(id));
  }

  private closeTabs(match: (tab: Tab) => boolean): void {
    const at = this.tabs.findIndex((tab) => tab.id === this.activeId);
    const left = this.tabs.slice(0, at).filter((tab) => !match(tab)).at(-1);
    for (const tab of this.tabs.filter(match)) {
      if (tab.kind === 'session') this.sessions.delete(tab.workerId);
      if (tab.kind === 'file') this.files.delete(tab.path);
    }
    this.tabs = this.tabs.filter((tab) => !match(tab));
    if (!this.tabs.some((tab) => tab.id === this.activeId)) this.select(left?.id ?? 'tasks');
  }

  // ---------------------------------------------------------------- Tasks

  /** What to call a task: its Issue number on a GitHub board. */
  readonly taskLabel = (taskId: string): string => {
    const task = this.snapshot.tasks.find(({ id }) => id === taskId);
    return task ? taskLabel(task, this.snapshot.state.githubProject) : taskId;
  };

  // ---------------------------------------------------------------- Workers

  private isLive(workerId: string): boolean {
    const status = this.snapshot.workers.find((w) => w.workerId === workerId)?.status;
    const shown = this.sessions.get(workerId)?.worker?.status;
    return status === 'running' || status === 'pending' || status !== shown;
  }

  async loadSession(workerId: string): Promise<void> {
    const generation = this.scopeGeneration;
    const workstreamId = this.snapshot.workstream?.id ?? '';
    const res = await this.call('app_get_worker_transcript', { workerId }).catch(() => null);
    const session = this.sessions.get(workerId);
    if (!session || generation !== this.scopeGeneration ||
        (session.workstreamId ?? workstreamId) !== workstreamId) return;
    const data = res && !res.isError
      ? resultData<{ worker: WorkerRunMeta; handoff: HandoffRecord | null; transcript: WorkerTranscript }>(res)
      : null;
    if (data?.worker) {
      session.worker = data.worker;
      session.handoff = data.handoff;
      session.transcript = data.transcript;
      session.model ||= data.worker.model;
    }
    session.loading = false;
  }

  async sendToWorker(workerId: string, text: string): Promise<void> {
    const session = this.sessions.get(workerId);
    const message = text.trim();
    if (!session?.worker || !message || session.sending) return;
    const serviceTier = session.tierDraft;
    session.sending = true;
    session.error = null;
    session.draft.set('');
    this.host.redraw();
    try {
      const res = await this.call('app_send_worker_message', {
        workerId,
        message,
        model: session.model || undefined,
        reasoningEffort: session.effort,
        ...(serviceTier !== undefined && { serviceTier }),
      });
      if (res.isError) throw new Error(resultText(res));
      const confirmed = resultData<{ worker: WorkerRunMeta }>(res)?.worker;
      if (confirmed) session.worker = confirmed;
      if (session.tierDraft === serviceTier) delete session.tierDraft;
      await this.refresh();
      await this.loadSession(workerId);
      this.host.scrollToEnd();
    } catch (err) {
      const raw = errorText(err);
      const { provider } = session.worker;
      const cli = this.snapshot.detectedClis.find((c) => c.provider === provider)?.label || provider;
      session.error = /writing workers run one at a time/i.test(raw) ? this.t('session.sendError.busy')
        : /cli_not_found|not available|ENOENT|not installed/i.test(raw) ? this.t('session.sendError.cli', { cli })
        : this.t('session.sendError.generic');
      session.draft.set(text);
    } finally {
      session.sending = false;
    }
  }

  async interrupt(workerId: string): Promise<void> {
    const res = await this.call('app_interrupt_worker', { workerId });
    this.host.toast(res.isError ? resultText(res) : this.t('app.workerStopped'));
    await this.refresh();
  }

  async archive(workerId: string, archived: boolean): Promise<void> {
    const res = await this.call('app_archive_worker', { workerId, archived });
    if (res.isError) this.host.toast(resultText(res));
    await this.refresh();
  }

  /** The conversation takes the project over, because only it knows its own ID. */
  async takeOver(): Promise<void> {
    const refused = await this.host.say(takeOverMessage(this.snapshot.state.workspaceRoot), 'user');
    if (refused) this.host.toast(refused);
  }

  /** Hands a finished Worker to the Orchestrator, and marks it reported once the turn has started. */
  async report(worker: WorkerRunMeta): Promise<void> {
    const { workerId } = worker;
    if (this.reporting.has(workerId)) return;
    const reporting = this.reporting;
    const scope = this.captureScope();
    this.reporting.add(workerId);
    try {
      this.host.toast(this.t('app.updateSent'));
      const refused = await this.host.say(workerReportMessage(worker, this.taskLabel), 'user');
      if (refused) {
        this.host.toast(refused);
        return;
      }
      if (!this.scopeCurrent(scope)) return;
      await this.call('app_ack_worker_event', { workerId, finishedAt: worker.finishedAt ?? null });
      if (!this.scopeCurrent(scope)) return;
      await this.refresh();
    } finally {
      reporting.delete(workerId);
    }
  }

  // ---------------------------------------------------------------- Inbox

  /** Sends every buffered answer as one turn. A refused message keeps them for "Send now". */
  flushAnswers(): void {
    const items = this.buffered;
    if (items.length === 0) return;
    const scope = this.captureScope();
    this.buffered = [];
    this.flushRefused = false;
    this.host.toast(
      items.length === 1 ? this.t('app.decisionSent') : this.t('app.decisionsSent', { count: items.length })
    );
    this.run(
      this.host.say(answersMessage(items, this.taskLabel), 'user').then((refused) => {
        if (!refused || !this.scopeCurrent(scope)) return;
        this.buffered = [...items, ...this.buffered];
        this.flushRefused = true;
        this.host.toast(refused);
      })
    );
  }

  async answer(set: PendingQuestionSet, answers: BufferedInboxAnswer['answers']): Promise<void> {
    const scope = this.captureScope();
    const action = resolveBackendAction(set, answers, this.snapshot);
    if (action) {
      await this.deliver(set, answers, action);
      return;
    }
    const res = await this.call('app_answer_question', { questionSetId: set.id, answers });
    if (!this.scopeCurrent(scope)) return;
    if (res.isError) {
      this.host.toast(resultText(res) || 'Answer rejected');
      await this.refresh();
      return;
    }
    this.buffered.push({ setId: set.id, taskId: set.taskId, answers });
    if (this.pendingQuestions().some((q) => q.id !== set.id)) {
      this.host.toast(this.t('app.queuedReady', { count: this.buffered.length }));
    } else {
      this.flushAnswers();
    }
    await this.refresh();
  }

  /** Merges or accepts an approved delivery without spending an Orchestrator turn on it. */
  private async deliver(
    set: PendingQuestionSet,
    answers: BufferedInboxAnswer['answers'],
    action: BackendAction
  ): Promise<void> {
    if (this.mergingSetId) return;
    const lock = {};
    this.mergeLock = lock;
    this.mergingSetId = set.id;
    this.host.redraw();
    const accept = action.kind === 'accept';
    const what = action.kind === 'pr' ? action.prNumbers.map((n) => `#${n}`).join(', ') : this.taskLabel(action.taskId);
    // Computed before the pipeline runs, while the snapshot still matches the decision.
    const rest = unhandledAnswers(action, set, answers, this.snapshot.capabilities);
    const args = this.args();
    const scope = this.captureScope();
    const tell = (text: string) => this.run(this.host.say(text, 'sidebar'));
    try {
      let res: MergeAndVerifyResult | undefined;
      let failure: string | null = null;
      try {
        const out = await this.host.call('app_merge_and_verify', {
          ...mergeAndVerifyTarget(action),
          method: 'squash',
          deleteBranch: true,
          verify: true,
          questionSetId: set.id,
          answers,
          ...args,
        });
        res = resultData<MergeAndVerifyResult>(out) ?? undefined;
        if (out.isError || res?.ok !== true) failure = mergeFailureSummary(res, resultText(out) || 'unknown error');
      } catch (err) {
        failure = mergeFailureSummary(undefined, errorText(err));
      }
      if (!this.scopeCurrent(scope)) return;

      if (res?.staleApproval === true) {
        this.host.toast(res.error || failure || 'Approval is still pending. Review the linked pull request.');
        await this.refresh();
        return;
      }

      if (rest.length > 0) this.buffered.push({ setId: set.id, taskId: set.taskId, answers: rest });

      if (failure !== null) {
        // The pipeline may fail before persisting the answer, which would leave the card
        // approvable a second time. Re-writing the same answer is harmless.
        await this.host.call('app_answer_question', { questionSetId: set.id, answers, ...args }).catch(() => undefined);
        if (!this.scopeCurrent(scope)) return;
        tell(`[Workstream] ${accept ? 'Auto-accept' : 'Auto-merge'} failed for ${what}: ${failure}. Please inspect and resolve.`);
        this.host.toast(this.t(accept ? 'app.acceptFailedFallback' : 'app.mergeFailedFallback'));
      } else {
        if (res?.needsPluginReload) {
          const commit = res.headCommit ? ` (${res.headCommit})` : '';
          tell(`[Workstream] ${accept ? 'Accepted' : 'Merged & verified'} ${what}${commit}. Please ask the user to run /reload-plugins.`);
        }
        this.host.toast(
          accept ? this.t('app.accepted', { taskId: what })
            : this.t(res?.needsPluginReload ? 'app.mergeVerifiedReload' : 'app.mergeVerified', { prs: what })
        );
      }
      await this.refresh();
    } finally {
      if (this.mergeLock === lock) {
        this.mergeLock = null;
        if (this.mergingSetId === set.id) this.mergingSetId = null;
      }
    }
  }

  async dismissAttention(id: string): Promise<void> {
    await this.call('app_dismiss_attention', { id });
    await this.refresh();
  }

  // ---------------------------------------------------------------- Pull requests

  async loadPrs(forceRefresh = false): Promise<void> {
    const request = ++this.prsRequest;
    const view = this.prs;
    view.loading = true;
    view.loaded = true;
    view.error = null;
    this.host.redraw();
    try {
      const res = await this.call('app_list_prs', { forceRefresh });
      const data = res.isError ? null : resultData<{ repo: string | null; prs: PullRequestSummary[] }>(res);
      if (!Array.isArray(data?.prs)) throw new Error(resultText(res) || 'PR list unavailable');
      if (request !== this.prsRequest) return;
      view.repo = data.repo;
      view.prs = data.prs;
    } catch (err) {
      if (request !== this.prsRequest) return;
      view.repo = null;
      view.prs = [];
      view.error = errorText(err);
    } finally {
      if (request === this.prsRequest) view.loading = false;
    }
  }

  async mergePr(pr: PullRequestSummary): Promise<void> {
    const view = this.prs;
    const { number: prNumber, headRefOid: expectedHeadOid } = pr;
    if (!view.repo || !expectedHeadOid || !view.prs.includes(pr) || view.loading || view.merging.has(prNumber)) return;
    view.error = null;
    view.merging.add(prNumber);
    this.host.redraw();
    try {
      const res = await this.call('app_merge_pr', {
        prNumber,
        method: view.method.get(prNumber) ?? 'squash',
        deleteBranch: true,
        expectedRepo: view.repo,
        expectedHeadOid,
      });
      if (res.isError || resultData<{ merged?: boolean }>(res)?.merged !== true) {
        throw new Error(resultText(res) || 'Merge not confirmed');
      }
      await this.refresh();
      if (view === this.prs) await this.loadPrs(true);
    } catch (err) {
      view.error = errorText(err);
    } finally {
      view.merging.delete(prNumber);
    }
  }

  // ---------------------------------------------------------------- Settings

  private enterSettings(): void {
    this.run(this.host.call('app_detect_clis', {}).then(() => this.refresh()));
  }

  startWorkstreamCreate(fromBar = false): void {
    const view = this.settings;
    view.creatingWorkstream = true;
    view.workstreamError = null;
    view.newWorkstreamName.set('');
    view.newWorkstreamDescription.set('');
    view.newWorkstreamActivate = true;
    if (fromBar) this.workstreamOpen = true;
  }

  cancelWorkstreamCreate(): void {
    const view = this.settings;
    view.creatingWorkstream = false;
    view.workstreamError = null;
    view.newWorkstreamName.set('');
    view.newWorkstreamDescription.set('');
    view.newWorkstreamActivate = true;
  }

  private finishWorkstreamChange(): void {
    this.workstreamOpen = false;
    this.settings.creatingWorkstream = false;
    this.settings.workstreamError = null;
    this.settings.newWorkstreamName.set('');
    this.settings.newWorkstreamDescription.set('');
    this.settings.newWorkstreamActivate = true;
  }

  private failWorkstream(raw: string, fallbackName?: string): void {
    const message = raw.trim();
    if (/running or pending|Cannot switch workstreams/i.test(message)) {
      this.settings.workstreamError = this.t('workstream.busy');
    } else if (/must not be empty|name is required/i.test(message)) {
      this.settings.workstreamError = this.t('workstream.error.empty');
    } else {
      const named = /workstream named "([^"]+)" already exists/i.exec(message)?.[1];
      const duplicateName = /already exists/i.test(message) ? named ?? fallbackName : undefined;
      this.settings.workstreamError = duplicateName
        ? this.t('workstream.error.duplicate', { name: duplicateName })
        : this.t('workstream.error.failed', { message: message || 'unknown error' });
    }
    this.host.redraw();
  }

  async switchWorkstream(workstreamId: string): Promise<void> {
    const view = this.settings;
    if (!this.editable || view.workstreamBusy) return;
    const target = (this.snapshot.workstreams ?? []).find((stream) => stream.id === workstreamId);
    const scope = this.captureScope();
    view.workstreamBusy = 'switch';
    view.workstreamError = null;
    this.host.redraw();
    try {
      const res = await this.call('app_switch_workstream', { workstreamId });
      if (!this.scopeCurrent(scope)) return;
      if (res.isError) throw new Error(resultText(res) || 'Could not switch workstreams.');
      const snap = resultData<WorkstreamSnapshot>(res);
      if (snap?.state) {
        if ((snap.state.workspaceRoot || null) !== scope.root ||
            (scope.bindingVersion !== undefined && snap.pickerState?.bindingVersion !== scope.bindingVersion)) return;
        this.apply(snap);
      } else {
        await this.refresh();
      }
      const name = snap?.workstream?.name ?? target?.name ?? workstreamId;
      this.finishWorkstreamChange();
      this.host.toast(this.t('workstream.switched', { name }));
    } catch (err) {
      if (!this.scopeCurrent(scope)) return;
      this.failWorkstream(errorText(err), target?.name ?? workstreamId);
    } finally {
      if (view === this.settings) view.workstreamBusy = null;
      this.host.redraw();
    }
  }

  async createWorkstream(name: string, description: string, activate = true): Promise<void> {
    const view = this.settings;
    if (!this.editable || view.workstreamBusy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      view.workstreamError = this.t('workstream.error.empty');
      this.host.redraw();
      return;
    }
    const streams = this.snapshot.workstreams ?? [];
    const duplicate = streams.find((stream) => stream.name.trim().toLowerCase() === trimmedName.toLowerCase());
    if (duplicate) {
      view.workstreamError = this.t('workstream.error.duplicate', { name: duplicate.name });
      this.host.redraw();
      return;
    }
    const scope = this.captureScope();
    view.workstreamBusy = 'create';
    view.workstreamError = null;
    this.host.redraw();
    const trimmedDescription = description.trim();
    try {
      const res = await this.call('app_create_workstream', {
        name: trimmedName,
        ...(trimmedDescription && { description: trimmedDescription }),
        activate,
      });
      if (!this.scopeCurrent(scope)) return;
      if (res.isError) throw new Error(resultText(res) || 'Could not create workstream.');
      const snap = resultData<WorkstreamSnapshot>(res);
      if (snap?.state) {
        if ((snap.state.workspaceRoot || null) !== scope.root ||
            (scope.bindingVersion !== undefined && snap.pickerState?.bindingVersion !== scope.bindingVersion)) return;
        this.apply(snap);
      } else {
        await this.refresh();
      }
      const activeName = activate ? snap?.workstream?.name ?? trimmedName : trimmedName;
      this.finishWorkstreamChange();
      this.host.toast(this.t('workstream.created', { name: activeName }));
    } catch (err) {
      if (!this.scopeCurrent(scope)) return;
      this.failWorkstream(errorText(err), trimmedName);
    } finally {
      if (view === this.settings) view.workstreamBusy = null;
      this.host.redraw();
    }
  }

  private async save(patch: SettingsPatch, success: () => string): Promise<boolean> {
    const generation = this.scopeGeneration;
    const workspaceRoot = this.root ?? undefined;
    const res = await this.host.call('app_update_worker_profile', { ...patch, workspaceRoot }).catch(() => null);
    if (generation !== this.scopeGeneration) return false;
    if (!res || res.isError) {
      this.host.toast(this.t('settings.saveFailed'));
      return false;
    }
    // A poll sent before the save would bring the old value back.
    this.pollApplied = this.pollSent;
    const { uiLanguage, delegationMode } = patch;
    this.snapshot = {
      ...this.snapshot,
      profiles: {
        ...this.snapshot.profiles,
        ...(uiLanguage && { uiLanguage }),
        ...(delegationMode && { delegationMode }),
      },
    };
    this.host.toast(success());
    return true;
  }

  async changeLanguage(next: UiLanguagePreference): Promise<void> {
    if (next === this.languagePreference) return;
    this.language = next;
    this.host.redraw();
    await this.save({ uiLanguage: next }, () => this.t('app.settingsSaved'));
    if (this.language === next) this.language = null;
    await this.refresh();
  }

  async changeMode(next: DelegationMode): Promise<void> {
    if (!this.editable || next === this.delegationMode) return;
    this.mode = next;
    this.host.redraw();
    await this.save({ delegationMode: next }, () => this.t('app.settingsSaved'));
    if (this.mode === next) this.mode = null;
    await this.refresh();
  }

  async saveProfile(defaultProfile: WorkerProfileSelection, roles: RoleDrafts): Promise<void> {
    if (!this.editable || this.saving) return;
    this.saving = true;
    this.host.redraw();
    const saved = await this.save(workerProfilePatch(defaultProfile, roles), () => this.t('app.settingsSaved'));
    this.saving = false;
    await this.refresh();
    if (saved) {
      this.settings.profile = null;
      this.settings.roles = null;
    }
  }

  async refreshCliStatus(): Promise<void> {
    await this.host.call('app_refresh_cli_status', {});
    await this.refresh();
    this.host.toast(this.t('app.cliStatusRefreshed'));
  }

  async installCli(provider: WorkerProvider): Promise<void> {
    const res = await this.call('app_install_cli', { provider }).catch(() => null);
    this.host.toast(this.t(res && !res.isError ? 'app.cliInstalling' : 'app.cliInstallFailed', { cli: provider }));
    await this.refresh();
  }

  async copy(text: string): Promise<void> {
    if (await this.host.copy(text)) this.host.toast(text);
  }
}
