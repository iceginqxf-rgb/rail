import antigravityUrl from '../assets/agent-icons/antigravity.svg';
import claudeUrl from '../assets/agent-icons/claude.svg';
import codexUrl from '../assets/agent-icons/codex.svg';
import factoryUrl from '../assets/agent-icons/factory.svg';
import grokUrl from '../assets/agent-icons/grok.svg';
import piUrl from '../assets/agent-icons/pi.svg';
import type { TaskStatus, AgentBrand } from '../types';

const p = {
  width: 14,
  height: 14,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.45,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

export function IconTasks() {
  return (
    <svg {...p}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
    </svg>
  );
}

export function IconMilestone() {
  return (
    <svg {...p} width={13} height={13}>
      <path d="M8 2.2l1.9 3.8 4.2.6-3 3 .7 4.2L8 11.9 4.2 13.8 4.9 9.6l-3-3 4.2-.6L8 2.2z" />
    </svg>
  );
}

export function IconAgents() {
  return (
    <svg {...p}>
      <rect x="3" y="4.5" width="10" height="8" rx="2.2" />
      <path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.5h4" />
    </svg>
  );
}

export function IconUser() {
  return (
    <svg {...p}>
      <circle cx="8" cy="5.2" r="2.6" />
      <path d="M3.4 13.6c.7-2.6 2.5-3.9 4.6-3.9s3.9 1.3 4.6 3.9" />
    </svg>
  );
}

export function IconAlert() {
  return (
    <svg {...p}>
      <path d="M8 2.6 13.9 13H2.1L8 2.6z" />
      <path d="M8 6.6v3" />
      <path d="M8 11.4h.01" />
    </svg>
  );
}

export function IconPr({ state }: { state?: 'OPEN' | 'MERGED' | 'CLOSED' }) {
  const color =
    state === 'MERGED'
      ? 'var(--pr-merged)'
      : state === 'CLOSED'
        ? 'var(--danger)'
        : state === 'OPEN'
          ? 'var(--status-review)'
          : 'currentColor';
  if (state === 'MERGED') {
    return (
      <svg {...p} style={{ color, flexShrink: 0 }}>
        <circle cx="4.5" cy="3.5" r="1.5" />
        <circle cx="4.5" cy="12.5" r="1.5" />
        <circle cx="11.5" cy="11.5" r="1.5" />
        <path d="M4.5 5v6M6 3.5h2.5a3 3 0 0 1 3 3V10" />
      </svg>
    );
  }
  return (
    <svg {...p} style={{ color, flexShrink: 0 }}>
      <circle cx="4.5" cy="3.5" r="1.5" />
      <circle cx="4.5" cy="12.5" r="1.5" />
      <circle cx="11.5" cy="12.5" r="1.5" />
      <path d="M4.5 5v6M11.5 11V6a2 2 0 0 0-2-2H8" />
    </svg>
  );
}

export function IconFile() {
  return (
    <svg {...p} style={{ flexShrink: 0 }}>
      <path d="M9.5 2H4.5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 2z" />
      <path d="M9.5 2v3.5H13" />
    </svg>
  );
}

export function IconIssue() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="currentColor"
      stroke="none"
      style={{ flexShrink: 0, opacity: 0.85 }}
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function IconPlus() {
  return (
    <svg {...p}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function IconClose() {
  return (
    <svg {...p} width={12} height={12}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

export function IconCheck() {
  return (
    <svg {...p} width={12} height={12} strokeWidth={2}>
      <path d="M3.2 8.2l3 3 6.6-6.6" />
    </svg>
  );
}

export function IconSearch() {
  return (
    <svg {...p} width={13} height={13} style={{ flexShrink: 0, opacity: 0.55 }}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L13 13" />
    </svg>
  );
}

export function IconFilter() {
  return (
    <svg {...p} width={13} height={13}>
      <path d="M2.5 4h11M4.5 8h7M6.5 12h3" />
    </svg>
  );
}

export function IconChevron({ open }: { open: boolean }) {
  return (
    <svg
      {...p}
      width={12}
      height={12}
      style={{
        transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
        transition: 'transform 0.14s ease',
        flexShrink: 0,
      }}
    >
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

export function IconChevronDown({ collapsed }: { collapsed?: boolean }) {
  return (
    <svg
      {...p}
      width={11}
      height={11}
      style={{
        transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
        transition: 'transform 0.14s ease',
        flexShrink: 0,
      }}
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

export function IconSend() {
  return (
    <svg {...p} width={13} height={13}>
      <path d="M8 12.5V3.5M4.5 7L8 3.5 11.5 7" />
    </svg>
  );
}

export function IconStop() {
  return (
    <svg width={10} height={10} viewBox="0 0 10 10" aria-hidden="true">
      <rect x="1" y="1" width="8" height="8" rx="1.2" fill="currentColor" />
    </svg>
  );
}

export function IconInbox() {
  return (
    <svg {...p}>
      <path d="M2.5 9l1.8-5.5h7.4L13.5 9v3.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V9z" />
      <path d="M2.5 9h3l1 1.8h3L10.5 9h3" />
    </svg>
  );
}

export function IconSettings() {
  return (
    <svg {...p}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2v1.5M8 12.5V14M2 8h1.5M12.5 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M12.2 3.8l-1.1 1.1M4.9 11.1l-1.1 1.1" />
    </svg>
  );
}

export function IconRefresh({ spin }: { spin?: boolean }) {
  return (
    <svg {...p} width={13} height={13} className={spin ? 'ws-spin' : undefined}>
      <path d="M13 8a5 5 0 1 1-1.5-3.6" />
      <path d="M13 3.2v2.4h-2.4" />
    </svg>
  );
}

/**
 * Status icon geometry & palette for the Tasks kanban.
 */
export function IconStatus({
  status,
  waiting,
  size = 14,
}: {
  status: TaskStatus;
  waiting?: boolean;
  size?: number;
}) {
  if (waiting) {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="7" cy="7" r="5.5" stroke="var(--warning)" strokeWidth="1.45" />
        <circle cx="7" cy="7" r="2.4" fill="var(--warning)" />
      </svg>
    );
  }
  if (status === 'done') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="7" cy="7" r="6" fill="var(--status-done)" />
        <path
          d="M4.35 7.25L6.1 9L9.7 5.2"
          stroke="var(--status-cutout)"
          strokeWidth="1.55"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'canceled') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="7" cy="7" r="6" fill="var(--status-canceled)" />
        <path
          d="M4.85 4.85L9.15 9.15M9.15 4.85L4.85 9.15"
          stroke="var(--status-cutout)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (status === 'in_progress') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="7" cy="7" r="5.5" stroke="var(--status-progress)" strokeWidth="1.45" />
        <path d="M7 3.8A3.2 3.2 0 0 1 7 10.2V3.8Z" fill="var(--status-progress)" />
      </svg>
    );
  }
  if (status === 'in_review') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="7" cy="7" r="5.5" stroke="var(--status-review)" strokeWidth="1.45" />
        <path d="M7 3.8A3.2 3.2 0 1 1 3.8 7H7V3.8Z" fill="var(--status-review)" />
      </svg>
    );
  }
  if (status === 'staging' || status.startsWith('gh:')) {
    const staging = status === 'staging';
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}
        stroke={staging ? 'var(--status-review)' : 'var(--text-secondary)'} strokeWidth="1.4" strokeLinejoin="round">
        {staging ? <>
          <circle cx="7" cy="7" r="5.5" />
          <path d="M4 7l2 2 4-4" />
        </> : <path d="M7 1.5 12.5 7 7 12.5 1.5 7Z" />}
      </svg>
    );
  }
  if (status === 'backlog') {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <circle
          cx="7"
          cy="7"
          r="5.5"
          stroke="var(--status-backlog)"
          strokeWidth="1.45"
          strokeDasharray="1.4 2.056"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
      <circle cx="7" cy="7" r="5.5" stroke="var(--status-todo)" strokeWidth="1.45" />
    </svg>
  );
}

/**
 * Priority badge geometry & palette for task rows.
 */
export function IconPriorityBars({
  priority,
}: {
  priority?: 'Urgent' | 'High' | 'Medium' | 'Low' | null;
}) {
  if (!priority) {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0, opacity: 0.32 }}>
        <rect x="1.3" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
        <rect x="5.8" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
        <rect x="10.3" y="6.3" width="2.4" height="1.4" rx="0.5" fill="var(--priority-active)" />
      </svg>
    );
  }
  if (priority === 'Urgent') {
    return (
      <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
        <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--priority-active)" />
        <rect x="6.35" y="3.5" width="1.3" height="4.4" rx="0.65" fill="var(--status-cutout)" />
        <circle cx="7" cy="9.8" r="0.8" fill="var(--status-cutout)" />
      </svg>
    );
  }
  const bars = priority === 'High' ? 3 : priority === 'Medium' ? 2 : 1;
  return (
    <svg width="13" height="13" viewBox="0 0 14 14" fill="none" style={{ flexShrink: 0 }}>
      <rect x="1.5" y="7.6" width="2.3" height="4.2" rx="0.65" fill={bars >= 1 ? 'var(--priority-active)' : 'var(--priority-inactive)'} />
      <rect x="5.75" y="5.0" width="2.3" height="6.8" rx="0.65" fill={bars >= 2 ? 'var(--priority-active)' : 'var(--priority-inactive)'} />
      <rect x="10" y="2.4" width="2.3" height="9.4" rx="0.65" fill={bars >= 3 ? 'var(--priority-active)' : 'var(--priority-inactive)'} />
    </svg>
  );
}

