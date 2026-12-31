import { hasWorkerResult, unexpectedInterruption } from '../../core/server/types';
import { useEffect, useMemo, useState } from 'react';
import { positionMenu } from './positionMenu';
import { taskLabels } from '../../core/server/task-label';
import type { WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { useI18n, type MessageKey } from '../i18n';
import {
  TIME_WINDOW_LABEL_KEYS,
  TIME_WINDOW_OPTIONS,
  agentGroupingContext,
  computeAgentGroups,
  type TimeWindow,
} from '../utils/agent-groups';
import { relativeTime } from '../utils/format';
import { AgentBrandIcon, IconChevronDown, IconPr, IconSearch } from './Icons';
import { WorkerTitle } from './WorkerIdentity';

interface AgentsTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenSession: (worker: WorkerRunMeta) => void;
  onInterrupt: (workerId: string) => void;
  onNotifyOrchestrator: (worker: WorkerRunMeta) => void;
  onArchiveWorker: (workerId: string, archived: boolean) => void;
  onOpenSettings?: () => void;
}

type FilterGroup = 'idle' | 'archived';

function timeWindowLabel(window: TimeWindow, t: (key: MessageKey) => string): string {
  return t(TIME_WINDOW_LABEL_KEYS[window]);
}

interface TimeWindowFilterProps {
  value: TimeWindow;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSelect: (next: TimeWindow) => void;
}

