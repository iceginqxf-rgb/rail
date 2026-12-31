import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Magnet, Pin, RefreshCw, Search, ShieldAlert, X } from 'lucide-react'
import { classifyDockTarget, sortDockApps } from '../../../shared/dock-targets'
import type { RunningAppInfo } from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'

interface DockPopoverProps {
  compact: boolean
}

function renderSwitch(
  checked: boolean,
  onToggle: (next: boolean) => void,
  label: string
): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onToggle(!checked)}
      className={`relative w-[28px] h-[16px] rounded-full border transition-colors shrink-0 ${
        checked
          ? 'bg-[var(--accent)] border-transparent'
          : 'bg-[var(--bg-surface)] border-[var(--border-strong)]'
      }`}
    >
      <span
        className={`block w-[12px] h-[12px] rounded-full bg-[var(--bg-canvas)] shadow-2xs transition-transform ${
          checked ? 'translate-x-[13px]' : 'translate-x-[1px]'
        }`}
      />
    </button>
  )
}

export function DockPopover({ compact }: DockPopoverProps): React.ReactElement | null {
  const { t } = useI18n()
  const {
    dockState,
    runningApps,
    loadingRunningApps,
    refreshRunningApps,
    attachToApp,
    detachFromApp,
    updateDockOptions,
    requestDockAccessibility
  } = useRailStore()

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    void refreshRunningApps()
    setQuery('')
    setActiveIdx(0)
    requestAnimationFrame(() => inputRef.current?.focus())

    const onPointerDown = (e: MouseEvent): void => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, refreshRunningApps])

  const filteredApps = useMemo(() => sortDockApps(runningApps, query), [runningApps, query])

  useEffect(() => {
    setActiveIdx(0)
  }, [filteredApps])

  useEffect(() => {
    if (!open) return
    rowRefs.current[activeIdx]?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIdx, filteredApps])

  const isAttached = Boolean(dockState?.enabled && dockState.targetBundleId)
  const side = dockState?.side ?? 'right'
  const autoFitTarget = dockState?.autoFitTarget ?? true
  const autoHideWithTarget = dockState?.autoHideWithTarget ?? true

  const selectApp = useCallback(
    (appItem: RunningAppInfo): void => {
      void attachToApp({
        bundleId: appItem.bundleId,
        appName: appItem.name,
        side,
        autoFitTarget,
        autoHideWithTarget
      })
      setOpen(false)
    },
    [attachToApp, side, autoFitTarget, autoHideWithTarget]
  )

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (filteredApps.length > 0) {
        setActiveIdx((idx) => (idx + 1) % filteredApps.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (filteredApps.length > 0) {
        setActiveIdx((idx) => (idx - 1 + filteredApps.length) % filteredApps.length)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const target = filteredApps[activeIdx]
      if (target) {
        selectApp(target)
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    }
  }

  if (dockState && !dockState.supported) {
    return null
  }

  const statusDotClass =
    dockState?.status === 'docked' ? 'bg-emerald-500/80' : 'bg-[var(--text-muted)]'

  return (
    <div ref={containerRef} className={`relative no-drag ${isAttached ? 'min-w-0' : 'shrink-0'}`}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex max-w-full items-center gap-1.5 h-[26px] px-2 rounded-md text-[length:var(--fs-ui)] font-medium transition-colors ${
          isAttached
            ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
        }`}
        title={
          isAttached
            ? t('dock.attachedTo', { app: dockState?.targetAppName ?? dockState?.targetBundleId ?? '' })
            : t('dock.attachTooltip')
        }
      >
        <Magnet
          className={`w-3.5 h-3.5 shrink-0 ${
            isAttached ? 'text-[var(--text-secondary)]' : ''
          }`}
        />
        {isAttached ? (
          <>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDotClass}`} />
            <span className="truncate max-w-[84px]">{dockState?.targetAppName}</span>
          </>
        ) : (
          !compact && <span>{t('dock.attachLabel')}</span>
        )}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-[32px] z-50 flex flex-col w-[272px] max-h-[calc(100vh-48px)] rounded-[10px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden select-none"
        >
          {/* Quiet Header */}
          <div className="px-3 pt-2.5 pb-1.5 flex items-center justify-between">
            <span className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
              {t('dock.header')}
            </span>
            {isAttached ? (
              <button
                type="button"
                onClick={() => {
                  void detachFromApp()
                  setOpen(false)
                }}
                className="text-[10.5px] font-medium text-[var(--text-muted)] hover:text-red-400 px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--bg-hover)] transition-colors"
              >
                {t('dock.detach')}
              </button>
            ) : (
              <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                {t('dock.chooseWindow')}
              </span>
            )}
          </div>

          {/* Refined Smaller Pill Search Bar */}
          <div className="px-2.5 pb-2">
            <div className="h-[25px] px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus-within:border-[var(--border-strong)] flex items-center gap-1.5 transition-colors">
              <Search className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={t('dock.filterPlaceholder')}
                className="flex-1 min-w-0 bg-transparent text-[length:var(--fs-meta)] font-medium text-[var(--text-primary)] placeholder:text-[length:var(--fs-xs)] outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('')
                    inputRef.current?.focus()
                  }}
                  className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                  title={t('dock.clearFilter')}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={() => void refreshRunningApps()}
                className="p-0.5 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
                title={t('dock.refreshTooltip')}
              >
                <RefreshCw className={`w-3 h-3 ${loadingRunningApps ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Clean App List */}
          <div className="min-h-0 pl-1.5 pr-2.5 pb-1.5 max-h-[240px] overflow-y-auto space-y-0.5">
            {loadingRunningApps && filteredApps.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-[11px] font-medium text-[var(--text-muted)]">
                {t('dock.loadingApps')}
              </div>
            ) : filteredApps.length === 0 ? (
              <div className="px-2.5 py-4 text-center text-[11px] font-medium text-[var(--text-muted)]">
                {t('dock.noMatchingApps')}
              </div>
            ) : (
              filteredApps.map((appItem, idx) => {
                const { hostName } = classifyDockTarget(appItem)
                const selected = dockState?.enabled && dockState.targetBundleId === appItem.bundleId
                const isHighlighted = idx === activeIdx
                return (
                  <button
                    key={appItem.bundleId}
                    title={appItem.bundleId}
                    ref={(el) => {
                      rowRefs.current[idx] = el
                    }}
                    type="button"
                    onMouseEnter={() => setActiveIdx(idx)}
                    onClick={() => selectApp(appItem)}
                    className={`w-full h-[29px] px-2 rounded-[6px] flex items-center justify-between gap-2 transition-colors ${
                      selected
                        ? 'bg-[var(--bg-active-nav)] text-[var(--text-primary)]'
                        : isHighlighted
                          ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {appItem.iconDataUrl ? (
                        <img
                          src={appItem.iconDataUrl}
                          alt={appItem.name}
                          className="w-[15px] h-[15px] rounded-[3.5px] shrink-0"
                        />
                      ) : (
                        <span className="w-[15px] h-[15px] rounded-[3.5px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] shrink-0" />
                      )}
                      <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {appItem.name}
                      </span>
                    </span>

                    <span className="flex items-center gap-1.5 shrink-0">
                      {hostName && (
                        <Pin aria-label={hostName} className="w-3 h-3 text-[var(--accent-text)]" />
                      )}
                      {appItem.hasVisibleWindow && (
                        <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                          {t('dock.visible')}
                        </span>
                      )}
                      {selected && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />
                      )}
                    </span>
                  </button>
                )
              })
            )}
          </div>

          {/* Restrained Options Footer */}
          <div className="px-3 py-2.5 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                {t('dock.side')}
              </span>
              <div className="grid grid-cols-2 gap-0.5 bg-[var(--bg-surface)] p-0.5 rounded-[6px] border border-[var(--border-subtle)] w-[96px]">
                {(['left', 'right'] as const).map((dir) => (
                  <button
                    key={dir}
                    type="button"
                    onClick={() => void updateDockOptions({ side: dir })}
                    className={`py-0.5 rounded-[4px] text-[10.5px] font-medium transition-colors ${
                      side === dir
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {dir === 'left' ? t('dock.sideLeft') : t('dock.sideRight')}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between h-[22px]">
              <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                {t('dock.autoFit')}
              </span>
              {renderSwitch(
                autoFitTarget,
                (next) => void updateDockOptions({ autoFitTarget: next }),
                t('dock.autoFit')
              )}
            </div>

            <div className="flex items-center justify-between h-[22px]">
              <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                {t('dock.autoHide')}
              </span>
              {renderSwitch(
                autoHideWithTarget,
                (next) => void updateDockOptions({ autoHideWithTarget: next }),
                t('dock.autoHide')
              )}
            </div>

            {dockState &&
              (dockState.axTrusted ? (
                <div className="flex items-center justify-between h-[22px]">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    {t('dock.axTitle')}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                    <span>{t('dock.axGranted')}</span>
                  </span>
                </div>
              ) : (
                <div className="mt-1 flex items-center justify-between gap-2 px-2 py-1.5 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10.5px] font-medium text-[var(--text-secondary)]">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                    <span className="truncate">{t('dock.axHint')}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => void requestDockAccessibility()}
                    className="shrink-0 px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-active-nav)] hover:bg-[var(--bg-hover)] text-[10.5px] font-semibold text-[var(--text-primary)] transition-colors"
                  >
                    {t('dock.axGrantBtn')}
                  </button>
                </div>
              ))}
          </div>
        </div>
      )}
    </div>
  )
}
