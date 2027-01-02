import { useState } from 'react';
import type { UiHostBridge, UiToolResult } from '../bridge/types';
import { useI18n, type MessageKey } from '../i18n';
import type { WorkstreamSnapshot, WorkstreamSummary } from '../types';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
type BridgeClient = Pick<UiHostBridge, 'callTool'>;

interface WorkstreamSwitcherProps {
  snapshot: WorkstreamSnapshot;
  bridge: BridgeClient;
  onSnapshot?: (snapshot: WorkstreamSnapshot) => void;
  onRefresh?: () => void;
  onNotice?: (message: string) => void;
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
}

export function WorkstreamCreateDialog({
  workstreams,
  workspaceRoot,
  bridge,
  onCreated,
  onCancel,
}: WorkstreamCreateDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [activate, setActivate] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      if (res.isError) {
        setError(describeWorkstreamError(res.text, t, trimmed));
        setSubmitting(false);
        return;
      }
      onCreated(snapshotFromToolResult(res), trimmed);
    } catch (err) {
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
  embedded,
}: WorkstreamSwitcherProps) {
  const { t } = useI18n();
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  if (embedded) return null;
  const workspaceRoot = snapshot.state.workspaceRoot;
  const listed = snapshot.workstreams ?? [];
  const active = snapshot.workstream ?? listed.find((stream) => stream.active);
  if (!workspaceRoot || !active) return null;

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
    setSwitching(true);
    setError(null);
    try {
      const res = await bridge.callTool({
        name: 'app_switch_workstream',
        arguments: { workstreamId, ...(workspaceRoot ? { workspaceRoot } : {}) },
      });
      if (res.isError) {
        setError(describeWorkstreamError(res.text, t, name));
        return;
      }
      const next = snapshotFromToolResult(res);
      if (next) onSnapshot?.(next);
      else onRefresh?.();
      onNotice?.(t('workstream.switched', { name }));
    } catch (err) {
      setError(describeWorkstreamError(err instanceof Error ? err.message : String(err), t, name));
    } finally {
      setSwitching(false);
    }
  };

  const created = (next: WorkstreamSnapshot | null, name: string) => {
    setCreating(false);
    setError(null);
    if (next) onSnapshot?.(next);
    else onRefresh?.();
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
          onCreated={created}
          onCancel={() => setCreating(false)}
        />
      )}
    </div>
  );
}
