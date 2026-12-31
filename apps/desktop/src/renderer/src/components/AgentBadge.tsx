import { Bot, ExternalLink } from 'lucide-react'
import ampColorUrl from '../assets/agent-icons/amp.svg'
import antigravityColorUrl from '@lobehub/icons-static-svg/icons/antigravity-color.svg'
import claudeColorUrl from '@lobehub/icons-static-svg/icons/claudecode-color.svg'
import clineMonoUrl from '@lobehub/icons-static-svg/icons/cline.svg'
import codexColorUrl from '@lobehub/icons-static-svg/icons/codex-color.svg'
import copilotMonoUrl from '@lobehub/icons-static-svg/icons/githubcopilot.svg'
import cursorMonoUrl from '@lobehub/icons-static-svg/icons/cursor.svg'
import devinMonoUrl from '../assets/agent-icons/devin.svg'
import factoryMonoUrl from '../assets/agent-icons/factory.svg'
import geminiColorUrl from '@lobehub/icons-static-svg/icons/geminicli-color.svg'
import gooseMonoUrl from '@lobehub/icons-static-svg/icons/goose.svg'
import hermesMonoUrl from '@lobehub/icons-static-svg/icons/hermesagent.svg'
import kiroColorUrl from '@lobehub/icons-static-svg/icons/kiro-color.svg'
import manusMonoUrl from '@lobehub/icons-static-svg/icons/manus.svg'
import opencodeMonoUrl from '@lobehub/icons-static-svg/icons/opencode.svg'
import roocodeMonoUrl from '@lobehub/icons-static-svg/icons/roocode.svg'
import traeColorUrl from '@lobehub/icons-static-svg/icons/trae-color.svg'
import windsurfMonoUrl from '@lobehub/icons-static-svg/icons/windsurf.svg'
import { formatAgentSessionTitle, selectDisplayAgentBadges } from '../../../shared/agent-sessions'
import type { AgentProviderId, AgentSession, AgentSessionStatus } from '../../../shared/types'
import { useI18n } from '../i18n'

interface IconSpec {
  url: string
  mode: 'color' | 'mono'
  rounded?: boolean
}

const PROVIDER_ICONS: Partial<Record<AgentProviderId, IconSpec>> = {
  amp: { url: ampColorUrl, mode: 'color', rounded: true },
  antigravity: { url: antigravityColorUrl, mode: 'color' },
  claude: { url: claudeColorUrl, mode: 'color' },
  codex: { url: codexColorUrl, mode: 'color', rounded: true },
  devin: { url: devinMonoUrl, mode: 'mono' },
  gemini: { url: geminiColorUrl, mode: 'color' },
  kiro: { url: kiroColorUrl, mode: 'color' },
  trae: { url: traeColorUrl, mode: 'color' },
  cursor: { url: cursorMonoUrl, mode: 'mono' },
  copilot: { url: copilotMonoUrl, mode: 'mono' },
  opencode: { url: opencodeMonoUrl, mode: 'mono' },
  windsurf: { url: windsurfMonoUrl, mode: 'mono' },
  cline: { url: clineMonoUrl, mode: 'mono' },
  roocode: { url: roocodeMonoUrl, mode: 'mono' },
  goose: { url: gooseMonoUrl, mode: 'mono' },
  manus: { url: manusMonoUrl, mode: 'mono' },
  hermes: { url: hermesMonoUrl, mode: 'mono' },
  factory: { url: factoryMonoUrl, mode: 'mono' }
}

