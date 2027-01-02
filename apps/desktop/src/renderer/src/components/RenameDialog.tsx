import React, { useEffect, useRef, useState } from 'react'
import { useEscapeLayer } from '../hooks/useEscapeLayer'
import { useI18n } from '../i18n'

export function RenameDialog({
  open,
  title,
  initialValue,
  placeholder,
  confirmLabel,
  invalidMessage,
  onClose,
  onConfirm
}: {
  open: boolean
  title: string
  initialValue: string
  placeholder?: string
  confirmLabel?: string
  invalidMessage?: string
  onClose: () => void
  onConfirm: (nextName: string) => Promise<void>
}): React.ReactElement | null {
  const { t } = useI18n()
  const [value, setValue] = useState(initialValue)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setValue(initialValue)
    setError(null)
    setBusy(false)
    const timer = window.setTimeout(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, initialValue])

  const close = (): void => {
    if (!busy) onClose()
  }

  useEscapeLayer(open, close, true)

  if (!open) return null

  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (busy) return
    const trimmed = value.trim()
    if (!trimmed) {
      setError(invalidMessage ?? t('renameDialog.required'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onConfirm(trimmed)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] bg-black/45 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={close}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => void submit(event)}
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-[380px] rounded-[12px] bg-[var(--bg-canvas)] shadow-[var(--shadow-popover)] p-4 space-y-3"
      >
        <h2 className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)]">{title}</h2>
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            setError(null)
          }}
          disabled={busy}
          placeholder={placeholder ?? t('renameDialog.placeholder')}
          aria-label={title}
          className={`w-full h-[34px] px-3 rounded-[8px] bg-[var(--bg-surface)] border text-[length:var(--fs-meta)] text-[var(--text-primary)] outline-none disabled:opacity-60 ${
            error ? 'border-red-500/60 focus:border-red-500' : 'border-[var(--border-subtle)] focus:border-[var(--accent)]'
          }`}
        />
        {error && <div className="text-[length:var(--fs-xs)] text-red-500">{error}</div>}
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
            disabled={busy || !value.trim()}
            className="h-[30px] px-3 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium disabled:opacity-45"
          >
            {confirmLabel ?? t('common.save')}
          </button>
        </div>
      </form>
    </div>
  )
}
