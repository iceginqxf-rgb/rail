import { isStandardStatus, isTerminalStatus } from '../../core/server/task-status';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { positionMenu } from './positionMenu';
import { taskLabels } from '../../core/server/task-label';
import type { TaskRecord, TaskStatus, WorkerRunMeta, WorkstreamSnapshot } from '../types';
import { WorkerTitle } from './WorkerIdentity';
import { useI18n } from '../i18n';
import {
  AgentBrandIcon,
  IconAgents,
  IconChevron,
  IconChevronDown,
  IconCheck,
  IconFile,
  IconFilter,
  IconIssue,
  IconMilestone,
  IconPr,
  IconPriorityBars,
  IconSearch,
  IconStatus,
} from './Icons';
import { formatShortDate } from '../utils/format';
import {
  isMultiRepoContext,
  resolveTaskLinkRefs,
  type CrossRepoLinkRef,
} from '../utils/cross-repo-links';
import { labelledColumns } from '../utils/task-columns';
import {
  UNASSIGNED_AGENT_ID,
  buildTaskStatusSelection,
  computeAgentCounts,
  computeStatusCounts,
  countActiveFilters,
  filterAndSortTasks,
  getTaskAgentIds,
  isMilestoneTask,
  listFilterableAgents,
  toggleTaskStatusFilter,
  type TaskSortDirection,
  type TaskSortField,
  type TaskStatusSelection,
} from '../utils/task-filter';

export type TaskStatusFilterSelection = TaskStatusSelection;

interface TasksTabProps {
  snapshot: WorkstreamSnapshot;
  onOpenFile: (absPath: string) => void;
  onOpenExternal: (url: string) => void;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
  controlledStatusKeys?: readonly TaskStatus[];
  controlledExcludedStatusKeys?: readonly TaskStatus[];
  onControlledStatusesChange?: (selection: TaskStatusFilterSelection[]) => void;
}

type FilterView = 'root' | 'agent' | 'ordering';

function Checkbox({ checked }: { checked: boolean }) {
  return (
    <span className={`ws-filter-check ${checked ? 'checked' : ''}`}>
      {checked && <IconCheck />}
    </span>
  );
}

export function TaskSessionRow({
  worker,
  onOpen,
}: {
  worker: WorkerRunMeta;
  onOpen: (worker: WorkerRunMeta) => void;
}) {
  return (
    <button type="button" className="ws-entity-item ws-task-session" onClick={() => onOpen(worker)}>
      <AgentBrandIcon
        provider={worker.provider}
        running={worker.status === 'running'}
        statusDot={worker.status === 'waiting' ? 'waiting' : worker.status === 'failed' ? 'failed' : null}
        size={19}
      />
      <span className="ws-agent-line1">
        <WorkerTitle worker={worker} />
      </span>
    </button>
  );
}

function agentStatusDot(worker: WorkerRunMeta): 'waiting' | 'failed' | null {
  if (worker.status === 'waiting') return 'waiting';
  if (worker.status === 'failed') return 'failed';
  return null;
}

/** A subtask row under an expanded parent: toggle button plus an independent agent pill. */
export function TaskSubtaskRow({
  task,
  label,
  waiting = false,
  worker,
  onToggle,
  onOpenAgentSession,
}: {
  task: TaskRecord;
  label?: string;
  waiting?: boolean;
  worker?: WorkerRunMeta | null;
  onToggle?: () => void;
  onOpenAgentSession?: (worker: WorkerRunMeta) => void;
}) {
  return (
    <div className={`ws-subtask-row${isMilestoneTask(task, false) ? ' ws-milestone-row' : ''}`}>
      <button type="button" className="ws-subtask-main" onClick={() => onToggle?.()}>
        <IconStatus status={task.status} waiting={waiting} size={13} />
        <span className="ws-entity-label">
          {label ?? task.id} {task.title}
        </span>
      </button>
      {worker && (
        <button
          type="button"
          className="ws-agent-pill-mini ws-subtask-agent"
          aria-label={worker.provider}
          title={worker.provider}
          onClick={(event) => {
            event.stopPropagation();
            onOpenAgentSession?.(worker);
          }}
        >
          <AgentBrandIcon
            provider={worker.provider}
            running={worker.status === 'running'}
            statusDot={agentStatusDot(worker)}
            size={12}
          />
          <span className="ws-provider-name">{worker.provider}</span>
        </button>
      )}
    </div>
  );
}

