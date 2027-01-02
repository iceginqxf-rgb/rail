import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { UiHostBridge, UiToolResult } from '../bridge/types';
import { useI18n, type MessageKey } from '../i18n';
import type { ActiveWorkstreamInfo, WorkstreamSnapshot, WorkstreamSummary } from '../types';
import { IconClose } from './Icons';

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string;
type BridgeClient = Pick<UiHostBridge, 'callTool'>;

export interface WorkstreamRequestScope {
  workspaceRoot: string;
  bindingVersion?: number;
  bindingToken?: string | number;
  workstreamId: string;
}

export interface WorkstreamCreateInput {
  name: string;
  description: string;
  activate: boolean;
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
  submitting: boolean;
  error: string | null;
  onSubmit: (input: WorkstreamCreateInput) => void | Promise<unknown>;
  onCancel: () => void;
  onDismissError?: () => void;
}

export function WorkstreamCreateDialog({
  submitting,
  error,
  onSubmit,
  onCancel,
  onDismissError,
}: WorkstreamCreateDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [activate, setActivate] = useState(true);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const pressedBackdrop = useRef(false);

  // Mount-only: showModal() makes the rest of the page inert and traps focus.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
      document.querySelector<HTMLButtonElement>('.ws-plus-wrap > button')?.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || submitting) return;
      event.preventDefault();
      event.stopPropagation();
      onCancel();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onCancel, submitting]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    void onSubmit({ name, description, activate });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type === 'checkbox') return;
    event.preventDefault();
    if (!submitting) formRef.current?.requestSubmit();
  };

  return (
    <dialog
      ref={dialogRef}
      className="ws-workstream-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ws-workstream-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting) onCancel();
      }}
      onMouseDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdrop.current && event.target === event.currentTarget && !submitting) onCancel();
        pressedBackdrop.current = false;
      }}
    >
      <form
        ref={formRef}
        className="ws-workstream-dialog-form"
        onSubmit={submit}
        onKeyDown={handleKeyDown}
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
          <div className="ws-workstream-error ws-workstream-dialog-error" role="alert">
            <span className="ws-workstream-error-text">{error}</span>
            {onDismissError && (
              <button
                type="button"
                className="ws-workstream-error-dismiss"
                data-action="dismiss-workstream-error"
                aria-label={t('files.close')}
                title={t('files.close')}
                onClick={onDismissError}
              >
                <IconClose />
              </button>
            )}
          </div>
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
    </dialog>
  );
}

export function WorkstreamErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="ws-workstream-error ws-workstream-error-banner" role="alert">
      <span className="ws-workstream-error-text">{message}</span>
      <button
        type="button"
        className="ws-workstream-error-dismiss"
        data-action="dismiss-workstream-error"
        aria-label={t('files.close')}
        title={t('files.close')}
        onClick={onDismiss}
      >
        <IconClose />
      </button>
    </div>
  );
}

export interface WorkstreamControllerOptions {
  snapshot: WorkstreamSnapshot;
  bridge: BridgeClient;
  bindingToken?: string | number;
  t: Translate;
  onSnapshot?: (snapshot: WorkstreamSnapshot) => boolean | void;
  onRefresh?: () => boolean | void;
  onNotice?: (message: string) => void;
  embedded?: boolean;
}

export interface WorkstreamController {
  editable: boolean;
  streams: WorkstreamSummary[];
  active: ActiveWorkstreamInfo | undefined;
  switching: boolean;
  switchingId: string | null;
  creating: boolean;
  createSubmitting: boolean;
  error: string | null;
  createError: string | null;
  openCreate: () => void;
  closeCreate: () => void;
  dismissError: () => void;
  dismissCreateError: () => void;
  switchTo: (workstreamId: string) => Promise<void>;
  submitCreate: (input: WorkstreamCreateInput) => Promise<boolean>;
}

