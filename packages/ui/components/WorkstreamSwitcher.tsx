import { useEffect, useRef, useState } from 'react';
import type { UiHostBridge, UiToolResult } from '../bridge/types';
import { useI18n, type MessageKey } from '../i18n';
import type { WorkstreamSnapshot, WorkstreamSummary } from '../types';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
type BridgeClient = Pick<UiHostBridge, 'callTool'>;

export interface WorkstreamRequestScope {
  workspaceRoot: string;
  bindingVersion?: number;
  bindingToken?: string | number;
  workstreamId: string;
}

interface WorkstreamSwitcherProps {
  snapshot: WorkstreamSnapshot;
  bridge: BridgeClient;
  onSnapshot?: (snapshot: WorkstreamSnapshot) => boolean | void;
  onRefresh?: () => boolean | void;
  onNotice?: (message: string) => void;
  /** Changes when the owning panel rebinds or disconnects. */
  bindingToken?: string | number;
  /** Desktop's left rail owns the active workstream when the sidebar is embedded. */
  embedded?: boolean;
}

function isSnapshot(value: unknown): value is WorkstreamSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<WorkstreamSnapshot>;
  return Boolean(candidate.state && typeof candidate.state === 'object' &&
    (Array.isArray(candidate.tasks) || Array.isArray(candidate.workers)));
}

export function snapshotFromToolResult(result: UiToolResult | undefined): WorkstreamSnapshot | null {
  return isSnapshot(result?.structuredContent) ? result.structuredContent : null;
}

export function describeWorkstreamError(
  message: string | undefined,
  t: Translate,
  fallbackName?: string
): string {
  const text = (message ?? '').trim();
  if (/running or pending|Cannot switch workstreams/i.test(text)) {
    return t('workstream.busy');
  }
  const duplicate = /workstream named "([^"]+)" already exists/i.exec(text);
  if (duplicate) return t('workstream.error.duplicate', { name: duplicate[1] });
  if (/already exists/i.test(text)) {
    return t('workstream.error.duplicate', { name: fallbackName || '' });
  }
  if (/must not be empty|name is required/i.test(text)) return t('workstream.error.empty');
  return t('workstream.error.failed', { message: text || '—' });
}

interface WorkstreamCreateDialogProps {
  workstreams: ReadonlyArray<Pick<WorkstreamSummary, 'id' | 'name'>>;
  workspaceRoot: string;
  bridge: BridgeClient;
  onCreated: (snapshot: WorkstreamSnapshot | null, name: string) => void;
  onCancel: () => void;
  requestScope?: () => WorkstreamRequestScope;
  isRequestCurrent?: (scope: WorkstreamRequestScope) => boolean;
}