const BRAND_ICON_SPECS: Record<
  AgentBrand,
  { url: string; mode: 'color' | 'mono'; rounded?: boolean }
> = {
  droid: { url: factoryUrl, mode: 'mono' },
  codex: { url: codexUrl, mode: 'color', rounded: true },
  claude: { url: claudeUrl, mode: 'color' },
  antigravity: { url: antigravityUrl, mode: 'color' },
  grok: { url: grokUrl, mode: 'mono' },
  pi: { url: piUrl, mode: 'mono' },
};

/**
 * Authentic coding agent brand logo
 * with a smooth specular mirror sheen animation when running.
 */
export function AgentBrandIcon({
  provider,
  running = false,
  statusDot = null,
  size = 16,
}: {
  provider: AgentBrand;
  running?: boolean;
  statusDot?: 'waiting' | 'failed' | null;
  size?: number;
}) {
  const spec = BRAND_ICON_SPECS[provider] || BRAND_ICON_SPECS.antigravity;
  const radius = Math.max(3, Math.round(size * 0.25));

  return (
    <span className="ws-brand-outer" style={{ width: size, height: size }}>
      <span
        className={`ws-brand-badge ${running ? 'ws-sheen-running' : ''}`}
        style={{ width: size, height: size, borderRadius: radius }}
      >
        {spec.mode === 'mono' ? (
          <span
            aria-hidden="true"
            className="ws-brand-mono"
            style={{
              width: size,
              height: size,
              WebkitMaskImage: `url("${spec.url}")`,
              maskImage: `url("${spec.url}")`,
            }}
          />
        ) : (
          <img
            src={spec.url}
            alt=""
            draggable={false}
            style={{
              width: size,
              height: size,
              objectFit: 'contain',
              display: 'block',
              borderRadius: spec.rounded ? radius : 0,
            }}
          />
        )}
      </span>
      {statusDot === 'waiting' && <span className="ws-corner-dot waiting" />}
      {statusDot === 'failed' && <span className="ws-corner-dot failed" />}
    </span>
  );
}
