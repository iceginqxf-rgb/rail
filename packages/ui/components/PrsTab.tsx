import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { positionMenu } from './positionMenu';
import type { MergeMethodUi, PullRequestSummary, TaskRecord, WorkspaceRepo } from '../types';
import { useI18n } from '../i18n';
import { relativeTime } from '../utils/format';
import {
  collectTaskLinkRefs,
  isMultiRepoContext,
  resolvePullRequestRepo,
} from '../utils/cross-repo-links';
import { MERGE_METHOD_KEYS } from '../utils/merge-methods';
import { IconCheck, IconChevronDown, IconIssue, IconPr, IconRefresh, IconSearch } from './Icons';

interface PrsTabProps {
  loadPrs: (forceRefresh?: boolean) => Promise<{ repo: string | null; prs: PullRequestSummary[] }>;
  onOpenExternal: (url: string) => void;
  onMergePr: (prNumber: number, method: MergeMethodUi, deleteBranch: boolean, expectedRepo: string, expectedHeadOid: string) => Promise<unknown>;
  confirmReviewedHead?: (number: number, oid: string) => boolean;
  tasks?: readonly TaskRecord[];
  workspaceRepos?: ReadonlyArray<WorkspaceRepo>;
}

interface MergeState {
  method: MergeMethodUi;
  busy: boolean;
}

const DEFAULT_MERGE: MergeState = { method: 'squash', busy: false };

interface MergeSplitButtonProps {
  state?: MergeState;
  onSelect: (method: MergeMethodUi) => void;
  onMerge: (method: MergeMethodUi) => void;
}

export function MergeMethodOptions({ method, onSelect }: {
  method: MergeMethodUi;
  onSelect: (method: MergeMethodUi) => void;
}) {
  const { t } = useI18n();
  return (Object.keys(MERGE_METHOD_KEYS) as MergeMethodUi[]).map((value) => {
    const { labelKey, subKey } = MERGE_METHOD_KEYS[value];
    const selected = method === value;
    return (
      <button
        key={value}
        type="button"
        className={`ws-select-item${selected ? ' selected' : ''}`}
        title={t(subKey)}
        aria-pressed={selected}
        onClick={() => onSelect(value)}
      >
        <span className="ws-select-item-text">
          <span className="ws-select-item-label">{t(labelKey)}</span>
          <span className="ws-select-item-sub">{t(subKey)}</span>
        </span>
        {selected && <span className="ws-select-check"><IconCheck /></span>}
      </button>
    );
  });
}

export function MergeSplitButton({ state = DEFAULT_MERGE, onSelect, onMerge }: MergeSplitButtonProps) {
  const { t } = useI18n();
  const { method, busy } = state;
  const [open, setOpen] = useState(false);
  const split = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = t(MERGE_METHOD_KEYS[method].labelKey);
  const chooseMethod = t('prs.chooseMethod', { method: current });

  useLayoutEffect(() => {
    if (!open) return;
    return positionMenu(menu.current, () => setOpen(false));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (e: Event) => {
      const target = e.target as Node;
      if (!split.current?.contains(target) && !menu.current?.contains(target)) setOpen(false);
    };
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    document.addEventListener('keydown', dismiss);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
      document.removeEventListener('keydown', dismiss);
    };
  }, [open]);

  return (
    <div className="ws-pr-merge">
      <div className="ws-pr-split" ref={split} aria-busy={busy} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          title={current}
          disabled={busy}
          onClick={() => {
            setOpen(false);
            onMerge(method);
          }}
        >
          {busy && <IconRefresh spin />}
          {busy ? t('prs.merging') : t('prs.merge')}
        </button>
        <button
          type="button"
          ref={toggle}
          className="ws-pr-toggle"
          aria-label={chooseMethod}
          title={chooseMethod}
          aria-expanded={open}
          disabled={busy}
          onClick={() => setOpen(!open)}
        >
          <IconChevronDown />
        </button>
      </div>
      {open && (
        <div
          className="ws-select-menu"
          ref={menu}
          role="group"
          aria-label={chooseMethod}
          onClick={(e) => e.stopPropagation()}
        >
          <MergeMethodOptions
            method={method}
            onSelect={(value) => {
              onSelect(value);
              setOpen(false);
              toggle.current?.focus();
            }}
          />
        </div>
      )}
    </div>
  );
}

