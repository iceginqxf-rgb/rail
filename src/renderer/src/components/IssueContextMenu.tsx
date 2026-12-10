import React, { useEffect, useRef } from 'react'
import { Bot, ExternalLink, Link2, Terminal, Trash2 } from 'lucide-react'
import { makeWorktreeKey } from '../../../shared/agent-dispatch'
import { formatIssueAgentPrompt, formatIssueUrl } from '../../../shared/issue-copy'
import type { RailIssue } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    document.body.removeChild(ta)
  }
}

export function IssueContextMenu({
  issue,
  position,
  onClose
}: {
  issue: RailIssue
  position: { x: number; y: number }
  onClose: () => void
}): React.ReactElement {
  const { t, resolvedLanguage: lang } = useI18n()
  const { snapshot, showToast, openDispatchModal, removeWorktree, selectIssue } = useRailStore()
  const menuRef = useRef<HTMLDivElement>(null)

  const issueUrl = formatIssueUrl(issue)
  const hasWorktree = Boolean(
    issue.repoNameWithOwner &&
      issue.number > 0 &&
      snapshot?.worktrees.some(
        (w) =>
          makeWorktreeKey(w.repoNameWithOwner, w.issueNumber) ===
          makeWorktreeKey(issue.repoNameWithOwner, issue.number)
      )
  )
  const width = 224
  const estimatedHeight = (issueUrl ? 156 : 116) + (hasWorktree ? 34 : 0)
  const left = Math.max(10, Math.min(position.x, window.innerWidth - width - 10))
  const top = Math.max(10, Math.min(position.y, window.innerHeight - estimatedHeight - 10))

  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    const handleDismiss = () => onClose()

    window.addEventListener('mousedown', handleMouseDown, true)
    window.addEventListener('contextmenu', handleMouseDown, true)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', handleDismiss)
    window.addEventListener('scroll', handleDismiss, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown, true)
      window.removeEventListener('contextmenu', handleMouseDown, true)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleDismiss)
      window.removeEventListener('scroll', handleDismiss, true)
    }
  }, [onClose])

  const rowClass =
    'w-full h-[30px] px-2.5 rounded-[6px] flex items-center gap-2 text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:pointer-events-none transition-colors text-left'

  return (
    <div
      ref={menuRef}
      style={{ left, top, width }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] p-1.5 select-none"
    >
      <button
        type="button"
        onClick={() => {
          openDispatchModal(issue)
          onClose()
        }}
        className={rowClass}
      >
        <Terminal className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
        <span className="truncate">{t('contextMenu.dispatchAgent')}</span>
      </button>

      {hasWorktree && (
        <button
          type="button"
          onClick={() => {
            void removeWorktree({
              repoNameWithOwner: issue.repoNameWithOwner,
              issueNumber: issue.number
            }).then((res) => {
              if (res.removed) {
                showToast(t('toast.worktreeCleaned', { number: issue.number }))
              } else if (res.needsForce) {
                selectIssue(issue.projectItemId)
                showToast(t('toast.worktreeDirtyWarning', { count: res.dirtyCount ?? 1 }))
              } else if (res.error) {
                selectIssue(issue.projectItemId)
                showToast(t('toast.worktreeRemoveFailed', { error: res.error }))
              }
            })
            onClose()
          }}
          className={rowClass}
        >
          <Trash2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
          <span className="truncate">{t('contextMenu.cleanupWorktree')}</span>
        </button>
      )}

      <div className="my-1 border-t border-[var(--border-subtle)]" />

      <button
        type="button"
        onClick={() => {
          void copyText(formatIssueAgentPrompt(issue, lang)).then(() =>
            showToast(t('toast.copiedForAgent'))
          )
          onClose()
        }}
        className={rowClass}
      >
        <Bot className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        <span className="truncate">{t('contextMenu.copyForAgent')}</span>
      </button>

      <button
        type="button"
        disabled={!issueUrl}
        onClick={() => {
          if (!issueUrl) return
          void copyText(issueUrl).then(() => showToast(t('toast.copiedLink')))
          onClose()
        }}
        className={rowClass}
      >
        <Link2 className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
        <span className="truncate">{t('contextMenu.copyLink')}</span>
      </button>

      {issueUrl && (
        <>
          <div className="my-1 border-t border-[var(--border-subtle)]" />
          <button
            type="button"
            onClick={() => {
              void window.rail.openExternal(issueUrl)
              onClose()
            }}
            className={rowClass}
          >
            <ExternalLink className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="truncate">{t('contextMenu.openInGithub')}</span>
          </button>
        </>
      )}
    </div>
  )
}