export function AgentProviderIcon({
  provider,
  size = 12,
  className = ''
}: {
  provider: AgentProviderId
  size?: number
  className?: string
}) {
  const spec = PROVIDER_ICONS[provider]
  if (!spec) {
    return (
      <Bot
        style={{ width: size, height: size }}
        className={`shrink-0 text-[var(--text-secondary)] ${className}`}
      />
    )
  }

  if (spec.mode === 'mono') {
    return (
      <span
        aria-hidden="true"
        style={{
          width: size,
          height: size,
          WebkitMaskImage: `url("${spec.url}")`,
          maskImage: `url("${spec.url}")`,
          WebkitMaskRepeat: 'no-repeat',
          maskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskPosition: 'center',
          WebkitMaskSize: 'contain',
          maskSize: 'contain',
          backgroundColor: 'currentColor'
        }}
        className={`inline-block shrink-0 ${className}`}
      />
    )
  }

  return (
    <img
      src={spec.url}
      alt=""
      draggable={false}
      style={{ width: size, height: size }}
      className={`shrink-0 object-contain select-none ${spec.rounded ? 'rounded-[3px]' : ''} ${className}`}
    />
  )
}

function StatusDot({ status }: { status?: AgentSessionStatus | null }) {
  const { t } = useI18n()
  if (status === 'running') {
    return (
      <span className="relative flex h-1.5 w-1.5 shrink-0" title={t('agent.running')}>
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#22C55E] opacity-75" />
        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-[#22C55E]" />
      </span>
    )
  }
  if (status === 'review') {
    return (
      <span
        className="inline-block h-1.5 w-1.5 rounded-full bg-[#E5A00D] shrink-0"
        title={t('agent.review')}
      />
    )
  }
  return null
}

function CornerStatusDot({
  status,
  className = ''
}: {
  status?: AgentSessionStatus | null
  className?: string
}) {
  if (status === 'running') {
    return (
      <span
        className={`pointer-events-none absolute -top-[3px] -right-[3px] flex h-[6px] w-[6px] ${className}`}
      >
        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#22C55E] opacity-75" />
        <span className="relative inline-flex rounded-full h-[6px] w-[6px] bg-[#22C55E] ring-[1.5px] ring-[var(--bg-surface)]" />
      </span>
    )
  }
  if (status === 'review') {
    return (
      <span
        className={`pointer-events-none absolute -top-[3px] -right-[3px] inline-flex rounded-full h-[6px] w-[6px] bg-[#E5A00D] ring-[1.5px] ring-[var(--bg-surface)] ${className}`}
      />
    )
  }
  return null
}

interface PillProps {
  session: AgentSession
  extraCount?: number
  variant: 'list' | 'board' | 'drawer' | 'activity'
  iconOnly?: boolean
  onOpen?: (url: string) => void
}

export function AgentSessionPill({
  session,
  extraCount = 0,
  variant,
  iconOnly = false,
  onOpen
}: PillProps) {
  const { t } = useI18n()
  const statusText =
    session.status === 'running'
      ? t('agent.running')
      : session.status === 'review'
        ? t('agent.review')
        : session.status === 'idle'
          ? t('agent.idle')
          : session.status === 'done'
            ? t('agent.done')
            : ''
  const suffix = statusText ? t('agent.statusSuffix', { status: statusText }) : ''
  const canOpen = Boolean(session.url && onOpen)
  const displayTitle = formatAgentSessionTitle(session)
  const titleText =
    variant === 'activity'
      ? canOpen
        ? t('agent.openSession', { label: displayTitle, suffix: '' })
        : displayTitle
      : variant === 'list'
        ? canOpen
          ? t('agent.openSession', { label: displayTitle, suffix })
          : `${displayTitle}${suffix}`
        : canOpen
          ? t('agent.openSession', { label: session.label, suffix })
          : `${session.label}${suffix}`

  if (variant === 'drawer') {
    const labelText = formatAgentSessionTitle(session)
    const drawerClass =
      'inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] text-[length:var(--fs-meta)] font-medium transition-colors'

    if (canOpen && session.url) {
      return (
        <button
          type="button"
          onClick={() => onOpen?.(session.url!)}
          className={`${drawerClass} hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)]`}
          title={titleText}
        >
          <AgentProviderIcon provider={session.provider} size={14} />
          <StatusDot status={session.status} />
          <span className="truncate max-w-[320px]">{labelText}</span>
          <ExternalLink className="w-3 h-3 shrink-0 text-[var(--text-muted)]" />
        </button>
      )
    }

    return (
      <span className={drawerClass} title={titleText}>
        <AgentProviderIcon provider={session.provider} size={14} />
        <StatusDot status={session.status} />
        <span className="truncate max-w-[320px]">{labelText}</span>
      </span>
    )
  }

  const isActivity = variant === 'activity'
  const isListIconOnly = variant === 'list' && iconOnly
  const isListExpanded = variant === 'list' && !iconOnly

  const compactClass = isActivity
    ? 'shrink-0 inline-flex items-center gap-1 px-1.5 py-[2px] rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[10.5px] font-medium leading-none'
    : isListIconOnly
      ? 'shrink-0 inline-flex items-center gap-1 h-[20px] px-[5px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[10.5px] font-medium leading-none'
      : 'shrink-0 inline-flex items-center gap-1 px-1.5 py-[2px] rounded-[5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] text-[10.5px] font-medium leading-none'

  const content = isListIconOnly ? (
    <>
      <span className="relative inline-flex items-center justify-center">
        <AgentProviderIcon provider={session.provider} size={12} />
        <CornerStatusDot status={session.status} />
      </span>
      {extraCount > 0 && (
        <span className="text-[9.5px] text-[var(--text-muted)] tabular-nums">+{extraCount}</span>
      )}
    </>
  ) : isListExpanded ? (
    <>
      <span className="relative inline-flex items-center justify-center">
        <AgentProviderIcon provider={session.provider} size={12} />
        <CornerStatusDot status={session.status} className="agent-pill-corner-dot" />
      </span>
      <span className="agent-pill-inline-dot inline-flex items-center">
        <StatusDot status={session.status} />
      </span>
      <span className="agent-pill-label">{session.label}</span>
      {extraCount > 0 && (
        <span className="text-[9.5px] text-[var(--text-muted)] tabular-nums">+{extraCount}</span>
      )}
    </>
  ) : (
    <>
      <AgentProviderIcon provider={session.provider} size={isActivity ? 11 : 12} />
      {!isActivity && <StatusDot status={session.status} />}
      <span>{session.label}</span>
      {extraCount > 0 && (
        <span className="text-[9.5px] text-[var(--text-muted)] tabular-nums">+{extraCount}</span>
      )}
    </>
  )

  if (canOpen && session.url) {
    return (
      <button
        type="button"
        data-agent-pill={isListExpanded ? 'list' : undefined}
        onClick={(e) => {
          e.stopPropagation()
          onOpen?.(session.url!)
        }}
        className={`${compactClass} hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] transition-colors`}
        title={titleText}
        aria-label={titleText}
      >
        {content}
      </button>
    )
  }

  return (
    <span
      data-agent-pill={isListExpanded ? 'list' : undefined}
      className={compactClass}
      title={titleText}
      aria-label={titleText}
    >
      {content}
    </span>
  )
}

/** Render up to `maxVisible` distinct collaborating agent pills side-by-side in list or board views. */
export function AgentSessionBadges({
  sessions,
  variant,
  maxVisible = 2,
  iconOnly = false,
  onOpen
}: {
  sessions: AgentSession[]
  variant: 'list' | 'board' | 'activity'
  maxVisible?: number
  iconOnly?: boolean
  onOpen?: (url: string) => void
}) {
  const { visible, extraCount } = selectDisplayAgentBadges(sessions, maxVisible)
  if (visible.length === 0) return null

  return (
    <span className="inline-flex items-center gap-1 shrink-0">
      {visible.map((session, idx) => (
        <AgentSessionPill
          key={`${session.provider}:${session.sessionId ?? session.url ?? session.label}:${idx}`}
          session={session}
          extraCount={idx === visible.length - 1 ? extraCount : 0}
          variant={variant}
          iconOnly={iconOnly}
          onOpen={onOpen}
        />
      ))}
    </span>
  )
}