export function PrsTab({ loadPrs, onOpenExternal, onMergePr, confirmReviewedHead, tasks, workspaceRepos }: PrsTabProps) {
  const { t } = useI18n();
  const [prs, setPrs] = useState<PullRequestSummary[]>([]);
  const [repo, setRepo] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [mergeState, setMergeState] = useState<Record<number, MergeState>>({});
  const [mergeError, setMergeError] = useState<string | null>(null);

  const linkedRefs = useMemo(() => collectTaskLinkRefs(tasks ?? []), [tasks]);
  const prRepoLabels = useMemo(
    () => new Map(prs.map((pr) => [pr.number, resolvePullRequestRepo(pr, repo)])),
    [prs, repo]
  );
  const multiRepo = useMemo(
    () => isMultiRepoContext(workspaceRepos, linkedRefs, [
      repo,
      ...prs.map((pr) => prRepoLabels.get(pr.number) ?? pr.repo),
    ]),
    [workspaceRepos, linkedRefs, repo, prs, prRepoLabels]
  );

  const request = useRef(0);
  const refresh = async (force = false) => {
    const generation = ++request.current;
    setMergeError(null);
    setLoading(true);
    try {
      const res = await loadPrs(force);
      if (generation !== request.current) return;
      setRepo(res.repo);
      setPrs(res.prs);
    } catch (err) {
      if (generation !== request.current) return;
      setRepo(null);
      setPrs([]);
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === request.current) setLoading(false);
    }
  };

  useEffect(() => {
    void refresh(false);
  }, []);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = prs.filter((p) => {
      if (!q) return true;
      return (
        p.title.toLowerCase().includes(q) ||
        String(p.number).includes(q) ||
        p.headRefName.toLowerCase().includes(q)
      );
    });
    return [
      { key: 'OPEN', label: t('prs.group.open'), items: filtered.filter((p) => p.state === 'OPEN') },
      { key: 'CLOSED', label: t('prs.group.closed'), items: filtered.filter((p) => p.state === 'CLOSED') },
      { key: 'MERGED', label: t('prs.group.merged'), items: filtered.filter((p) => p.state === 'MERGED') },
    ].filter((g) => g.items.length > 0);
  }, [prs, query, t]);

  const canMerge = (pr: PullRequestSummary) => pr.state === 'OPEN' && !pr.isDraft &&
    /^(?!0+$)(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(pr.headRefOid ?? '');

  const setMergeFor = (prNumber: number, patch: Partial<MergeState>) => {
    setMergeState((prev) => ({
      ...prev,
      [prNumber]: { ...(prev[prNumber] ?? DEFAULT_MERGE), ...patch },
    }));
  };

  const handleMergeClick = async (pr: PullRequestSummary, method: MergeMethodUi) => {
    const { number: prNumber, headRefOid } = pr;
    if (!repo || !headRefOid || loading || mergeState[prNumber]?.busy) return;
    if (confirmReviewedHead && !confirmReviewedHead(prNumber, headRefOid)) return;
    setMergeError(null);
    setMergeFor(prNumber, { busy: true });
    try {
      await onMergePr(prNumber, method, true, repo, headRefOid);
      await refresh(true);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : String(err));
    } finally {
      setMergeFor(prNumber, { busy: false });
    }
  };

  return (
    <div className="ws-list-page">
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('prs.searchPlaceholder')}
          />
        </div>
        <button className="ws-icon-btn" onClick={() => void refresh(true)} title={t('prs.refresh')}>
          <IconRefresh spin={loading} />
        </button>
      </div>

      {mergeError && <div className="ws-notice">{mergeError}</div>}

      {linkedRefs.length > 0 && (
        <div className="ws-pr-linked">
          <div className="ws-hairline-head">
            <span>{t('prs.linked')}</span>
            <span className="ws-hairline-rule" />
            <span className="ws-hairline-count">{linkedRefs.length}</span>
          </div>
          <div className="ws-pr-linked-list">
            {linkedRefs.map((link) => (
              <button
                key={link.key}
                type="button"
                className="ws-pr-linked-row"
                data-ref={link.fullLabel}
                title={link.fullLabel}
                onClick={() => onOpenExternal(link.url)}
              >
                {link.kind === 'pr' ? <IconPr state="OPEN" /> : <IconIssue />}
                {multiRepo && link.repoFull && <span className="ws-repo-badge">{link.repoFull}</span>}
                <span className="ws-pr-linked-label">{link.shortLabel}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {loading && prs.length === 0 ? (
        <div className="ws-empty">{t('prs.loading')}</div>
      ) : groups.length === 0 ? (
        <div className="ws-empty">
          {repo ? t('prs.emptyRepo', { repo }) : t('prs.empty')}
        </div>
      ) : (
        <div className="ws-list-scroll">
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button
                  className="ws-hairline-head"
                  onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <span>{group.label}</span>
                  <IconChevronDown collapsed={isCollapsed} />
                  <span className="ws-hairline-rule" />
                  <span className="ws-hairline-count">{group.items.length}</span>
                </button>
                {!isCollapsed &&
                  group.items.map((pr) => {
                    return (
                      <div
                        key={pr.number}
                        className="ws-pr-row"
                        onClick={() => onOpenExternal(pr.url)}
                        title={t('prs.openPr', { number: pr.number })}
                      >
                        <span style={{ marginTop: 2, flexShrink: 0 }}>
                          <IconPr state={pr.state} />
                        </span>
                        <div className="ws-pr-main">
                          <div className="ws-pr-title">{pr.title}</div>
                          <div className="ws-pr-sub">
                            {multiRepo && prRepoLabels.get(pr.number) && (
                              <>
                                <span className="ws-repo-badge">{prRepoLabels.get(pr.number)}</span>{' '}
                              </>
                            )}
                            #{pr.number} · {relativeTime(pr.updatedAt)}
                            {pr.isDraft ? ` · ${t('prs.draft')}` : ''}
                          </div>
                        </div>
                        <div className="ws-pr-side">
                          {(pr.additions > 0 || pr.deletions > 0) && (
                            <span className="ws-pr-diff">
                              <span className="ws-diff-add">+{pr.additions}</span>{' '}
                              <span className="ws-diff-del">-{pr.deletions}</span>
                            </span>
                          )}
                          {pr.ciStatus === 'pass' && <span className="ws-pr-ci pass">✓</span>}
                          {pr.ciStatus === 'fail' && <span className="ws-pr-ci fail">✕</span>}
                          {pr.ciStatus === 'pending' && <span className="ws-pr-ci pending">●</span>}
                        </div>
                        {canMerge(pr) && (
                          <MergeSplitButton
                            state={mergeState[pr.number]}
                            onSelect={(method) => setMergeFor(pr.number, { method })}
                            onMerge={(method) => void handleMergeClick(pr, method)}
                          />
                        )}
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