export function useWorkstreamController({
  snapshot,
  bridge,
  bindingToken,
  t,
  onSnapshot,
  onRefresh,
  onNotice,
  embedded,
}: WorkstreamControllerOptions): WorkstreamController {
  const [switching, setSwitching] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);
  const latest = useRef({ snapshot, bindingToken });
  latest.current = { snapshot, bindingToken };
  const switchSeq = useRef(0);
  const createSeq = useRef(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const workspaceRoot = snapshot.state.workspaceRoot;
  const listed = snapshot.workstreams ?? [];
  const active = snapshot.workstream ?? listed.find((stream) => stream.active);
  const editable = !embedded && Boolean(workspaceRoot) && snapshot.state.initialized === true &&
    !snapshot.requiresProjectConfirmation;
  const streams: WorkstreamSummary[] = listed.length > 0
    ? listed
    : active
      ? [{
          id: active.id,
          name: active.name,
          ...(active.description ? { description: active.description } : {}),
          active: true,
          createdAt: '',
          updatedAt: '',
          incompleteTasks: 0,
          completedTasks: 0,
          totalTasks: 0,
          runningWorkers: 0,
        }]
      : [];
  const scopeKey = [
    workspaceRoot,
    snapshot.pickerState?.bindingVersion ?? '',
    bindingToken ?? '',
    snapshot.workstream?.id ?? '',
    snapshot.state.initialized === true,
    Boolean(snapshot.requiresProjectConfirmation),
    Boolean(embedded),
  ].join('\0');

  useEffect(() => {
    switchSeq.current += 1;
    createSeq.current += 1;
    setSwitching(false);
    setSwitchingId(null);
    setCreating(false);
    setCreateSubmitting(false);
    setError(null);
    setCreateError(null);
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

  const switchTo = async (workstreamId: string) => {
    if (!editable || !active || switching || workstreamId === active.id) return;
    const request = ++switchSeq.current;
    const scope = currentScope();
    const targetName = streams.find((stream) => stream.id === workstreamId)?.name ?? workstreamId;
    setSwitching(true);
    setSwitchingId(workstreamId);
    setError(null);
    try {
      const res = await bridge.callTool({
        name: 'app_switch_workstream',
        arguments: { workstreamId, ...(scope.workspaceRoot ? { workspaceRoot: scope.workspaceRoot } : {}) },
      });
      if (!mounted.current || request !== switchSeq.current || !isScopeCurrent(scope)) return;
      if (res.isError) {
        setError(describeWorkstreamError(res.text, t, targetName));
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
      onNotice?.(t('workstream.switched', { name: targetName }));
    } catch (err) {
      if (!mounted.current || request !== switchSeq.current || !isScopeCurrent(scope)) return;
      setError(describeWorkstreamError(err instanceof Error ? err.message : String(err), t, targetName));
    } finally {
      if (mounted.current && request === switchSeq.current) {
        setSwitching(false);
        setSwitchingId(null);
      }
    }
  };

  const submitCreate = async (input: WorkstreamCreateInput): Promise<boolean> => {
    if (createSubmitting) return false;
    const trimmed = input.name.trim();
    setCreateError(null);
    if (!trimmed) {
      setCreateError(t('workstream.error.empty'));
      return false;
    }
    if (streams.some((stream) => stream.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setCreateError(t('workstream.error.duplicate', { name: trimmed }));
      return false;
    }
    if (!editable || !workspaceRoot || !active) return false;
    const request = ++createSeq.current;
    const scope = currentScope();
    const description = input.description.trim();
    setCreateSubmitting(true);
    try {
      const res = await bridge.callTool({
        name: 'app_create_workstream',
        arguments: {
          name: trimmed,
          ...(description ? { description } : {}),
          activate: input.activate,
          ...(scope.workspaceRoot ? { workspaceRoot: scope.workspaceRoot } : {}),
        },
      });
      if (!mounted.current || request !== createSeq.current || !isScopeCurrent(scope)) return false;
      if (res.isError) {
        setCreateError(describeWorkstreamError(res.text, t, trimmed));
        return false;
      }
      const next = snapshotFromToolResult(res);
      if (next && (next.state.workspaceRoot !== scope.workspaceRoot ||
          (scope.bindingVersion !== undefined && next.pickerState?.bindingVersion !== scope.bindingVersion))) {
        return false;
      }
      setCreating(false);
      setCreateError(null);
      if (next) {
        if (onSnapshot?.(next) === false) return false;
      } else if (onRefresh?.() === false) {
        return false;
      }
      onNotice?.(t('workstream.created', { name: trimmed }));
      return true;
    } catch (err) {
      if (!mounted.current || request !== createSeq.current || !isScopeCurrent(scope)) return false;
      setCreateError(describeWorkstreamError(err instanceof Error ? err.message : String(err), t, trimmed));
      return false;
    } finally {
      if (mounted.current && request === createSeq.current) setCreateSubmitting(false);
    }
  };

  const openCreate = () => {
    if (!editable || !workspaceRoot || !active || switching) return;
    setError(null);
    setCreateError(null);
    setCreating(true);
  };

  const closeCreate = () => {
    if (createSubmitting) return;
    setCreating(false);
    setCreateError(null);
  };

  const dismissError = () => setError(null);
  const dismissCreateError = () => setCreateError(null);

  return {
    editable,
    streams,
    active,
    switching,
    switchingId,
    creating,
    createSubmitting,
    error,
    createError,
    openCreate,
    closeCreate,
    dismissError,
    dismissCreateError,
    switchTo,
    submitCreate,
  };
}