export function TaskLinkEntity({
  link,
  multiRepo,
  prState,
  onOpenExternal,
}: {
  link: CrossRepoLinkRef;
  multiRepo: boolean;
  prState?: 'OPEN' | 'MERGED' | 'CLOSED';
  onOpenExternal: (url: string) => void;
}) {
  return (
    <button
      type="button"
      className="ws-entity-item"
      data-ref={link.fullLabel}
      title={link.fullLabel}
      onClick={() => onOpenExternal(link.url)}
    >
      {link.kind === 'pr' ? <IconPr state={prState} /> : <IconIssue />}
      {multiRepo && link.repoFull && <span className="ws-repo-badge">{link.repoFull}</span>}
      <span className="ws-entity-label">{link.shortLabel}</span>
    </button>
  );
}

export function TaskLinkChip({
  link,
  multiRepo,
  onOpenExternal,
}: {
  link: CrossRepoLinkRef;
  multiRepo: boolean;
  onOpenExternal: (url: string) => void;
}) {
  return (
    <button
      type="button"
      className="ws-agent-pill-mini ws-link-chip"
      data-ref={link.fullLabel}
      title={link.fullLabel}
      onClick={(event) => {
        event.stopPropagation();
        onOpenExternal(link.url);
      }}
    >
      {link.kind === 'pr' ? <IconPr state="OPEN" /> : <IconIssue />}
      {multiRepo && link.repoFull && <span className="ws-repo-badge">{link.repoFull}</span>}
      <span>{link.shortLabel}</span>
    </button>
  );
}

