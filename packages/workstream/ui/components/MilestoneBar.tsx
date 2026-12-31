import { useEffect, useRef, useState } from 'react';
import type { WorkerRunMeta } from '../types';
import { useI18n } from '../i18n';
import { waveLabel, workerStatusLabelKey, type getWaveState } from '../utils/agent-groups';
import { AgentBrandIcon } from './Icons';

interface MilestoneBarProps {
  wave: ReturnType<typeof getWaveState>;
  taskLabel: (taskId: string) => string;
  onOpenAgentSession: (worker: WorkerRunMeta) => void;
}

function statusPillClass(status: WorkerRunMeta['status']): string {
  switch (status) {
    case 'running':
      return 'ws-wave-popover-pill running';
    case 'completed':
      return 'ws-wave-popover-pill done';
    case 'failed':
      return 'ws-wave-popover-pill failed';
    case 'waiting':
      return 'ws-wave-popover-pill waiting';
    default:
      return 'ws-wave-popover-pill pending';
  }
}

export function MilestoneBar({ wave, taskLabel, onOpenAgentSession }: MilestoneBarProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const { activeWorkers, hasFailed } = wave;

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: MouseEvent) => {
      const el = wrapRef.current;
      if (el && !el.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const progress = activeWorkers.length ? wave.done / activeWorkers.length : 0;
  const dotClass = hasFailed ? 'ws-wave-dot failed' : 'ws-wave-dot running';
  const label = waveLabel(wave, t, taskLabel);

  const handleRowClick = (w: WorkerRunMeta) => {
    onOpenAgentSession(w);
    setOpen(false);
  };

  return (
    <div className="ws-wave-dock-wrap" ref={wrapRef}>
      {open && (
        <div className="ws-wave-popover" role="menu">
          {activeWorkers.map((w) => (
            <button
              key={w.workerId}
              className="ws-wave-popover-row"
              onClick={() => handleRowClick(w)}
              title={w.title}
            >
              <AgentBrandIcon provider={w.provider} running={w.status === 'running'} size={13} />
              <span className="ws-wave-popover-row-task" title={w.taskId}>{taskLabel(w.taskId)}</span>
              <span className="ws-wave-popover-row-title">{w.title}</span>
              <span className={statusPillClass(w.status)}>{t(workerStatusLabelKey(w.status))}</span>
            </button>
          ))}
        </div>
      )}

      <button
        type="button"
        className="ws-wave-dock"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <span className={dotClass} />
        <span className="ws-wave-dock-label">{label}</span>
        <span className="ws-wave-dock-progress" aria-hidden="true">
          <span className="ws-wave-dock-progress-fill" style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
        <svg
          className={`ws-wave-dock-chevron${open ? ' open' : ''}`}
          width={11}
          height={11}
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9V3M3.5 5.5L6 3l2.5 2.5" />
        </svg>
      </button>
    </div>
  );
}
