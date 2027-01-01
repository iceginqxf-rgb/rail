import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createMcpAppBridge } from './bridge/mcp-app-bridge';
import type { UiHostBridge, UiTheme } from './bridge/types';
import { I18nProvider, resolveEffectiveLocale, translate, type UiLanguagePreference } from './i18n';
import { AgentSessionTab } from './components/AgentSessionTab';
import { AgentsTab } from './components/AgentsTab';
import { FilesTab } from './components/FilesTab';
import { InboxTab } from './components/InboxTab';
import { AgentBrandIcon, IconCheck } from './components/Icons';
import { KnownProjectList } from './components/KnownProjectList';
import { MilestoneBar } from './components/MilestoneBar';
import { PrsTab } from './components/PrsTab';
import { SettingsTab } from './components/SettingsTab';
import { TabBar } from './components/TabBar';
import { TasksTab } from './components/TasksTab';
import type {
  BuiltinTabKey,
  CodexServiceTier,
  DelegationMode,
  DynamicTab,
  HandoffRecord,
  MergeAndVerifyResult,
  MergeMethodUi,
  PendingQuestionSet,
  PullRequestSummary,
  ReasoningEffort,
  TaskStatus,
  WorkerProfileSelection,
  WorkerProvider,
  WorkerRunMeta,
  WorkerTranscript,
  WorkstreamSnapshot,
} from './types';
import { countActiveAgents, getWaveState } from './utils/agent-groups';
import { workerProfilePatch } from './utils/cli-models';
import { createFallbackSnapshot } from './utils/fallback-snapshot';
import type { WorkstreamBrief } from '../core/server/types';
import { taskLabels } from '../core/server/task-label';
import { resolveBackendAction, unhandledAnswers, type BackendAction } from './utils/inbox-actions';
import {
  answersMessage,
  mergeAndVerifyTarget,
  mergeFailureSummary,
  workerReportMessage,
  type BufferedInboxAnswer,
  otherHostInfo,
  takeOverMessage,
} from './utils/orchestrator-messages';

// Merging and then running typecheck/build/test outlasts the SDK's 60s default.
const MERGE_AND_VERIFY_TIMEOUT_MS = 15 * 60_000;

type WorkerSettingsPatch = ReturnType<typeof workerProfilePatch>;

type SettingsChange =
  | { kind: 'language'; patch: { uiLanguage: UiLanguagePreference } }
  | { kind: 'mode'; patch: { delegationMode: DelegationMode } }
  | { kind: 'worker'; patch: WorkerSettingsPatch };

const DEFAULT_TABS: DynamicTab[] = [
  { id: 'tasks', kind: 'builtin', title: 'Tasks' },
  { id: 'agents', kind: 'builtin', title: 'Agents' },
  { id: 'inbox', kind: 'builtin', title: 'Inbox' },
];

// Only messages can be retried. Never put a backend action in this queue.
type InboxMessage = BufferedInboxAnswer | string;
const inboxScope = (key = '') => ({ key, refused: false, sending: false, submitting: new Set<string>() });

function inboxKey({ workspaceRoot, taskSource, githubProject }: WorkstreamSnapshot['state']) {
  return JSON.stringify([workspaceRoot, taskSource, githubProject.owner, githubProject.repo, githubProject.projectId]);
}

async function sendOrThrow(bridge: UiHostBridge, text: string) {
  if (!await bridge.sendToOrchestrator(text)) throw new Error('Message refused');
}