export function WorkstreamCreateDialog({
  workstreams,
  workspaceRoot,
  bridge,
  onCreated,
  onCancel,
  requestScope,
  isRequestCurrent,
}: WorkstreamCreateDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [activate, setActivate] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t('workstream.error.empty'));
      return;
    }
    if (workstreams.some((stream) => stream.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setError(t('workstream.error.duplicate', { name: trimmed }));
      return;
    }
    const scope = requestScope?.() ?? { workspaceRoot, workstreamId: '' };
    setSubmitting(true);
    setError(null);
    try {
      const res = await bridge.callTool({
        name: 'app_create_workstream',
        arguments: {
          name: trimmed,
          ...(description.trim() ? { description: description.trim() } : {}),
          activate,
          ...(workspaceRoot ? { workspaceRoot } : {}),
        },
      });
      if (!mounted.current) return;
      if (isRequestCurrent && !isRequestCurrent(scope)) {
        setSubmitting(false);
        return;
      }
      if (res.isError) {
        setError(describeWorkstreamError(res.text, t, trimmed));
        setSubmitting(false);
        return;
      }
      const next = snapshotFromToolResult(res);
      if (next && (next.state.workspaceRoot !== scope.workspaceRoot ||
          (scope.bindingVersion !== undefined && next.pickerState?.bindingVersion !== scope.bindingVersion))) {
        setSubmitting(false);
        return;
      }
      onCreated(next, trimmed);
    } catch (err) {
      if (!mounted.current) return;
      if (isRequestCurrent && !isRequestCurrent(scope)) {
        setSubmitting(false);
        return;
      }
      setError(describeWorkstreamError(err instanceof Error ? err.message : String(err), t, trimmed));
      setSubmitting(false);
    }
  };

  return (
    <form
      className="ws-workstream-dialog"
      role="dialog"
      aria-modal="false"
      aria-labelledby="ws-workstream-dialog-title"
      onSubmit={(event) => void submit(event)}
    >
      <h3 className="ws-workstream-dialog-title" id="ws-workstream-dialog-title">
        {t('workstream.create.title')}
      </h3>
      <div className="ws-field">
        <label className="ws-label" htmlFor="ws-workstream-name">{t('workstream.create.name')}</label>
        <input
          id="ws-workstream-name"
          className="ws-workstream-input"
          autoFocus
          value={name}
          disabled={submitting}
          placeholder={t('workstream.create.namePlaceholder')}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="ws-field">
        <label className="ws-label" htmlFor="ws-workstream-description">
          {t('workstream.create.description')}
        </label>
        <textarea
          id="ws-workstream-description"
          className="ws-workstream-input ws-workstream-description"
          rows={2}
          value={description}
          disabled={submitting}
          placeholder={t('workstream.create.descriptionPlaceholder')}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <label className="ws-workstream-activate">
        <input
          type="checkbox"
          checked={activate}
          disabled={submitting}
          onChange={(event) => setActivate(event.target.checked)}
        />
        <span>{t('workstream.create.activate')}</span>
      </label>
      {error && (
        <div className="ws-workstream-error" role="alert">{error}</div>
      )}
      <div className="ws-workstream-dialog-actions">
        <button type="button" className="ws-btn" disabled={submitting} onClick={onCancel}>
          {t('workstream.create.cancel')}
        </button>
        <button type="submit" className="ws-btn primary" disabled={submitting}>
          {submitting ? t('workstream.create.creating') : t('workstream.create.submit')}
        </button>
      </div>
    </form>
  );
}