export function TasksTab({
  snapshot,
  onOpenFile,
  onOpenExternal,
  onOpenAgentSession,
  controlledStatusKeys,
  controlledExcludedStatusKeys,
  onControlledStatusesChange,
}: TasksTabProps) {
  const { t, rawLocale } = useI18n();
  const taskLabel = taskLabels(snapshot.tasks, snapshot.state.githubProject);
  const [view, setView] = useState<'list' | 'board'>('list');
  const [query, setQuery] = useState('');
  const [showFilter, setShowFilter] = useState(false);
  const [filterView, setFilterView] = useState<FilterView>('root');
  const [filterSearch, setFilterSearch] = useState('');
  const [agentSearch, setAgentSearch] = useState('');
  const [localSelectedStatuses, setLocalSelectedStatuses] = useState<TaskStatus[]>([]);
  const [selectedAgentIds, setSelectedAgentIds] = useState<string[]>([]);
  const [sortField, setSortField] = useState<TaskSortField>('updatedAt');
  const [sortDirection, setSortDirection] = useState<TaskSortDirection>('desc');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showAllEntities, setShowAllEntities] = useState<Record<string, boolean>>({});
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const isStatusControlled =
    controlledStatusKeys !== undefined || controlledExcludedStatusKeys !== undefined;
  const columns = useMemo(
    () => labelledColumns(snapshot, t),
    [snapshot.state, snapshot.tasks, t]
  );
  const selectedStatuses = useMemo(() => {
    const source = isStatusControlled ? controlledStatusKeys ?? [] : localSelectedStatuses;
    const known = new Set(columns.map(col => col.key));
    return source.filter(key => known.has(key));
  }, [columns, controlledStatusKeys, isStatusControlled, localSelectedStatuses]);
  const excludedStatuses = useMemo(() => {
    const source = isStatusControlled ? controlledExcludedStatusKeys ?? [] : [];
    const known = new Set(columns.map(col => col.key));
    return source.filter(key => known.has(key));
  }, [columns, controlledExcludedStatusKeys, isStatusControlled]);
  const emitStatuses = (next: TaskStatus[], nextExcluded: TaskStatus[] = excludedStatuses) => {
    if (isStatusControlled) {
      onControlledStatusesChange?.(buildTaskStatusSelection(columns, next, nextExcluded));
    } else {
      setLocalSelectedStatuses(next);
    }
  };
  const groups = [
    { key: 'waiting', label: t('tasks.group.waiting'), statusIcon: 'in_review' as const, waiting: true },
    ...columns.map(col => ({ ...col, statusIcon: col.key, waiting: false })),
  ];
  const statusTitle = (task: TaskRecord) => {
    const label = columns.find(col => col.key === task.status)?.label ?? task.status;
    return task.githubStatusPending ? `${label} · ${t('tasks.status.pending')}` : label;
  };
  useEffect(() => {
    if (isStatusControlled) return;
    setLocalSelectedStatuses(prev => {
      const valid = prev.filter(key => columns.some(col => col.key === key));
      return valid.length === prev.length ? prev : valid;
    });
  }, [columns, isStatusControlled]);

  const filterWrapRef = useRef<HTMLDivElement | null>(null);

  const waitingSet = useMemo(() => new Set(snapshot.waitingTaskIds), [snapshot.waitingTaskIds]);
  const taskById = useMemo(() => {
    const map = new Map<string, TaskRecord>();
    for (const t of snapshot.tasks) map.set(t.id, t);
    return map;
  }, [snapshot.tasks]);
  const parentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const t of snapshot.tasks) {
      if (t.parentTaskId) ids.add(t.parentTaskId.toLowerCase());
    }
    return ids;
  }, [snapshot.tasks]);
  const taskIsMilestone = (task: TaskRecord) =>
    isMilestoneTask(task, parentIds.has(task.id.toLowerCase()));

  const workersById = useMemo(
    () => new Map(snapshot.workers.map((w) => [w.workerId, w])),
    [snapshot.workers]
  );
  const workersByTask = useMemo(() => {
    const map = new Map<string, WorkerRunMeta[]>();
    for (const w of snapshot.workers) {
      const arr = map.get(w.taskId) || [];
      arr.push(w);
      map.set(w.taskId, arr);
    }
    return map;
  }, [snapshot.workers]);

  const filterState = useMemo(
    () => ({
      statuses: selectedStatuses,
      excludedStatuses,
      agentIds: selectedAgentIds,
      sortField,
      sortDirection,
      query,
    }),
    [selectedStatuses, excludedStatuses, selectedAgentIds, sortField, sortDirection, query]
  );

  const filteredTasks = useMemo(
    () => filterAndSortTasks(snapshot.tasks, workersByTask, filterState),
    [snapshot.tasks, workersByTask, filterState]
  );

  const activeFilterCount = useMemo(
    () =>
      countActiveFilters({
        statuses: selectedStatuses,
        excludedStatuses,
        agentIds: selectedAgentIds,
      }),
    [selectedStatuses, excludedStatuses, selectedAgentIds]
  );

  const statusCounts = useMemo(
    () =>
      computeStatusCounts(snapshot.tasks, workersByTask, {
        agentIds: selectedAgentIds,
        query,
        keys: columns.map(col => col.key),
      }),
    [snapshot.tasks, workersByTask, selectedAgentIds, columns, query]
  );

  const agentCounts = useMemo(
    () =>
      computeAgentCounts(snapshot.tasks, workersByTask, {
        statuses: selectedStatuses,
        excludedStatuses,
        query,
      }),
    [snapshot.tasks, workersByTask, selectedStatuses, excludedStatuses, query]
  );

  const filterableAgents = useMemo(
    () => listFilterableAgents(snapshot.workers, agentCounts.byWorkerId, selectedAgentIds),
    [snapshot.workers, agentCounts.byWorkerId, selectedAgentIds]
  );

  const orderingSummary = useMemo(() => {
    const fieldLabel =
      sortField === 'createdAt' ? t('tasks.order.created') : t('tasks.order.updated');
    const arrow = sortDirection === 'desc' ? '↓' : '↑';
    return `${fieldLabel} ${arrow}`;
  }, [sortField, sortDirection, t]);

  const closeFilter = () => {
    setShowFilter(false);
    setFilterView('root');
    setFilterSearch('');
    setAgentSearch('');
  };

  // Outside-click + Escape handling while the popover is open.
  useEffect(() => {
    if (!showFilter) return;
    const onMouseDown = (e: MouseEvent) => {
      if (filterWrapRef.current && !filterWrapRef.current.contains(e.target as Node)) {
        closeFilter();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (filterView !== 'root') {
        setFilterView('root');
      } else {
        closeFilter();
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showFilter, filterView]);

  const toggleStatus = (st: TaskStatus) => {
    const next = toggleTaskStatusFilter(selectedStatuses, excludedStatuses, st);
    emitStatuses(next.selected, next.excluded);
  };

  const toggleAgent = (id: string) => {
    setSelectedAgentIds((prev) =>
      prev.includes(id) ? prev.filter((s) => s !== id) : [...prev, id]
    );
  };

  const clearFilters = () => {
    emitStatuses([], []);
    setSelectedAgentIds([]);
  };

  const fs = filterSearch.trim().toLowerCase();
  const statusRowsVisible = columns.filter(({ label, key }) =>
    !fs || label.toLowerCase().includes(fs) || (isStandardStatus(key) && key.replace('_', ' ').includes(fs))
  );
  const orderingVisible =
    !fs ||
    t('tasks.filter.ordering').toLowerCase().includes(fs) ||
    t('tasks.order.created').toLowerCase().includes(fs) ||
    t('tasks.order.updated').toLowerCase().includes(fs) ||
    t('tasks.order.newest').toLowerCase().includes(fs) ||
    t('tasks.order.oldest').toLowerCase().includes(fs);

  // Inline agent matches shown while typing in the root search box.
  const inlineAgentMatches = useMemo(() => {
    if (!fs) return [] as WorkerRunMeta[];
    return filterableAgents
      .filter((w) => {
        const title = (w.title || '').toLowerCase();
        const tid = taskLabel(w.taskId || '').toLowerCase();
        const provider = (w.provider || '').toLowerCase();
        return title.includes(fs) || tid.includes(fs) || provider.includes(fs);
      })
      .slice(0, 6);
  }, [fs, filterableAgents]);

  const agentQuery = agentSearch.trim().toLowerCase();
  const visibleAgents = useMemo(() => {
    if (!agentQuery) return filterableAgents;
    return filterableAgents.filter((w) => {
      const title = (w.title || '').toLowerCase();
      const tid = taskLabel(w.taskId || '').toLowerCase();
      const provider = (w.provider || '').toLowerCase();
      return title.includes(agentQuery) || tid.includes(agentQuery) || provider.includes(agentQuery);
    });
  }, [filterableAgents, agentQuery]);

  const showUnassignedRow =
    !agentQuery ||
    t('tasks.filter.unassigned').toLowerCase().includes(agentQuery) ||
    'unassigned'.includes(agentQuery);

  const renderFilterPopover = () => {
    if (!showFilter) return null;
    return (
      <div
        ref={(menu) => positionMenu(menu, closeFilter)}
        className="ws-filter-popover"
        onClick={(e) => e.stopPropagation()}
      >
        {filterView === 'root' && (
          <>
            <div className="ws-filter-search">
              <IconSearch />
              <input
                autoFocus
                value={filterSearch}
                onChange={(e) => setFilterSearch(e.target.value)}
                placeholder={t('tasks.filterByPlaceholder')}
              />
            </div>

            {statusRowsVisible.length > 0 && (
              <>
                <div className="ws-filter-section-label">{t('tasks.filterSection.status')}</div>
                {statusRowsVisible.map(({ key: st, label }) => {
                  const checked =
                    selectedStatuses.includes(st) || excludedStatuses.includes(st);
                  return (
                    <button
                      key={st}
                      className={`ws-filter-row ${checked ? 'selected' : ''}`}
                      onClick={() => toggleStatus(st)}
                    >
                      <Checkbox checked={checked} />
                      <span className="ws-filter-icon">
                        <IconStatus status={st} size={14} />
                      </span>
                      <span className="ws-filter-label" title={label}>{label}</span>
                      <span className="ws-filter-count-num">{statusCounts[st]}</span>
                    </button>
                  );
                })}
              </>
            )}

            {inlineAgentMatches.length > 0 && (
              <>
                <div className="ws-filter-divider" />
                <div className="ws-filter-section-label">{t('tasks.filterSection.agent')}</div>
                {inlineAgentMatches.map((w) => {
                  const checked = selectedAgentIds.includes(w.workerId);
                  const count = agentCounts.byWorkerId[w.workerId] || 0;
                  return (
                    <button
                      key={w.workerId}
                      className={`ws-filter-row ${checked ? 'selected' : ''}`}
                      onClick={() => toggleAgent(w.workerId)}
                    >
                      <Checkbox checked={checked} />
                      <span className="ws-filter-icon">
                        <AgentBrandIcon provider={w.provider} size={13} />
                      </span>
                      <span className="ws-filter-label" title={w.title}>
                        {w.title}
                      </span>
                      <span className="ws-filter-count-num">{count}</span>
                    </button>
                  );
                })}
              </>
            )}

            <div className="ws-filter-divider" />
            <button
              className="ws-filter-subhead"
              onClick={() => setFilterView('agent')}
            >
              <span className="ws-filter-icon">
                <IconAgents />
              </span>
              <span className="ws-filter-label">{t('tasks.filterSection.agent')}</span>
              {selectedAgentIds.length > 0 && (
                <span className="ws-filter-badge">{selectedAgentIds.length}</span>
              )}
              <IconChevron open={false} />
            </button>

            {orderingVisible && (
              <>
                <div className="ws-filter-divider" />
                <div className="ws-filter-section-label">{t('tasks.filterSection.show')}</div>
                <button
                  className="ws-filter-subhead"
                  onClick={() => setFilterView('ordering')}
                >
                  <span className="ws-filter-label">{t('tasks.filter.ordering')}</span>
                  <span className="ws-filter-value">{orderingSummary}</span>
                  <IconChevron open={false} />
                </button>
              </>
            )}

            {activeFilterCount > 0 && (
              <>
                <div className="ws-filter-divider" />
                <button className="ws-filter-clear" onClick={clearFilters}>
                  {t('tasks.filter.clear')}
                </button>
              </>
            )}
          </>
        )}

        {filterView === 'agent' && (
          <>
            <button
              className="ws-filter-subhead ws-filter-subhead-back"
              onClick={() => setFilterView('root')}
            >
              <span
                className="ws-filter-icon"
                style={{ transform: 'rotate(180deg)', display: 'inline-flex' }}
              >
                <IconChevron open={false} />
              </span>
              <span className="ws-filter-label">{t('tasks.filterSection.agent')}</span>
            </button>
            <div className="ws-filter-search">
              <IconSearch />
              <input
                autoFocus
                value={agentSearch}
                onChange={(e) => setAgentSearch(e.target.value)}
                placeholder={t('tasks.filterAgentsPlaceholder')}
              />
            </div>
            <div className="ws-filter-agent-list">
              {showUnassignedRow && (
                <>
                  <button
                    className={`ws-filter-row ${selectedAgentIds.includes(UNASSIGNED_AGENT_ID) ? 'selected' : ''}`}
                    onClick={() => toggleAgent(UNASSIGNED_AGENT_ID)}
                  >
                    <Checkbox checked={selectedAgentIds.includes(UNASSIGNED_AGENT_ID)} />
                    <span className="ws-filter-label">{t('tasks.filter.unassigned')}</span>
                    <span className="ws-filter-count-num">{agentCounts.unassigned}</span>
                  </button>
                  <div className="ws-filter-divider" />
                </>
              )}
              {visibleAgents.map((w) => {
                const checked = selectedAgentIds.includes(w.workerId);
                const count = agentCounts.byWorkerId[w.workerId] || 0;
                return (
                  <button
                    key={w.workerId}
                    className={`ws-filter-row ${checked ? 'selected' : ''}`}
                    onClick={() => toggleAgent(w.workerId)}
                  >
                    <Checkbox checked={checked} />
                    <span className="ws-filter-icon">
                      <AgentBrandIcon provider={w.provider} size={13} />
                    </span>
                    <span className="ws-filter-label ws-filter-agent-title" title={w.title}>
                      {w.title}
                    </span>
                    <span className="ws-filter-count-num">{count}</span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        {filterView === 'ordering' && (
          <>
            <button
              className="ws-filter-subhead ws-filter-subhead-back"
              onClick={() => setFilterView('root')}
            >
              <span
                className="ws-filter-icon"
                style={{ transform: 'rotate(180deg)', display: 'inline-flex' }}
              >
                <IconChevron open={false} />
              </span>
              <span className="ws-filter-label">{t('tasks.filter.ordering')}</span>
            </button>
            <button
              className={`ws-filter-row ${sortField === 'createdAt' ? 'selected' : ''}`}
              onClick={() => setSortField('createdAt')}
            >
              <span className="ws-filter-label">{t('tasks.order.created')}</span>
              {sortField === 'createdAt' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <button
              className={`ws-filter-row ${sortField === 'updatedAt' ? 'selected' : ''}`}
              onClick={() => setSortField('updatedAt')}
            >
              <span className="ws-filter-label">{t('tasks.order.updated')}</span>
              {sortField === 'updatedAt' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <div className="ws-filter-divider" />
            <button
              className={`ws-filter-row ${sortDirection === 'desc' ? 'selected' : ''}`}
              onClick={() => setSortDirection('desc')}
            >
              <span className="ws-filter-label">{t('tasks.order.newest')}</span>
              <span className="ws-filter-value">↓</span>
              {sortDirection === 'desc' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
            <button
              className={`ws-filter-row ${sortDirection === 'asc' ? 'selected' : ''}`}
              onClick={() => setSortDirection('asc')}
            >
              <span className="ws-filter-label">{t('tasks.order.oldest')}</span>
              <span className="ws-filter-value">↑</span>
              {sortDirection === 'asc' && (
                <span className="ws-filter-icon">
                  <IconCheck />
                </span>
              )}
            </button>
          </>
        )}
      </div>
    );
  };

  const renderStatus = (task: TaskRecord) => (
    <span className="ws-task-status" title={statusTitle(task)}>
      <IconStatus status={task.status} waiting={waitingSet.has(task.id)} size={14} />
      {task.githubStatusPending && '↑'}
    </span>
  );

  const renderEntityTree = (task: TaskRecord) => {
    const docLinks = task.links.filter(
      (l): l is { document: { path: string; label?: string } } => 'document' in l
    );
    const linkRefs = resolveTaskLinkRefs(task);
    const multiRepo = isMultiRepoContext(snapshot.workspaceRepos, linkRefs);
    const subTasks = snapshot.tasks.filter((s) => s.parentTaskId === task.id);

    const prState: 'OPEN' | 'MERGED' | 'CLOSED' =
      task.status === 'done' ? 'MERGED' : task.status === 'canceled' ? 'CLOSED' : 'OPEN';

    const entityItems: React.ReactNode[] = [];

    docLinks.forEach((d) => {
      const absPath = d.document.path.startsWith('/')
        ? d.document.path
        : `${snapshot.state.workstreamDir}/${d.document.path}`;
      entityItems.push(
        <button
          key={`doc-${d.document.path}`}
          className="ws-entity-item"
          onClick={() => onOpenFile(absPath)}
        >
          <IconFile />
          <span className="ws-entity-label">{d.document.label || d.document.path}</span>
        </button>
      );
    });

    linkRefs.forEach((link) => {
      entityItems.push(
        <TaskLinkEntity
          key={link.key}
          link={link}
          multiRepo={multiRepo}
          prState={prState}
          onOpenExternal={onOpenExternal}
        />
      );
    });

    for (const id of getTaskAgentIds(task, workersByTask)) {
      const worker = workersById.get(id);
      if (!worker) continue;
      entityItems.push(
        <TaskSessionRow key={`worker-${id}`} worker={worker} onOpen={onOpenAgentSession} />
      );
    }

    subTasks.forEach((st) => {
      entityItems.push(
        <TaskSubtaskRow
          key={`sub-${st.id}`}
          task={st}
          label={taskLabel(st.id)}
          waiting={waitingSet.has(st.id)}
          worker={(workersByTask.get(st.id) || [])[0] ?? null}
          onToggle={() => setExpanded((p) => ({ ...p, [st.id]: !p[st.id] }))}
          onOpenAgentSession={onOpenAgentSession}
        />
      );
    });

    const MAX_VISIBLE_ENTITIES = 4;
    const showAll = Boolean(showAllEntities[task.id]);
    const shouldCollapse = entityItems.length > MAX_VISIBLE_ENTITIES && !showAll;
    const visibleItems = shouldCollapse ? entityItems.slice(0, MAX_VISIBLE_ENTITIES) : entityItems;

    return (
      <div className="ws-entity-tree">
        {visibleItems}
        {entityItems.length > MAX_VISIBLE_ENTITIES && (
          <button
            className="ws-entity-more"
            onClick={() =>
              setShowAllEntities((p) => ({ ...p, [task.id]: !p[task.id] }))
            }
          >
            <IconChevronDown collapsed={!showAll} />
            <span>
              {showAll
                ? t('tasks.showLess')
                : t('tasks.showMore', { count: entityItems.length - MAX_VISIBLE_ENTITIES })}
            </span>
          </button>
        )}
      </div>
    );
  };

  const dateField: 'createdAt' | 'updatedAt' = sortField === 'createdAt' ? 'createdAt' : 'updatedAt';

  return (
    <div className="ws-list-page">
      <div className="ws-toolbar">
        <div ref={filterWrapRef} style={{ position: 'relative' }}>
          <button
            className={`ws-filter-btn ${activeFilterCount > 0 ? 'active' : ''}`}
            aria-expanded={showFilter}
            onClick={(e) => {
              e.stopPropagation();
              if (showFilter) {
                closeFilter();
              } else {
                setFilterView('root');
                setShowFilter(true);
              }
            }}
          >
            <IconFilter />
            {t('tasks.filter')}
            {activeFilterCount > 0 && (
              <span className="ws-filter-btn-badge">{activeFilterCount}</span>
            )}
          </button>
          {renderFilterPopover()}
        </div>

        <div className="ws-search-box">
          <IconSearch />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('tasks.searchPlaceholder')}
          />
        </div>

        <div className="ws-seg">
          <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')}>
            {t('tasks.list')}
          </button>
          <button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')}>
            {t('tasks.board')}
          </button>
        </div>
      </div>

      {view === 'list' && snapshot.tasks.length === 0 ? (
        <div className="ws-empty">{t('tasks.empty')}</div>
      ) : view === 'list' && filteredTasks.length === 0 ? (
        <div className="ws-empty-filtered">
          <span>{t('tasks.emptyFiltered')}</span>
          {activeFilterCount > 0 && (
            <button className="ws-filter-clear" onClick={clearFilters}>
              {t('tasks.filter.clear')}
            </button>
          )}
        </div>
      ) : view === 'list' ? (
        <div className="ws-list-scroll ws-task-list">
          {groups.map((group) => {
            const items = filteredTasks.filter((t) => group.waiting ? waitingSet.has(t.id) : t.status === group.key && !waitingSet.has(t.id));
            if (items.length === 0) return null;
            const collapsed = Boolean(collapsedGroups[group.key]);
            return (
              <div key={group.key} style={{ marginBottom: 4 }}>
                <button
                  className="ws-task-group"
                  onClick={() => setCollapsedGroups((p) => ({ ...p, [group.key]: !p[group.key] }))}
                >
                  <IconStatus status={group.statusIcon} waiting={group.waiting} size={13} />
                  <span className="ws-status-label" title={group.label}>{group.label}</span>
                  <span className="ws-task-group-count">{items.length}</span>
                  <span style={{ marginLeft: 'auto', opacity: 0.55 }}>
                    <IconChevronDown collapsed={collapsed} />
                  </span>
                </button>

                {!collapsed &&
                  items.map((task) => {
                    const isOpen = Boolean(expanded[task.id]);
                    const taskWorkers = workersByTask.get(task.id) || [];
                    const latestWorker = taskWorkers[0];
                    const isClosed = isTerminalStatus(task.status);
                    const milestone = taskIsMilestone(task);
                    return (
                      <div key={task.id}>
                        <div
                          className={`ws-task-row ${isOpen ? 'expanded' : ''}${milestone ? ' ws-milestone-row' : ''}`}
                          onClick={() => setExpanded((p) => ({ ...p, [task.id]: !p[task.id] }))}
                        >
                          <IconPriorityBars priority={task.priority} />
                          {milestone && (
                            <span
                              className="ws-milestone-badge"
                              title={t('tasks.milestone')}
                              aria-label={t('tasks.milestone')}
                            >
                              <IconMilestone />
                            </span>
                          )}
                          <span className={`ws-task-id${milestone ? ' ws-milestone-id' : ''}`} title={task.id}>
                            {taskLabel(task.id)}
                          </span>
                          {renderStatus(task)}
                          <span title={task.title} className={`ws-task-title ${isClosed ? 'closed' : ''}`}>
                            {task.title}
                          </span>
                          {latestWorker && (
                            <button
                              className="ws-agent-pill-mini"
                              aria-label={latestWorker.provider}
                              title={latestWorker.provider}
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAgentSession(latestWorker);
                              }}
                            >
                              <AgentBrandIcon
                                provider={latestWorker.provider}
                                running={latestWorker.status === 'running'}
                                statusDot={agentStatusDot(latestWorker)}
                                size={12}
                              />
                              <span className="ws-provider-name">{latestWorker.provider}</span>
                            </button>
                          )}
                          <span className="ws-task-date">
                            {formatShortDate(task[dateField] || task.updatedAt, rawLocale)}
                          </span>
                        </div>
                        {isOpen && renderEntityTree(task)}
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="ws-board">
          {columns.map((col) => {
            const items = filteredTasks.filter((t) => t.status === col.key);
            return (
              <div key={col.key} className="ws-board-col">
                <div className="ws-board-col-head">
                  <IconStatus status={col.key} size={14} />
                  <span className="ws-status-label" title={col.label}>{col.label}</span>
                  <span className="ws-task-group-count">{items.length}</span>
                </div>

                <div className="ws-board-col-list">
                  {items.map((task) => {
                    const parent = task.parentTaskId ? taskById.get(task.parentTaskId) : undefined;
                    const latestWorker = (workersByTask.get(task.id) || [])[0];
                    const linkRefs = resolveTaskLinkRefs(task);
                    const multiRepo = isMultiRepoContext(snapshot.workspaceRepos, linkRefs);
                    const milestone = taskIsMilestone(task);
                    return (
                      <div
                        key={task.id}
                        className={`ws-board-card${milestone ? ' ws-milestone-card' : ''}`}
                        onClick={() => {
                          if (latestWorker) onOpenAgentSession(latestWorker);
                        }}
                      >
                        {parent && (
                          <div className="ws-board-breadcrumb">
                            {taskLabel(parent.id)} › {parent.title}
                          </div>
                        )}
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 7 }}>
                          {renderStatus(task)}
                          <div className="ws-board-title">
                            {task.title}
                          </div>
                        </div>

                        <div className="ws-board-card-chips">
                          <IconPriorityBars priority={task.priority} />
                          {milestone && (
                            <span
                              className="ws-milestone-badge"
                              title={t('tasks.milestone')}
                              aria-label={t('tasks.milestone')}
                            >
                              <IconMilestone />
                            </span>
                          )}
                          <span className={`ws-task-id${milestone ? ' ws-milestone-id' : ''}`} title={task.id}>
                            {taskLabel(task.id)}
                          </span>
                          {latestWorker && (
                            <button
                              className="ws-agent-pill-mini"
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenAgentSession(latestWorker);
                              }}
                            >
                              <AgentBrandIcon
                                provider={latestWorker.provider}
                                running={latestWorker.status === 'running'}
                                statusDot={agentStatusDot(latestWorker)}
                                size={12}
                              />
                              <span>{latestWorker.provider}</span>
                            </button>
                          )}
                          {linkRefs.length > 0 && (
                            <TaskLinkChip
                              key={linkRefs[0].key}
                              link={linkRefs[0]}
                              multiRepo={multiRepo}
                              onOpenExternal={onOpenExternal}
                            />
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
