import React, { useEffect, useRef, useState } from 'react'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n } from '../i18n'

export function CreateMilestoneModal({
  open,
  onClose,
  onCreate
}: {
  open: boolean
  onClose: () => void
  onCreate: (input: { title: string; notes?: string; targetDate?: string }) => Promise<void> | void
}): React.ReactElement | null {
  const { t } = useI18n()
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [targetDate, setTargetDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setTitle('')
    setNotes('')
    setTargetDate('')
    setError(null)
    setBusy(false)
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open])

  const close = (): void => {
    if (!busy) onClose()
  }

  useEscapeLayer(open, close, { isModal: true })

  if (!open) return null

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    const trimmed = title.trim()
    if (!trimmed) {
      setError(t('milestones.createEmptyError'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onCreate({
        title: trimmed,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(targetDate ? { targetDate } : {})
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/40 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={close}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={t('milestones.createTitle')}
        onSubmit={(event) => void submit(event)}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[400px] rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] p-4 space-y-3"
      >
        <h2 className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">
          {t('milestones.createTitle')}
        </h2>
        <input
          ref={inputRef}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value)
            setError(null)
          }}
          disabled={busy}
          placeholder={t('milestones.titlePlaceholder')}
          aria-label={t('milestones.titlePlaceholder')}
          className="w-full h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
        />
        <textarea
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          disabled={busy}
          rows={3}
          placeholder={t('milestones.notesPlaceholder')}
          aria-label={t('milestones.notesPlaceholder')}
          className="w-full p-3 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none resize-y disabled:opacity-60"
        />
        <label className="block space-y-1 text-[length:var(--fs-xs)] font-medium text-[var(--text-muted)]">
          <span>{t('milestones.targetDate')}</span>
          <input
            type="date"
            value={targetDate}
            onChange={(event) => setTargetDate(event.target.value)}
            disabled={busy}
            className="w-full h-[32px] px-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60"
          />
        </label>
        {error && <div className="text-[length:var(--fs-xs)] text-red-500 break-words">{error}</div>}
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={close}
            disabled={busy}
            className="h-[30px] px-3 rounded-[7px] bg-[var(--bg-surface)] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45"
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            disabled={busy || !title.trim()}
            className="h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-45"
          >
            {busy ? t('common.creating') : t('common.create')}
          </button>
        </div>
      </form>
    </div>
  )
}