export function WorkstreamSwitcher({
  snapshot,
  bridge,
  onSnapshot,
  onRefresh,
  onNotice,
  bindingToken,
  embedded,
}: WorkstreamSwitcherProps) {
  const { t } = useI18n();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const latest = useRef({ snapshot, bindingToken });
  latest.current = { snapshot, bindingToken };
  const requestSeq = useRef(0);
  const workspaceRoot = snapshot.state.workspaceRoot;
  const listed = snapshot.workstreams ?? [];
  const active = snapshot.workstream ?? listed.find((stream) => stream.active);
  const editable = Boolean(workspaceRoot) && snapshot.state.initialized === true &&
    !snapshot.requiresProjectConfirmation;
  const scopeKey = [
    workspaceRoot,
    snapshot.pickerState?.bindingVersion ?? '',
    bindingToken ?? '',
    snapshot.workstream?.id ?? '',
    snapshot.state.initialized === true,
    Boolean(snapshot.requiresProjectConfirmation),
  ].join('\0');
  useEffect(() => {
    requestSeq.current += 1;
    setSwitching(false);
    setError(null);
    setCreating(false);
  }, [scopeKey]);

  const currentScope = (): WorkstreamRequestScope => {
    const current = latest.current.snapshot;
    return {
      workspaceRoot: current.state.workspaceRoot,
      bindingVersion: current.pickerState?.bindingVersion,
      bindingToken: latest.current.bindingToken,
      workstreamId: current.workstream?.id ?? '',
    };
  };
  const isScopeCurrent = (scope: WorkstreamRequestScope) => {
    const { snapshot: current, bindingToken: currentToken } = latest.current;
    return current.state.workspaceRoot === scope.workspaceRoot &&
      current.pickerState?.bindingVersion === scope.bindingVersion &&
      currentToken === scope.bindingToken &&
      (current.workstream?.id ?? '') === scope.workstreamId &&
      current.state.initialized === true &&
      !current.requiresProjectConfirmation;
  };

  if (embedded || !editable || !workspaceRoot || !active) return null;

  const streams = listed.length > 0
    ? listed
    : [{
        id: active.id,
        name: active.name,
        active: true,
        createdAt: '',
        updatedAt: '',
        incompleteTasks: 0,
        completedTasks: 0,
        totalTasks: 0,
        runningWorkers: 0,
      }];
  const multi = streams.length > 1;

  const switchTo = async (workstreamId: string, name: string) => {
    if (switching || workstreamId === active.id) return;
    const request = ++requestSeq.current;
    const scope = currentScope();
    setSwitching(true);
    setError(null);
    try {
      const res = await bridge.callTool({
        name: 'app_switch_workstream',
        arguments: { workstreamId, ...(scope.workspaceRoot ? { workspaceRoot: scope.workspaceRoot } : {}) },
      });
      if (request !== requestSeq.current || !isScopeCurrent(scope)) return;
      if (res.isError) {
        setError(describeWorkstreamError(res.text, t, name));
        return;
      }
      const next = snapshotFromToolResult(res);
      if (next && (next.state.workspaceRoot !== scope.workspaceRoot ||
          (scope.bindingVersion !== undefined && next.pickerState?.bindingVersion !== scope.bindingVersion))) {
        return;
      }
      if (next) {
        if (onSnapshot?.(next) === false) return;
      } else if (onRefresh?.() === false) {
        return;
      }
      onNotice?.(t('workstream.switched', { name }));
    } catch (err) {
      if (request !== requestSeq.current || !isScopeCurrent(scope)) return;
      setError(describeWorkstreamError(err instanceof Error ? err.message : String(err), t, name));
    } finally {
      if (request === requestSeq.current) setSwitching(false);
    }
  };

  const created = (next: WorkstreamSnapshot | null, name: string) => {
    const scope = currentScope();
    if (!isScopeCurrent(scope)) return;
    if (next && (next.state.workspaceRoot !== scope.workspaceRoot ||
        (scope.bindingVersion !== undefined && next.pickerState?.bindingVersion !== scope.bindingVersion))) return;
    setCreating(false);
    setError(null);
    if (next) {
      if (onSnapshot?.(next) === false) return;
    } else if (onRefresh?.() === false) {
      return;
    }
    onNotice?.(t('workstream.created', { name }));
  };

  return (
    <div className="ws-workstream-switcher" data-workstream-count={streams.length}>
      <div className="ws-workstream-row">
        <span className="ws-workstream-label">{t('workstream.label')}</span>
        {multi ? (
          <select
            className="ws-workstream-select"
            aria-label={t('workstream.label')}
            value={active.id}
            disabled={switching}
            onChange={(event) => {
              const next = streams.find((stream) => stream.id === event.target.value);
              if (next) void switchTo(next.id, next.name);
            }}
          >
            {streams.map((stream) => (
              <option key={stream.id} value={stream.id}>{stream.name}</option>
            ))}
          </select>
        ) : (
          <span
            className="ws-workstream-current"
            title={active.description || active.name}
          >
            {active.name}
          </span>
        )}
        <button
          type="button"
          className="ws-workstream-new ws-btn ws-btn-sm"
          disabled={switching || creating}
          onClick={() => {
            setError(null);
            setCreating(true);
          }}
        >
          {t('workstream.new')}
        </button>
      </div>
      {switching && (
        <div className="ws-workstream-status" role="status">{t('workstream.switching')}</div>
      )}
      {error && !creating && (
        <div className="ws-workstream-error" role="alert">{error}</div>
      )}
      {creating && (
        <WorkstreamCreateDialog
          workstreams={streams}
          workspaceRoot={workspaceRoot}
          bridge={bridge}
          requestScope={currentScope}
          isRequestCurrent={isScopeCurrent}
          onCreated={created}
          onCancel={() => setCreating(false)}
        />
      )}
    </div>
  );
}