export function App({
  bridge: providedBridge,
  embeddedTab,
  onNavigate,
  confirmReviewedHead,
  controlledStatusKeys,
  controlledExcludedStatusKeys,
  onControlledStatusesChange,
}: {
  confirmReviewedHead?: (number: number, oid: string) => boolean;
  bridge?: UiHostBridge;
  embeddedTab?: BuiltinTabKey;
  onNavigate?: (tab: 'tasks') => void;
  controlledStatusKeys?: readonly string[];
  controlledExcludedStatusKeys?: readonly string[];
  onControlledStatusesChange?: (
    selection: Array<{ key: string; label: string; operator?: 'is' | 'is_not' }>
  ) => void;
}) {
  const bridge = useMemo(() => providedBridge ?? createMcpAppBridge(), [providedBridge]);
  useEffect(() => {
    const timers = new Map<HTMLElement, number>();
    const onScroll = ({ target }: Event) => {
      const el = target === document ? document.scrollingElement : target;
      if (!(el instanceof HTMLElement)) return;
      if (!timers.has(el)) el.dataset.scrolling = '';
      window.clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => {
        delete el.dataset.scrolling;
        timers.delete(el);
      }, 800));
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener('scroll', onScroll, true);
      for (const [el, timer] of timers) {
        window.clearTimeout(timer);
        delete el.dataset.scrolling;
      }
      timers.clear();
    };
  }, []);

  const isPicker = bridge.workspaceMode === 'picker';
  const pickerVersion = useRef(0);
  const [pickerPath, setPickerPath] = useState('');
  const [switching, setSwitching] = useState(false);
  const [pickerRelay, setPickerRelay] = useState('');
  const relayText = useRef<HTMLTextAreaElement>(null);
  const boundWorkspaceRef = useRef<string | null>(null);
  const bindingRef = useRef(0);
  const [binding, setBinding] = useState(0);
  const initializedRef = useRef(false);
  const confirmationRef = useRef(false);
  const selectingRef = useRef<number | null>(null);
  const pollRef = useRef(0);
  const appliedPollRef = useRef(0);
  const saveRef = useRef({ language: 0, mode: 0, worker: 0 });
  // Timestamp gate for the server-side active-context.json fallback: only a
  // context written after this panel mounted (or the user clicked connect /
  // disconnect) may self-heal the binding, so a stale context left by a
  // previous conversation never hijacks this panel.
  const acceptAfterRef = useRef<string>(new Date().toISOString());
  const taskSourceRef = useRef<WorkstreamSnapshot['state']['taskSource'] | null>(null);
  const blockedReasonRef = useRef<WorkstreamSnapshot['workspaceBlockedReason']>(undefined);
  const hydratedRef = useRef(false);
  const connectClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectInitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hostRawLocale, setHostRawLocale] = useState<string>(
    (bridge.hostOwnsDocumentLanguage && bridge.theme.read().locale) ||
    (typeof navigator !== 'undefined' && navigator.language) || 'en'
  );
  const [uiLanguageOverride, setUiLanguageOverride] = useState<UiLanguagePreference | null>(null);
  const [delegationModeOverride, setDelegationModeOverride] = useState<DelegationMode | null>(null);
  const [snapshot, setSnapshot] = useState<WorkstreamSnapshot>(createFallbackSnapshot);
  // Read when a message is sent, which can be long after the callback was made.
  const taskLabelRef = useRef<(taskId: string) => string>((taskId) => taskId);
  taskLabelRef.current = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const [tabs, setTabs] = useState<DynamicTab[]>(DEFAULT_TABS);
  const [selectedId, setActiveTabId] = useState<string>('tasks');
  // An embedding shell owns top-level navigation. Sessions and settings stay local.
  const nested = embeddedTab && (selectedId.startsWith('agent:') || selectedId === 'settings');
  const activeTabId = embeddedTab && !nested ? embeddedTab : selectedId;
  useEffect(() => {
    if (embeddedTab) setActiveTabId('tasks');
  }, [embeddedTab]);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inboxRef = useRef(inboxScope());
  const [bufferedAnswers, setBufferedAnswers] = useState<InboxMessage[]>([]);
  const [mergingSetId, setMergingSetId] = useState<string | null>(null);
  const mergeInFlightRef = useRef(false);
  const reportingRef = useRef(new Set<string>());
  const [connecting, setConnecting] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [connectAttempt, setConnectAttempt] = useState(0);

  const savedUiLanguage: UiLanguagePreference = snapshot.profiles.uiLanguage ?? 'auto';
  const effectivePreference: UiLanguagePreference = uiLanguageOverride ?? savedUiLanguage;
  const { locale, rawLocale: effectiveRawLocale } = resolveEffectiveLocale(
    effectivePreference,
    hostRawLocale
  );
  const effectiveDelegationMode: DelegationMode =
    delegationModeOverride ?? snapshot.profiles.delegationMode ?? 'default';
  const t = useCallback(
    (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) =>
      translate(locale, key, vars),
    [locale]
  );

  useEffect(() => {
    if (!bridge.hostOwnsDocumentLanguage) document.documentElement.lang = locale;
  }, [bridge, locale]);

  const markHydrated = useCallback(() => {
    hydratedRef.current = true;
    setHydrated(true);
  }, []);

  const wsArg = useCallback((): { workspaceRoot?: string } => {
    return boundWorkspaceRef.current ? { workspaceRoot: boundWorkspaceRef.current } : {};
  }, []);

  const resetInbox = useCallback((key = '') => {
    inboxRef.current = inboxScope(key);
    setBufferedAnswers([]);
    setNotice(null);
  }, []);

  const resetProjectScopedUi = useCallback(() => {
    setTabs(DEFAULT_TABS);
    setActiveTabId('tasks');
  }, []);

  // A root may be disconnected and reconnected before an old response arrives.
  const advanceBinding = useCallback(() => {
    selectingRef.current = null;
    setBinding(++bindingRef.current);
    setDelegationModeOverride(null);
    setUiLanguageOverride(null);
    setSaving(false);
    setNotice(null);
    setFilePath(null);
    return bindingRef.current;
  }, []);

  const resetBindingUi = useCallback((version?: number) => {
    if (isPicker && version !== undefined) {
      if (version !== pickerVersion.current) setPickerRelay('');
      pickerVersion.current = version;
      setPickerPath('');
    }
    boundWorkspaceRef.current = null;
    taskSourceRef.current = null;
    resetInbox();
    resetProjectScopedUi();
    reportingRef.current = new Set();
    mergeInFlightRef.current = false;
    setMergingSetId(null);
  }, [isPicker, resetInbox, resetProjectScopedUi]);

  const applySnapshot = useCallback(
    (snap: WorkstreamSnapshot, poll = false) => {
      const nextRoot = snap.state?.workspaceRoot || null;
      const prevRoot = boundWorkspaceRef.current;
      const version = snap.pickerState?.bindingVersion;
      if (isPicker && (version === undefined || version < pickerVersion.current)) return;
      const changed = isPicker && version !== pickerVersion.current;
      if (isPicker && (changed || nextRoot !== prevRoot)) {
        resetBindingUi(version);
      } else if (nextRoot && prevRoot && nextRoot !== prevRoot) {
        resetProjectScopedUi();
      }
      if (nextRoot) {
        boundWorkspaceRef.current = nextRoot;
        const key = inboxKey(snap.state);
        if (key !== inboxRef.current.key) resetInbox(key);
        // Open sessions belong to workers that the new task source hides.
        const nextSource = snap.state.taskSource;
        if (nextRoot === prevRoot && taskSourceRef.current && taskSourceRef.current !== nextSource) {
          setTabs((prev) => prev.filter((tab) => tab.kind !== 'agent_session'));
        }
        taskSourceRef.current = nextSource;
      }
      // A bound project's snapshot arriving with no root means this response
      // belongs to a different/unbound project (e.g. an empty
      // app_get_snapshot racing the real open_workstream result). Keep the
      // bound project view instead of flashing the connect gate.
      if (!isPicker && !nextRoot && prevRoot) {
        hydratedRef.current = true;
        setHydrated(true);
        return;
      }
      const initialized = snap.state.initialized === true;
      const requiresConfirmation = Boolean(snap.requiresProjectConfirmation ||
        (poll && nextRoot === prevRoot && confirmationRef.current));
      if (changed || nextRoot !== prevRoot || initialized !== initializedRef.current ||
          requiresConfirmation !== confirmationRef.current) {
        advanceBinding();
      }
      initializedRef.current = initialized;
      confirmationRef.current = requiresConfirmation;
      // A later rootless poll only says "unbound", which must not replace an
      // earlier rejection with the connect card.
      blockedReasonRef.current = nextRoot
        ? undefined
        : (snap.workspaceBlockedReason ?? blockedReasonRef.current);
      markHydrated();
      setSnapshot({ ...snap, requiresProjectConfirmation: requiresConfirmation, workspaceBlockedReason: blockedReasonRef.current });
    },
    [isPicker, resetBindingUi, resetProjectScopedUi, resetInbox, markHydrated, advanceBinding]
  );

  const flashNotice = useCallback((msg: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(msg);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  // The conversation takes the project over, because only it knows its own ID.
  const otherHost = otherHostInfo(snapshot);
  const takeOver = async () => {
    try {
      await sendOrThrow(bridge, takeOverMessage(snapshot.state.workspaceRoot));
    } catch {
      flashNotice(t('app.connectHint'));
    }
  };

  const refreshSnapshot = useCallback(async (openedRoot?: string) => {
    if (selectingRef.current !== null) return;
    const generation = bindingRef.current;
    const poll = ++pollRef.current;
    try {
      const args: { workspaceRoot?: string; acceptActiveContextAfter?: string } =
        openedRoot ? { workspaceRoot: openedRoot } : isPicker ? {} : wsArg();
      if (!isPicker && !args.workspaceRoot) {
        args.acceptActiveContextAfter = acceptAfterRef.current;
      }
      const res = await bridge.callTool({
        name: 'app_get_snapshot',
        arguments: args,
      });
      // A poll sent before the panel (re)bound may name another project.
      if (generation !== bindingRef.current || poll <= appliedPollRef.current) return;
      if (res.isError && !(isPicker && res.structuredContent?.pickerState && res.structuredContent.state)) return;
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        // Worker completion is surfaced to the Orchestrator via the AGY native
        // background task (`node scripts/watch-worker.mjs`), not via chat bubbles.
        // The manual "Report" button still calls notifyOrchestratorForWorker.
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        if (args.workspaceRoot && snap.state.workspaceRoot !== args.workspaceRoot) return;
        if (!isPicker && blockedReasonRef.current && !args.workspaceRoot && snap.state.workspaceRoot) return;
        appliedPollRef.current = poll;
        applySnapshot(snap, true);
      }
    } catch {
      // Ignore transient poll errors
    } finally {
      if (generation === bindingRef.current) markHydrated();
    }
  }, [bridge, applySnapshot, wsArg, markHydrated, isPicker]);

  const notifyOrchestratorForWorker = useCallback(
    async (worker: WorkerRunMeta) => {
      const reports = reportingRef.current;
      if (reports.has(worker.workerId)) return;
      reports.add(worker.workerId);
      try {
        await sendOrThrow(bridge, workerReportMessage(worker, taskLabelRef.current));
      } catch {
        reports.delete(worker.workerId);
        flashNotice(t('session.sendError.generic'));
        return;
      }

      if (reports !== reportingRef.current) return;
      try {
        const ack = await bridge.callTool({
          name: 'app_ack_worker_event',
          arguments: { workerId: worker.workerId, finishedAt: worker.finishedAt ?? null, ...wsArg() },
        });
        if (ack.isError) throw new Error(ack.text);
        flashNotice(t('app.updateSent'));
      } catch {
        flashNotice(locale.startsWith('zh')
          ? '消息已送达，但状态确认失败，请勿重复发送。'
          : 'Message delivered, but status confirmation failed. Do not resend.');
        await refreshSnapshot();
      } finally {
        reports.delete(worker.workerId);
      }
    },
    [bridge, flashNotice, locale, refreshSnapshot, t, wsArg]
  );

  useEffect(() => {
    const applyTheme = ({ theme, variables, locale }: UiTheme) => {
      const root = document.documentElement;
      if (theme && !bridge.hostOwnsDocumentLanguage) {
        root.dataset.theme = theme;
        root.style.colorScheme = theme;
      }
      for (const [key, value] of Object.entries(variables ?? {})) {
        if (value !== undefined) root.style.setProperty(key, value);
      }
      if (locale) setHostRawLocale(locale);
    };
    const unsubscribeTheme = bridge.theme.subscribe(applyTheme);
    const unsubscribeResult = bridge.onToolResult(({ structuredContent: candidate }) => {
      if (!candidate || !candidate.state) return;
      if (Array.isArray(candidate.tasks) && Array.isArray(candidate.workers)) {
        applySnapshot(candidate as unknown as WorkstreamSnapshot);
        return;
      }
      if (!candidate.board) return;
      const brief = candidate as unknown as WorkstreamBrief;
      if (isPicker && (!brief.pickerState || brief.pickerState.bindingVersion < pickerVersion.current)) return;
      // 在请求全景前绑定简报指定的项目，作废此前在途的轮询和写入回调。
      const root = brief.state.workspaceRoot || null;
      advanceBinding();
      if (root !== boundWorkspaceRef.current || !root || (isPicker && brief.pickerState?.bindingVersion !== pickerVersion.current)) {
        resetBindingUi(brief.pickerState?.bindingVersion);
        setSnapshot({ ...createFallbackSnapshot(), pickerState: brief.pickerState, workspaceBlockedReason: brief.workspaceBlockedReason });
        setHydrated(false);
      }
      boundWorkspaceRef.current = root;
      confirmationRef.current = false;
      blockedReasonRef.current = brief.workspaceBlockedReason;
      setConnecting(false);
      void refreshSnapshot(root ?? undefined);
    });

    let disposed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    setConnectionFailed(false);
    bridge.connect()
      .then(() => {
        if (disposed) return;
        applyTheme(bridge.theme.read());
        if (bridge.pushesSnapshots) return;
        // Delay the first refresh so the open_workstream tool result
        // (delivered via onToolResult) can bind the workspace first; a
        // premature app_get_snapshot could otherwise clobber it.
        connectInitTimerRef.current = setTimeout(() => {
          connectInitTimerRef.current = null;
          if (!hydratedRef.current && !pollRef.current) void refreshSnapshot();
        }, 150);
        timer = setInterval(() => void refreshSnapshot(), 3000);
      })
      .catch(() => {
        if (disposed) return;
        if (bridge.pushesSnapshots) setConnectionFailed(true);
        else markHydrated(); // Standalone preview without an MCP host.
      });

    return () => {
      disposed = true;
      unsubscribeTheme();
      unsubscribeResult();
      if (timer) clearInterval(timer);
      if (connectClearTimerRef.current) clearTimeout(connectClearTimerRef.current);
      if (connectInitTimerRef.current) clearTimeout(connectInitTimerRef.current);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [bridge, connectAttempt, refreshSnapshot, applySnapshot, markHydrated, advanceBinding, isPicker, resetBindingUi]);

  // Once the owning project's workspaceRoot arrives (via /workstream ->
  // open_workstream -> snapshot), clear the connecting spinner.
  useEffect(() => {
    if (connecting && snapshot.state.workspaceRoot) {
      setConnecting(false);
      if (connectClearTimerRef.current) {
        clearTimeout(connectClearTimerRef.current);
        connectClearTimerRef.current = null;
      }
    }
  }, [connecting, snapshot.state.workspaceRoot]);

  const openBuiltinTab = (key: BuiltinTabKey, title: string) => {
    setTabs((prev) =>
      prev.some((t) => t.id === key) ? prev : [...prev, { id: key, kind: 'builtin', title }]
    );
    setActiveTabId(key);
  };

  const openAgentSession = (worker: WorkerRunMeta) => {
    const tabId = `agent:${worker.workerId}`;
    setTabs((prev) =>
      prev.some((t) => t.id === tabId)
        ? prev
        : [...prev, { id: tabId, kind: 'agent_session', workerId: worker.workerId, title: worker.title }]
    );
    setActiveTabId(tabId);
  };

  const closeTab = (id: string) => {
    if (id === 'tasks' || id === 'agents' || id === 'inbox') return;
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      if (idx < 0) return prev;
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        const fallback = next[Math.max(0, idx - 1)] || next[0];
        if (fallback) setActiveTabId(fallback.id);
      }
      return next;
    });
  };

  const handleOpenFile = async (absPath: string) => {
    const generation = bindingRef.current;
    try {
      const result = await bridge.openFile(absPath);
      if (isPicker && generation !== bindingRef.current) return;
      setFilePath(result === 'manual' ? absPath : null);
      if (result === 'copied') flashNotice(t('files.pathCopied'));
    } catch {
      if (!isPicker || generation === bindingRef.current) setFilePath(absPath);
    }
  };

  const handleOpenExternal = (url: string) => bridge.openExternal(url);

  // SettingsTab renders one row per detected CLI. Capture both command buttons
  // before their built-in browser clipboard handlers run.
  const handleSettingsCopy = (event: React.MouseEvent<HTMLDivElement>) => {
    const button = (event.target as Element).closest('.ws-cli-copy');
    const row = button?.closest('.ws-cli-row');
    if (!button || !row) return;
    event.stopPropagation();
    const rows = Array.from(event.currentTarget.querySelectorAll('.ws-cli-row'));
    const cli = snapshot.detectedClis[rows.indexOf(row)];
    const command = button.closest('.warn') ? cli?.loginCommand : cli?.installCommand;
    if (command) void bridge.copyText(command).catch(() => flashNotice(`⚠ ${t('settings.copyCmd')}: ${command}`));
  };

  const loadWorkerTranscript = useCallback(
    async (
      workerId: string
    ): Promise<{ worker: WorkerRunMeta; handoff: HandoffRecord | null; transcript: WorkerTranscript } | null> => {
      try {
        const res = await bridge.callTool({
          name: 'app_get_worker_transcript',
          arguments: { workerId, ...wsArg() },
        });
        if (!res.isError && res.structuredContent?.worker && res.structuredContent.transcript) {
          return res.structuredContent as unknown as {
            worker: WorkerRunMeta;
            handoff: HandoffRecord | null;
            transcript: WorkerTranscript;
          };
        }
      } catch {
        // Ignore
      }
      return null;
    },
    [bridge, wsArg]
  );

  const handleSendWorkerMessage = async (
    workerId: string,
    message: string,
    model?: string,
    reasoningEffort?: ReasoningEffort,
    serviceTier?: CodexServiceTier | null
  ) => {
    const res = await bridge.callTool({
      name: 'app_send_worker_message',
      arguments: { workerId, message, model, reasoningEffort, ...(serviceTier !== undefined && { serviceTier }), ...wsArg() },
    });
    // Tool errors resolve normally; throwing keeps the draft and shows the reason.
    if (res.isError) {
      throw new Error(res.text);
    }
    void refreshSnapshot();
    return res.structuredContent?.worker as WorkerRunMeta | undefined;
  };

  const loadPrs = useCallback(
    async (forceRefresh = false): Promise<{ repo: string | null; prs: PullRequestSummary[] }> => {
      const res = await bridge.callTool({
        name: 'app_list_prs',
        arguments: { forceRefresh, ...wsArg() },
      });
      if (res.isError || !Array.isArray(res.structuredContent?.prs)) {
        throw new Error(res.text || 'PR list unavailable');
      }
      return res.structuredContent as unknown as { repo: string | null; prs: PullRequestSummary[] };
    },
    [bridge, wsArg]
  );

  const handleMergePr = useCallback(
    async (prNumber: number, method: MergeMethodUi, deleteBranch: boolean, expectedRepo: string, expectedHeadOid: string) => {
      const res = await bridge.callTool({
        name: 'app_merge_pr',
        arguments: { prNumber, method, deleteBranch, expectedRepo, expectedHeadOid, ...wsArg() },
      });
      if (res.isError || res.structuredContent?.merged !== true) {
        throw new Error(res.text || 'Merge not confirmed');
      }
      await refreshSnapshot();
      return res.structuredContent;
    },
    [bridge, refreshSnapshot, wsArg]
  );

  const flushBufferedAnswers = useCallback(async () => {
    const scope = inboxRef.current;
    const items = bufferedAnswers;
    if (!bridge.canSendToOrchestrator || scope.sending || !items.length || scope.key !== inboxKey(snapshot.state)) return;
    scope.sending = true;
    scope.refused = false;
    const answers = items.filter(item => typeof item !== 'string');
    const messages = items.filter(item => typeof item === 'string');
    if (answers.length) messages.push(answersMessage(answers));
    try {
      await sendOrThrow(bridge, messages.join('\n\n'));
      if (scope !== inboxRef.current) return;
      // New answers may have arrived during the send.
      setBufferedAnswers(prev => prev.slice(items.length));
      flashNotice(items.length === 1 ? t('app.decisionSent') : t('app.decisionsSent', { count: items.length }));
    } catch {
      if (scope !== inboxRef.current) return;
      scope.refused = true;
      flashNotice(t('session.sendError.generic'));
    } finally {
      scope.sending = false;
    }
  }, [bridge, bufferedAnswers, flashNotice, t, snapshot.state]);

  // A failed send waits for "Send now", even if polling returns an empty Inbox.
  useEffect(() => {
    if (!bufferedAnswers.length || inboxRef.current.refused) return;
    const pending = snapshot.pendingQuestions.some(q => q.status === 'pending' &&
      !bufferedAnswers.some(item => typeof item !== 'string' && item.setId === q.id));
    if (!pending) void flushBufferedAnswers();
  }, [bufferedAnswers, snapshot.pendingQuestions, flushBufferedAnswers]);

  const runBackendMerge = async (
    set: PendingQuestionSet,
    reply: BufferedInboxAnswer,
    action: BackendAction
  ) => {
    if (mergeInFlightRef.current) return;
    const version = pickerVersion.current;
    const scope = inboxRef.current;
    mergeInFlightRef.current = true;
    setMergingSetId(set.id);
    const ws = wsArg();
    const accept = action.kind === 'accept';
    const prs = action.kind === 'pr' ? action.prNumbers.map((n) => '#' + n).join(', ') : taskLabelRef.current(action.taskId);
    const target = mergeAndVerifyTarget(action);
    // Computed before the pipeline runs, while the snapshot still matches the decision.
    const { answers } = reply;
    const rest = unhandledAnswers(action, set, answers, snapshot?.capabilities);
    const tellOrchestrator = async (text: string, notice: string) => {
      if (scope !== inboxRef.current) return;
      try {
        await sendOrThrow(bridge, text);
        if (scope === inboxRef.current) flashNotice(notice);
      } catch {
        if (scope !== inboxRef.current) return;
        scope.refused = true;
        setBufferedAnswers(prev => [...prev, text]);
        flashNotice(t('session.sendError.generic'));
      }
    };
    try {
      let res: MergeAndVerifyResult | undefined;
      let failure: string | null = null;
      try {
        const out = await bridge.callTool(
          {
            name: 'app_merge_and_verify',
            arguments: {
              ...target,
              method: 'squash',
              deleteBranch: true,
              verify: true,
              questionSetId: set.id,
              answers,
              ...ws,
            },
          },
          { timeout: MERGE_AND_VERIFY_TIMEOUT_MS }
        );
        res = out.structuredContent as unknown as MergeAndVerifyResult | undefined;
        if (out.isError || res?.ok !== true) {
          const text = out.text;
          failure = mergeFailureSummary(res, text || 'unknown error');
        }
      } catch (err) {
        failure = mergeFailureSummary(undefined, err instanceof Error ? err.message : String(err));
      }

      if (scope !== inboxRef.current) return;
      if (res?.staleApproval === true) {
        flashNotice(res.error || failure || 'Approval is still pending. Review the linked pull request.');
        await refreshSnapshot();
        return;
      }

      let recorded = failure === null;
      if (failure !== null) {
        // The pipeline may fail before persisting the answer, which would leave the card
        // approvable a second time. Re-writing the same answer is harmless.
        try {
          const saved = await bridge.callTool({
            name: 'app_answer_question',
            arguments: { questionSetId: set.id, answers, ...ws },
          });
          recorded = !saved.isError;
        } catch {
          // The next snapshot shows the card again if nothing was persisted.
        }
        if (scope !== inboxRef.current) return;
        if (bridge.canSendToOrchestrator) {
          await tellOrchestrator(
            `[Workstream] ${accept ? 'Auto-accept' : 'Auto-merge'} failed for ${prs}: ${failure}. Please inspect and resolve.`,
            t(accept ? 'app.acceptFailedFallback' : 'app.mergeFailedFallback')
          );
        } else {
          flashNotice(failure);
        }
      } else if (res?.needsPluginReload && bridge.canSendToOrchestrator) {
        const commit = res.headCommit ? ` (${res.headCommit})` : '';
        await tellOrchestrator(
          `[Workstream] ${accept ? 'Accepted' : 'Merged & verified'} ${prs}${commit}. Please reload plugin (RefreshMcpServers).`,
          accept ? t('app.accepted', { taskId: prs }) : t('app.mergeVerifiedReload', { prs })
        );
      } else {
        flashNotice(accept ? t('app.accepted', { taskId: prs }) : t('app.mergeVerified', { prs }));
      }
      if (scope !== inboxRef.current) return;
      if (recorded && rest.length > 0 && bridge.canSendToOrchestrator) {
        setBufferedAnswers(prev => [...prev, { ...reply, answers: rest }]);
      }
      await refreshSnapshot();
    } finally {
      if (version === pickerVersion.current) {
        mergeInFlightRef.current = false;
        setMergingSetId(null);
      }
    }
  };

  const handleAnswerQuestion = async (
    set: PendingQuestionSet,
    answers: Array<{ header: string; question: string; answer: string | string[] }>
  ) => {
    const scope = inboxRef.current;
    if (scope.key !== inboxKey(snapshot.state) || scope.submitting.has(set.id) ||
        bufferedAnswers.some(item => typeof item !== 'string' && item.setId === set.id)) return;
    scope.submitting.add(set.id);
    try {
      const reply: BufferedInboxAnswer = {
        setId: set.id, taskLabel: set.taskId ? taskLabelRef.current(set.taskId) : undefined, answers,
      };
      const action = resolveBackendAction(set, answers, snapshot);
      if (action) {
        await runBackendMerge(set, reply, action);
        return;
      }
      const result = await bridge.callTool({
        name: 'app_answer_question',
        arguments: { questionSetId: set.id, answers, ...wsArg() },
      });
      if (scope !== inboxRef.current) return;
      if (result.isError) {
        flashNotice(result.text || 'Answer rejected');
      } else if (!bridge.canSendToOrchestrator) {
        flashNotice(t('app.answerSaved'));
      } else {
        setBufferedAnswers(prev => [...prev, reply]);
        flashNotice(t('app.queuedReady', { count: bufferedAnswers.length + 1 }));
      }
      await refreshSnapshot();
    } catch (error) {
      if (scope === inboxRef.current) flashNotice(error instanceof Error ? error.message : String(error));
    } finally {
      scope.submitting.delete(set.id);
    }
  };

  const handleDismissAttention = async (id: string) => {
    await bridge.callTool({ name: 'app_dismiss_attention', arguments: { id, ...wsArg() } });
    await refreshSnapshot();
  };

  const handleInterrupt = async (workerId: string) => {
    await bridge.callTool({ name: 'app_interrupt_worker', arguments: { workerId, ...wsArg() } });
    flashNotice(t('app.workerStopped'));
    await refreshSnapshot();
  };

  const handleArchiveWorker = async (workerId: string, archived: boolean) => {
    await bridge.callTool({ name: 'app_archive_worker', arguments: { workerId, archived, ...wsArg() } });
    await refreshSnapshot();
  };

  const saveSettings = async (
    { kind, patch }: SettingsChange,
    success = t('app.settingsSaved')
  ) => {
    const workspaceRoot = snapshot.state.workspaceRoot || undefined;
    const matchesBinding = () => binding === bindingRef.current &&
      (workspaceRoot ?? null) === boundWorkspaceRef.current;
    if (!matchesBinding()) return;
    if (kind !== 'language' && (!workspaceRoot || !snapshot.state.initialized || snapshot.requiresProjectConfirmation)) return;

    const request = ++saveRef.current[kind];
    const current = () => matchesBinding() && request === saveRef.current[kind];
    if (kind === 'language') setUiLanguageOverride(patch.uiLanguage);
    if (kind === 'mode') setDelegationModeOverride(patch.delegationMode);
    if (kind === 'worker') setSaving(true);
    try {
      const res = await bridge.callTool({
        name: 'app_update_worker_profile',
        arguments: { ...patch, workspaceRoot },
      });
      if (!current()) return;
      if (!res || res.isError) throw new Error('Settings not saved');
      // Confirm immediately, even if the follow-up poll fails. Worker selections
      // are projected against available CLIs by the snapshot endpoint.
      if (kind !== 'worker') {
        setSnapshot((prev) => ({ ...prev, profiles: { ...prev.profiles, ...patch } }));
      }
      appliedPollRef.current = pollRef.current;
      flashNotice(success);
      void refreshSnapshot();
    } catch {
      if (current()) flashNotice(t('settings.saveFailed'));
    } finally {
      if (current()) {
        if (kind === 'language') setUiLanguageOverride(null);
        if (kind === 'mode') setDelegationModeOverride(null);
        if (kind === 'worker') setSaving(false);
      }
    }
  };

  const handleChangeLanguage = async (next: UiLanguagePreference) => {
    if (next === effectivePreference) return;
    const nextLocale = resolveEffectiveLocale(next, hostRawLocale).locale;
    await saveSettings(
      { kind: 'language', patch: { uiLanguage: next } },
      translate(nextLocale, 'app.settingsSaved')
    );
  };

  const handleChangeDelegationMode = async (mode: DelegationMode) => {
    if (mode !== effectiveDelegationMode) await saveSettings({ kind: 'mode', patch: { delegationMode: mode } });
  };

  const handleSaveProfile = async (profile: WorkerProfileSelection, roles: WorkstreamSnapshot['profiles']['roleOverrides']) => {
    await saveSettings({ kind: 'worker', patch: workerProfilePatch(profile, roles) });
  };

  const handleTriggerGitHubSync = async (opts?: { silent?: boolean; ifStaleMs?: number }) => {
    const args: { workspaceRoot?: string; ifStaleMs?: number } = { ...wsArg() };
    if (opts?.ifStaleMs !== undefined) args.ifStaleMs = opts.ifStaleMs;
    const result = await bridge.callTool({ name: 'app_trigger_github_sync', arguments: args });
    if (!opts?.silent) {
      const syncError = result.structuredContent?.syncError;
      if (typeof syncError === 'string' && syncError) flashNotice(syncError);
      else if (result.isError) flashNotice(result.text || 'GitHub sync failed');
      else flashNotice(t('app.githubSyncDone'));
    }
    await refreshSnapshot();
  };

  useEffect(() => {
    const { taskSource, githubProject } = snapshot.state;
    if (bridge.pushesSnapshots || activeTabId !== 'tasks' || taskSource !== 'github_project' || !githubProject.enabled) return;
    const timer = setInterval(() => {
      if (!document.hidden) {
        void bridge.callTool({
          name: 'app_trigger_github_sync',
          arguments: { ...wsArg(), ifStaleMs: 60_000 },
        }).catch(() => undefined);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, [bridge, activeTabId, snapshot.state.taskSource, snapshot.state.githubProject.enabled, wsArg]);

  const handleListGitHubProjects = useCallback(async () => {
    try {
      const res = await bridge.callTool({
        name: 'app_list_github_projects',
        arguments: wsArg(),
      });
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        return res.structuredContent as unknown as {
          owner: string | null;
          repo: string | null;
          projects: Array<{ number: number; title: string; url: string; closed: boolean }>;
        };
      }
    } catch {
      // Ignore
    }
    return { owner: null, repo: null, projects: [] };
  }, [bridge, wsArg]);

  const switchTaskSource = useCallback(
    async (name: string, args: Record<string, unknown>, done: string) => {
      const res = await bridge.callTool({ name, arguments: { ...args, ...wsArg() } });
      // Tool errors resolve normally, e.g. a worker started after the dialog opened.
      flashNotice(
        res.isError ? (res.text ?? '') : done
      );
      await refreshSnapshot();
    },
    [bridge, flashNotice, refreshSnapshot, wsArg]
  );

  const handleBindGitHubProject = useCallback(
    (projectNumber: number) =>
      switchTaskSource(
        'app_bind_github_project',
        { projectNumber },
        t('app.projectConnected', { number: projectNumber })
      ),
    [switchTaskSource, t]
  );

  const handleUnbindGitHubProject = useCallback(
    () => switchTaskSource('app_unbind_github_project', {}, t('app.projectDisconnected')),
    [switchTaskSource, t]
  );

  const handleInitWorkstream = async (workspaceRoot: string) => {
    const generation = advanceBinding();
    try {
      const res = await bridge.callTool({
        name: 'app_init_workstream',
        arguments: { workspaceRoot },
      });
      if (generation !== bindingRef.current) return;
      if (res.isError) throw new Error('Initialization failed');
      if (res.structuredContent && typeof res.structuredContent === 'object') {
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        applySnapshot(snap);
        if (snap.workspaceBlockedReason) return;
      }
      flashNotice(t('app.initDone'));
    } catch {
      if (generation === bindingRef.current) flashNotice(t('app.initFailed'));
    }
  };

  const handleConnectCurrentProject = useCallback(async () => {
    if (!bridge.canSendToOrchestrator) {
      flashNotice(t('app.connectHint'));
      return;
    }
    // The gate moves to now so only an active-context.json written by the
    // /workstream turn (or a later message) can bind this panel.
    acceptAfterRef.current = new Date().toISOString();
    const generation = advanceBinding();
    setConnecting(true);
    try {
      await sendOrThrow(bridge, '/workstream');
    } catch {
      if (generation !== bindingRef.current) return;
      setConnecting(false);
      flashNotice(t('app.connectHint'));
      return;
    }
    if (generation !== bindingRef.current) return;
    // Clear `connecting` once the owning project's workspaceRoot arrives, or
    // after a fallback timeout so the button does not stay disabled forever.
    const clearTimer = setTimeout(() => setConnecting(false), 6000);
    connectClearTimerRef.current = clearTimer;
  }, [bridge, advanceBinding, flashNotice, t]);

  const picker = snapshot.pickerState;
  const hiddenSource = picker?.blockingSources.find(source => source !== snapshot.state.taskSource);
  const changeProject = async (workspaceRoot?: string) => {
    if (!picker || picker.locked || switching) return;
    const from = picker.selectedWorkspaceRoot;
    let switchNotice: { version: number; text: string } | undefined;
    setSwitching(true);
    const generation = bindingRef.current;
    selectingRef.current = generation;
    try {
      const result = await bridge.callTool({
        name: workspaceRoot ? 'select_project' : 'disconnect_project',
        arguments: { expectedVersion: picker.bindingVersion, ...(workspaceRoot && { workspaceRoot }) },
      });
      if (generation !== bindingRef.current) return;
      const version = result.structuredContent?.bindingVersion;
      if (result.isError || typeof version !== 'number') {
        flashNotice(t(result.structuredContent?.code === 'version_conflict' ? 'picker.conflict' : 'app.bindProjectFailed'));
      } else if (version === picker.bindingVersion) {
        setPickerPath('');
      } else {
        const selected = result.structuredContent?.workspaceRoot;
        const to = typeof selected === 'string' ? selected : workspaceRoot ?? null;
        if (from && to && from !== to) switchNotice = { version, text: t('picker.switched', { from, to }) };
        // 即使拉取新项目失败，也不再展示旧项目及其草稿。
        const empty = createFallbackSnapshot();
        empty.profiles.uiLanguage = snapshot.profiles.uiLanguage;
        empty.pickerState = {
          bindingVersion: version,
          selectedWorkspaceRoot: to,
          busyCount: 0, unreviewedCount: 0, locked: false, lockReason: null, blockingSources: [],
        };
        applySnapshot(empty);
      }
    } catch {
      flashNotice(t('app.bindProjectFailed'));
    } finally {
      selectingRef.current = null;
      await refreshSnapshot();
      setSwitching(false);
    }
    if (!switchNotice || switchNotice.version !== pickerVersion.current) return;
    try {
      if (bridge.canSendToOrchestrator && await bridge.sendToOrchestrator(switchNotice.text)) return;
    } catch {
      // 项目已切换，发送失败时保留原文供用户转达。
    }
    if (switchNotice.version === pickerVersion.current) setPickerRelay(switchNotice.text);
  };

  const handleBindKnownProject = useCallback(
    async (workspaceRoot: string) => {
      const generation = advanceBinding();
      selectingRef.current = generation;
      try {
        const res = await bridge.callTool({
          name: 'app_get_snapshot',
          arguments: { workspaceRoot },
        });
        if (generation !== bindingRef.current) return;
        const snap = res.structuredContent as unknown as WorkstreamSnapshot;
        if (res.isError || snap?.state.workspaceRoot !== workspaceRoot) throw new Error('Snapshot not loaded');
        applySnapshot(snap);
      } catch {
        if (generation === bindingRef.current) flashNotice(t('app.bindProjectFailed'));
      } finally {
        if (selectingRef.current === generation) selectingRef.current = null;
      }
    },
    [bridge, advanceBinding, applySnapshot, flashNotice, t]
  );

  const handleDisconnectProject = useCallback(() => {
    // Panel-side only: clear the lock so the connect card returns, and move
    // the acceptance gate to now so neither the previous project's snapshots
    // nor its pre-existing active-context.json can rebind the panel.
    advanceBinding();
    initializedRef.current = false;
    confirmationRef.current = false;
    resetBindingUi();
    blockedReasonRef.current = undefined;
    acceptAfterRef.current = new Date().toISOString();
    setSnapshot((prev) => {
      const next = createFallbackSnapshot();
      next.profiles.uiLanguage = prev.profiles.uiLanguage;
      return next;
    });
    void refreshSnapshot();
  }, [advanceBinding, resetBindingUi, refreshSnapshot]);

  const handleRefreshClis = async (opts?: { silent?: boolean }) => {
    await bridge.callTool({ name: 'app_detect_clis', arguments: {} });
    await refreshSnapshot();
    if (!opts?.silent) flashNotice(t('app.clisRescanned'));
  };

  const handleRefreshCliStatus = async () => {
    await bridge.callTool({ name: 'app_refresh_cli_status', arguments: {} });
    await refreshSnapshot();
    flashNotice(t('app.cliStatusRefreshed'));
  };

  const handleInstallCli = async (provider: WorkerProvider) => {
    try {
      await bridge.callTool({
        name: 'app_install_cli',
        arguments: { provider, ...wsArg() },
      });
      flashNotice(t('app.cliInstalling', { cli: provider }));
    } catch {
      flashNotice(t('app.cliInstallFailed', { cli: provider }));
    }
    await refreshSnapshot();
  };

  const inboxCount =
    snapshot.pendingQuestions.filter((q) => q.status === 'pending').length +
    snapshot.attentionItems.filter((a) => !a.dismissed).length;
  const { runningCount, waitingCount } = useMemo(() => countActiveAgents(snapshot), [snapshot]);

  const workerMetaById = new Map(
    snapshot.workers.map((w) => [w.workerId, { provider: w.provider, running: w.status === 'running' }])
  );

  const wave = useMemo(() => getWaveState(snapshot), [snapshot]);
  const activeTab: DynamicTab = embeddedTab && !nested
    ? { id: embeddedTab, kind: 'builtin', title: embeddedTab }
    : tabs.find((t) => t.id === activeTabId) || tabs[0];
  const showWave = activeTab.kind !== 'agent_session' && wave.visible;
  const showProjectGate =
    hydrated &&
    activeTab.kind !== 'agent_session' && activeTab.id !== 'settings' &&
    (!snapshot.state.workspaceRoot || snapshot.state.initialized === false);

  return (
    <I18nProvider rawLocale={effectiveRawLocale}>
    <div className="ws-shell" lang={locale} data-wave={showWave ? 'on' : undefined}>
      {isPicker && picker && (
        <form className="ws-picker" onSubmit={event => {
          event.preventDefault();
          if (pickerPath.trim()) void changeProject(pickerPath.trim());
        }}>
          <select aria-label={t('settings.project')} disabled={switching || picker.locked}
            value="" onChange={event => void changeProject(event.target.value)}>
            <option value="" disabled>{picker.selectedWorkspaceRoot || t('picker.select')}</option>
            {snapshot.knownProjects?.filter(p => p.workspaceRoot !== picker.selectedWorkspaceRoot).map(p =>
              <option key={p.workspaceRoot} value={p.workspaceRoot}>{p.title} · {p.workspaceRoot}</option>)}
          </select>
          {picker.selectedWorkspaceRoot && (
            <button type="button" className="ws-btn ws-btn-sm" disabled={switching || picker.locked}
              onClick={() => void changeProject()}>{t('settings.disconnect')}</button>
          )}
          <input aria-label={t('picker.path')} placeholder={t('picker.path')} value={pickerPath}
            disabled={switching || picker.locked} onChange={event => setPickerPath(event.target.value)} />
          <button className="ws-btn ws-btn-sm" disabled={switching || picker.locked || !pickerPath.trim()}>
            {t('picker.select')}
          </button>
          {picker.locked && (
            <div role="status">
              {t('picker.locked', { busy: picker.busyCount, review: picker.unreviewedCount })}
              {hiddenSource && ' ' + t('picker.hidden', {
                source: t(hiddenSource === 'native' ? 'settings.taskSource.native' : 'settings.githubProject'),
              })}
            </div>
          )}
        </form>
      )}
      {isPicker && pickerRelay && (
        <div className="ws-inline-callout ws-picker-relay">
          <label>
            {t('picker.relay')}
            <textarea ref={relayText} readOnly value={pickerRelay} onFocus={e => e.target.select()} />
          </label>
          <button type="button" className="ws-btn ws-btn-sm" onClick={async () => {
            try {
              await bridge.copyText(pickerRelay);
              flashNotice(t('picker.copied'));
            } catch {
              relayText.current?.select();
            }
          }}>{t('picker.copy')}</button>
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => setPickerRelay('')}>{t('files.close')}</button>
        </div>
      )}
      {nested && (
        <div className="ws-inline-callout">
          <button className="ws-btn ws-btn-sm" onClick={() => setActiveTabId('tasks')}>
            ← {t(`tab.${embeddedTab}`)}
          </button>
          {activeTab.kind === 'agent_session' ? activeTab.title : t('tab.settings')}
        </div>
      )}
      {!embeddedTab && <TabBar
        tabs={tabs}
        activeTabId={activeTabId}
        runningCount={runningCount}
        waitingCount={waitingCount}
        inboxCount={inboxCount}
        workerMetaById={workerMetaById}
        onSelect={setActiveTabId}
        onOpenBuiltin={openBuiltinTab}
        onCloseTab={closeTab}
      />}

      {notice && (
        <div className={`ws-toast-layer${showWave ? ' above-dock' : ''}`}>
          <div className="ws-toast" role="status" aria-live="polite">
            <span className="ws-toast-icon">
              <IconCheck />
            </span>
            <span>{notice}</span>
          </div>
        </div>
      )}

      {filePath && (
        <div className="ws-inline-callout">
          <input aria-label={t('files.copyablePath')} readOnly value={filePath} onFocus={e => e.target.select()} />
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => setFilePath(null)}>{t('files.close')}</button>
        </div>
      )}

      {otherHost && activeTab.kind !== 'agent_session' && (
        <div className="ws-inline-callout ws-take-over">
          <span className="ws-inline-callout-text">
            <AgentBrandIcon provider={otherHost.provider} size={14} />
            <span className="ws-take-over-text">{t('takeOver.by', { host: otherHost.name })}</span>
          </span>
          <button type="button" className="ws-btn ws-btn-sm" onClick={() => void takeOver()}>{t('takeOver.action')}</button>
        </div>
      )}

      <main key={isPicker ? binding + activeTab.id : activeTab.id} className="ws-content">
        {connectionFailed ? (
          <div className="ws-card ws-gate-center" role="alert">
            <div className="ws-card-title">{t('app.bindProjectFailed')}</div>
            <button type="button" className="ws-btn primary" onClick={() => setConnectAttempt(n => n + 1)}>
              {t('settings.retry')}
            </button>
          </div>
        ) : !hydrated && activeTab.kind !== 'agent_session' ? (
          <div className="ws-empty">{t('app.loading')}</div>
        ) : showProjectGate ? (
          <div className="ws-pane-pad">
            {snapshot.workspaceBlockedReason ? (
              <div className="ws-card ws-gate-center">
                <div className="ws-card-title">
                  {t('app.nonProjectTitle')}
                </div>
                <div className="ws-description">
                  {t('app.nonProjectDesc')}
                </div>
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => openBuiltinTab('settings', t('tab.settings'))}
                >
                  {t('session.openSettings')}
                </button>
              </div>
            ) : isPicker && !snapshot.state.workspaceRoot ? (
              <div className="ws-empty">{t(switching ? 'app.loading' : picker?.selectedWorkspaceRoot ? 'picker.invalid' : 'picker.start')}</div>
            ) : !snapshot.state.workspaceRoot ? (
              <>
                <div className="ws-card">
                  <div className="ws-card-title">
                    {t('app.connectTitle')}
                  </div>
                  <div className="ws-description">
                    {t('app.connectDesc')}
                  </div>
                  <button
                    type="button"
                    className="ws-btn primary"
                    disabled={connecting}
                    onClick={() => void handleConnectCurrentProject()}
                  >
                    {connecting ? t('app.connecting') : t('app.connect')}
                  </button>
                </div>
                <KnownProjectList
                  title={t('app.knownProjects')}
                  projects={snapshot.knownProjects ?? []}
                  onSelect={(workspaceRoot) => void handleBindKnownProject(workspaceRoot)}
                />
              </>
            ) : (
              <div className="ws-card">
                <div className="ws-card-title">
                  {t('app.initTitle')}
                </div>
                <div className="ws-description">
                  {snapshot.state.title}
                </div>
                <div className="ws-mono ws-gate-path">
                  {snapshot.state.workspaceRoot}
                </div>
                <button
                  type="button"
                  className="ws-btn primary"
                  onClick={() => void handleInitWorkstream(snapshot.state.workspaceRoot)}
                >
                  {t('app.init')}
                </button>
              </div>
            )}
          </div>
        ) : activeTab.kind === 'agent_session' ? (
          <AgentSessionTab
            workerId={activeTab.workerId}
            snapshot={snapshot}
            loadTranscript={loadWorkerTranscript}
            onSendMessage={handleSendWorkerMessage}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
            onJumpToTask={() => {
              openBuiltinTab('tasks', t('tab.tasks'));
              onNavigate?.('tasks');
            }}
            onOpenSettings={() => openBuiltinTab('settings', t('tab.settings'))}
            onInstallCli={handleInstallCli}
          />
        ) : activeTab.id === 'tasks' ? (
          <TasksTab
            key={JSON.stringify([snapshot.state.workspaceRoot, snapshot.state.taskSource, snapshot.state.githubProject.projectId])}
            snapshot={snapshot}
            onOpenFile={handleOpenFile}
            onOpenExternal={handleOpenExternal}
            onOpenAgentSession={openAgentSession}
            githubSyncing={Boolean(snapshot.state.githubProject.syncing)}
            controlledStatusKeys={controlledStatusKeys as readonly TaskStatus[] | undefined}
            controlledExcludedStatusKeys={controlledExcludedStatusKeys as readonly TaskStatus[] | undefined}
            onControlledStatusesChange={onControlledStatusesChange}
          />
        ) : activeTab.id === 'agents' ? (
          <AgentsTab
            snapshot={snapshot}
            onOpenSession={openAgentSession}
            onInterrupt={handleInterrupt}
            onNotifyOrchestrator={notifyOrchestratorForWorker}
            onArchiveWorker={handleArchiveWorker}
            onOpenSettings={() => openBuiltinTab('settings', t('tab.settings'))}
          />
        ) : activeTab.id === 'prs' ? (
          <PrsTab
            key={JSON.stringify([binding, snapshot.state.workspaceRoot, snapshot.state.githubProject.owner,
              snapshot.state.githubProject.repo, snapshot.state.githubProject.projectId, snapshot.capabilities?.githubOrigin])}
            loadPrs={loadPrs}
            onOpenExternal={handleOpenExternal}
            onMergePr={handleMergePr}
            confirmReviewedHead={confirmReviewedHead}
          />
        ) : activeTab.id === 'files' ? (
          <FilesTab snapshot={snapshot} onOpenFile={handleOpenFile} />
        ) : activeTab.id === 'inbox' ? (
          <InboxTab
            snapshot={snapshot}
            onAnswerQuestion={handleAnswerQuestion}
            onDismissAttention={handleDismissAttention}
            onOpenFile={handleOpenFile}
            bufferedCount={bufferedAnswers.length}
            onFlushBuffered={() => void flushBufferedAnswers()}
            mergingSetId={mergingSetId}
          />
        ) : (
          <div className="ws-pane-pad" onClickCapture={handleSettingsCopy}>
            <SettingsTab
              key={binding}
              snapshot={snapshot}
              hostLocale={hostRawLocale}
              uiLanguage={effectivePreference}
              onChangeLanguage={handleChangeLanguage}
              delegationMode={effectiveDelegationMode}
              onChangeDelegationMode={handleChangeDelegationMode}
              onSaveProfile={handleSaveProfile}
              onTriggerGitHubSync={handleTriggerGitHubSync}
              onRefreshClis={handleRefreshClis}
              onRefreshCliStatus={handleRefreshCliStatus}
              onInstallCli={handleInstallCli}
              onListGitHubProjects={handleListGitHubProjects}
              onBindGitHubProject={handleBindGitHubProject}
              onUnbindGitHubProject={handleUnbindGitHubProject}
              onDisconnectProject={isPicker ? undefined : handleDisconnectProject}
              onSelectKnownProject={isPicker ? undefined : (root) => void handleBindKnownProject(root)}
              saving={saving}
            />
          </div>
        )}
      </main>

      {showWave && <MilestoneBar wave={wave} taskLabel={taskLabelRef.current} onOpenAgentSession={openAgentSession} />}
    </div>
    </I18nProvider>
  );
}