// Reusable Factory-style time-window filter for the Idle and Archived group
// headers. Clicks inside stop propagating so they never collapse the group or
// trigger the root outside-click closer.
export function TimeWindowFilter({ value, open, onToggle, onClose, onSelect }: TimeWindowFilterProps) {
  const { t } = useI18n();
  return (
    <div className="ws-idle-filter">
      <button
        type="button"
        className="ws-idle-filter-btn"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <svg
          width={11}
          height={11}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.45}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 4.6V8l2.4 1.6" />
        </svg>
        {timeWindowLabel(value, t)}
        <svg
          width={9}
          height={9}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3 4.5l3 3 3-3" />
        </svg>
      </button>
      {open && (
        <div
          ref={(menu) => positionMenu(menu, onClose)}
          className="ws-popover ws-idle-filter-menu"
          role="menu"
          onClick={(e) => e.stopPropagation()}
        >
          {TIME_WINDOW_OPTIONS.map((opt) => (
            <button
              key={opt}
              className="ws-popover-item ws-idle-filter-item"
              role="menuitem"
              onClick={() => onSelect(opt)}
            >
              <span className="ws-popover-title">{timeWindowLabel(opt, t)}</span>
              {opt === value && (
                <svg
                  width={12}
                  height={12}
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ flexShrink: 0 }}
                >
                  <path d="M3.2 8.4l3 3L12.8 4.8" />
                </svg>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AgentsTab({
  snapshot,
  onOpenSession,
  onInterrupt,
  onNotifyOrchestrator,
  onArchiveWorker,
  onOpenSettings,
}: AgentsTabProps) {
  const { t } = useI18n();
  const taskLabel = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ archived: true });
  const [menuId, setMenuId] = useState<string | null>(null);
  const [idleWindow, setIdleWindow] = useState<TimeWindow>('all');
  const [archivedWindow, setArchivedWindow] = useState<TimeWindow>('all');
  const [openFilterGroup, setOpenFilterGroup] = useState<FilterGroup | null>(null);

  useEffect(() => {
    if (!openFilterGroup && !menuId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenFilterGroup(null);
        setMenuId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openFilterGroup, menuId]);

  const { taskStatusMap, waitingTaskSet } = useMemo(() => agentGroupingContext(snapshot), [snapshot]);

  const taskPrMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const t of snapshot.tasks) {
      const nums = t.links
        .filter((l): l is { pr_url: string } => 'pr_url' in l)
        .map((l) => {
          const m = /\/pull\/(\d+)/.exec(l.pr_url);
          return m ? `#${m[1]}` : null;
        })
        .filter((x): x is string => Boolean(x));
      if (nums.length > 0) map.set(t.id, nums);
    }
    return map;
  }, [snapshot.tasks]);

  const groupsMemo = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = snapshot.workers.filter((w) => {
      if (!q) return true;
      return (
        w.title.toLowerCase().includes(q) ||
        taskLabel(w.taskId).toLowerCase().includes(q) ||
        w.provider.toLowerCase().includes(q) ||
        w.model.toLowerCase().includes(q)
      );
    });
    return computeAgentGroups(list, taskStatusMap, waitingTaskSet, idleWindow, archivedWindow, t);
  }, [
    snapshot.workers,
    query,
    waitingTaskSet,
    taskStatusMap,
    idleWindow,
    archivedWindow,
    t,
  ]);

  const { groups, idleAllCount, archivedAllCount } = groupsMemo;

  const handleFilterToggle = (groupKey: FilterGroup) =>
    setOpenFilterGroup((cur) => (cur === groupKey ? null : groupKey));

  const handleFilterSelect = (groupKey: FilterGroup, next: TimeWindow) => {
    if (groupKey === 'idle') setIdleWindow(next);
    else setArchivedWindow(next);
    // Uncollapse so freshly filtered results are immediately visible.
    setCollapsed((p) => ({ ...p, [groupKey]: false }));
    setOpenFilterGroup(null);
  };

  const EMPTY_BY_GROUP: Record<FilterGroup, MessageKey> = {
    idle: 'agents.empty.idle',
    archived: 'agents.empty.archived',
  };

  return (
    <div
      className="ws-list-page"
      onClick={() => {
        setMenuId(null);
        setOpenFilterGroup(null);
      }}
    >
      <div className="ws-toolbar">
        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('agents.searchPlaceholder')}
          />
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="ws-empty">{t('agents.empty')}</div>
      ) : (
        <div className="ws-list-scroll">
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <div key={group.key}>
                <div className="ws-hairline-head-wrap">
                  <button
                    className="ws-hairline-head"
                    onClick={() => setCollapsed((p) => ({ ...p, [group.key]: !p[group.key] }))}
                  >
                    <span>{group.label}</span>
                    <IconChevronDown collapsed={isCollapsed} />
                    <span className="ws-hairline-count">{group.items.length}</span>
                    <span className="ws-hairline-rule" />
                  </button>
                  {(group.key === 'idle' || group.key === 'archived') && (
                    <TimeWindowFilter
                      value={group.key === 'idle' ? idleWindow : archivedWindow}
                      open={openFilterGroup === group.key}
                      onClose={() => setOpenFilterGroup(null)}
                      onToggle={() => handleFilterToggle(group.key as FilterGroup)}
                      onSelect={(next) => handleFilterSelect(group.key as FilterGroup, next)}
                    />
                  )}
                </div>

                {!isCollapsed &&
                  group.items.length === 0 &&
                  (group.key === 'idle' || group.key === 'archived') &&
                  ((group.key === 'idle' && idleAllCount > 0) ||
                    (group.key === 'archived' && archivedAllCount > 0)) && (
                    <div className="ws-idle-empty">{t(EMPTY_BY_GROUP[group.key as FilterGroup])}</div>
                  )}

                {!isCollapsed &&
                  group.items.map((w) => {
                    const prs = taskPrMap.get(w.taskId) || [];
                    const dot =
                      group.key === 'waiting'
                        ? ('waiting' as const)
                        : w.status === 'failed'
                          ? ('failed' as const)
                          : null;
                    const isRunning = w.status === 'running';
                    const cliMissing = w.failureReason === 'cli_not_found';
                    const cliLabel =
                      snapshot.detectedClis.find((c) => c.provider === w.provider)?.label || w.provider;
                    const showSubtitle =
                      cliMissing || unexpectedInterruption(w) || (group.tone === 'active' && Boolean(w.latestActivity));

                    return (
                      <div
                        key={w.workerId}
                        className={`ws-agent-row ${group.key === 'waiting' ? 'active-tone' : ''}`}
                        onDoubleClick={() => onOpenSession(w)}
                      >
                        <div style={{ marginTop: 1 }}>
                          <AgentBrandIcon
                            provider={w.provider}
                            running={isRunning}
                            statusDot={dot}
                            size={19}
                          />
                        </div>

                        <div className="ws-agent-body">
                          <div className="ws-agent-line1">
                            <WorkerTitle worker={w} />
                            {prs.length > 0 && (
                              <span className="ws-agent-pr">
                                <IconPr state="MERGED" />
                                {prs[0]}
                                {prs.length > 1 ? ` +${prs.length - 1}` : ''}
                              </span>
                            )}
                          </div>
                          {showSubtitle && (
                            <div className={`ws-agent-sub${cliMissing ? ' ws-agent-sub-warn' : ''}`}>
                              {cliMissing
                                ? t('agents.cliMissing', { cli: cliLabel })
                                : unexpectedInterruption(w) ? t('session.status.unexpected') : w.latestActivity}
                            </div>
                          )}
                        </div>

                        <span className="ws-row-date">
                          {relativeTime(w.updatedAt || w.createdAt)}
                        </span>

                        <div style={{ position: 'relative', marginTop: -2 }}>
                          <button
                            className="ws-icon-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuId((cur) => (cur === w.workerId ? null : w.workerId));
                            }}
                          >
                            ···
                          </button>
                          {menuId === w.workerId && (
                            <div
                              ref={(menu) => positionMenu(menu, () => setMenuId(null))}
                              className="ws-popover ws-agent-menu"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                className="ws-popover-item"
                                onClick={() => {
                                  setMenuId(null);
                                  onOpenSession(w);
                                }}
                              >
                                <span className="ws-popover-title">{t('agents.menu.openSession')}</span>
                              </button>
                              {w.status === 'running' && (
                                <button
                                  className="ws-popover-item danger"
                                  onClick={() => {
                                    setMenuId(null);
                                    onInterrupt(w.workerId);
                                  }}
                                >
                                  <span className="ws-popover-title">{t('agents.menu.stop')}</span>
                                </button>
                              )}
                              {hasWorkerResult(w) &&
                                !w.orchestratorNotified && (
                                  <button
                                    className="ws-popover-item"
                                    onClick={() => {
                                      setMenuId(null);
                                      onNotifyOrchestrator(w);
                                    }}
                                  >
                                    <span className="ws-popover-title">{t('agents.menu.report')}</span>
                                  </button>
                                )}
                              {w.failureReason === 'cli_not_found' && onOpenSettings && (
                                <button
                                  className="ws-popover-item"
                                  onClick={() => {
                                    setMenuId(null);
                                    onOpenSettings();
                                  }}
                                >
                                  <span className="ws-popover-title">{t('agents.menu.openSettings')}</span>
                                </button>
                              )}
                              <button
                                className="ws-popover-item"
                                onClick={() => {
                                  setMenuId(null);
                                  onArchiveWorker(w.workerId, group.key !== 'archived');
                                }}
                              >
                                <span className="ws-popover-title">
                                  {group.key === 'archived' ? t('agents.menu.unarchive') : t('agents.menu.archive')}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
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
