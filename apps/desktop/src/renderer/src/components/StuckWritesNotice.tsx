import React, { useState } from 'react'
import type { StuckWrite } from '../../../shared/types'
import { resolveUserErrorMessageKey, useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { HeaderNotice } from './HeaderNotice'

const NO_WRITES: StuckWrite[] = []

/** Edits that did not reach GitHub and will not be sent again without a decision. */
export function StuckWritesNotice({ compact }: { compact: boolean }): React.ReactElement | null {
  const { t } = useI18n()
  const writes = useRailStore((s) => s.snapshot?.syncStatus.stuckWrites ?? NO_WRITES)
  const resolveStuckWrite = useRailStore((s) => s.resolveStuckWrite)
  const [busyId, setBusyId] = useState<number | null>(null)

  if (writes.length === 0) return null

  const resolve = async (id: number, action: 'retry' | 'discard'): Promise<void> => {
    setBusyId(id)
    try {
      await resolveStuckWrite(id, action)
    } finally {
      setBusyId(null)
    }
  }
  const actionClass =
    'h-[24px] px-2 rounded-md text-[length:var(--fs-meta)] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-45 transition-colors'

  return (
    <HeaderNotice
      label={t(compact ? 'stuckWrites.pillCompact' : 'stuckWrites.pill', { count: writes.length })}
      tooltip={t('stuckWrites.title')}
      dotClass="bg-red-500"
      width="w-[320px] max-w-[calc(100vw-24px)]"
    >
      <p className="px-3 pt-2.5 pb-2 text-[length:var(--fs-sm)] font-semibold text-[var(--text-primary)]">
        {t('stuckWrites.title')}
      </p>
      <ul className="max-h-[320px] overflow-y-auto">
        {writes.map((write) => (
          <li key={write.id} className="px-3 py-2.5 border-t border-[var(--border-subtle)]">
            <p className="text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] truncate">
              {t(`stuckWrites.kind.${write.kind}`)}
              {' · '}
              {write.issueNumber ? `#${write.issueNumber} ` : ''}
              {write.issueTitle}
            </p>
            <p className="mt-0.5 text-[length:var(--fs-meta)] leading-relaxed text-[var(--text-secondary)]">
              {write.state === 'uncertain'
                ? t('stuckWrites.uncertain')
                : t(resolveUserErrorMessageKey(write.error, 'mutation'))}
            </p>
            <div className="mt-1.5 -mx-2 flex items-center gap-1">
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(write.id, 'retry')}
                className={`${actionClass} text-[var(--accent-text)]`}
              >
                {t(write.state === 'uncertain' ? 'stuckWrites.sendAgain' : 'stuckWrites.retry')}
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => void resolve(write.id, 'discard')}
                className={`${actionClass} text-[var(--text-secondary)]`}
              >
                {t('stuckWrites.discard')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </HeaderNotice>
  )
}
