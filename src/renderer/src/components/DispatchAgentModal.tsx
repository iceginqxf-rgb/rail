import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderGit2,
  GitBranch,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Terminal,
  X
} from 'lucide-react'
import {
  buildIssueBranchName,
  buildIssueWorktreePath,
  compressHomePath,
  DISPATCH_AGENT_SPECS,
  DISPATCH_TERMINAL_SPECS,
  formatDispatchPrompt,
  makeWorktreeKey,
  normalizeRepoKey,
  type DispatchResumeContext
} from '../../../shared/agent-dispatch'
import { confirmedDispatchBlockers, getDispatchBlockers, parseCachedAgentSessions } from '../../../shared/helpers'
import type {
  DispatchAgentCliId,
  DispatchAgentCliInfo,
  DispatchTerminalId,
  LocalRepoValidation,
  WorktreePreflightResult
} from '../../../shared/types'
import { useI18n } from '../i18n'
import { useRailStore } from '../store/useRailStore'
import { AgentProviderIcon } from './AgentBadge'

export function DispatchAgentModal({
  compact = false
}: {
  compact?: boolean
}): React.ReactElement | null {
  const { t, resolvedLanguage } = useI18n()
  const {
    snapshot,
    dispatchModalIssue: issue,
    dispatchEnv,
    closeDispatchModal,
    openDispatchModal,
    loadDispatchEnv,
    pickAndBindLocalRepo,
    preflightWorktree,
    dispatchIssue,
    installAgentCli,
    showToast
  } = useRailStore()

  const [agentCli, setAgentCli] = useState<DispatchAgentCliId>('claude')
  const [terminalApp, setTerminalApp] = useState<DispatchTerminalId>('terminal')
  const [prompt, setPrompt] = useState('')
  const [promptDirty, setPromptDirty] = useState(false)
  const [pickingDir, setPickingDir] = useState(false)
  const [dirWarning, setDirWarning] = useState<string | null>(null)
  const [dirError, setDirError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const [confirmInstallAgent, setConfirmInstallAgent] = useState<DispatchAgentCliInfo | null>(null)
  const [installingAgentId, setInstallingAgentId] = useState<DispatchAgentCliId | null>(null)
  const [installLaunching, setInstallLaunching] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)
  const [refreshingEnv, setRefreshingEnv] = useState(false)
  const [copiedInstallCmd, setCopiedInstallCmd] = useState(false)
  const [blockerConfirmation, setBlockerConfirmation] = useState<{
    issueId: string
    blockerIds: string[]
  } | null>(null)
  const [preflight, setPreflight] = useState<WorktreePreflightResult | null>(null)
  const [preflightLoading, setPreflightLoading] = useState(false)
  const initializedForItemRef = useRef<string | null>(null)

  const repoKey = issue ? normalizeRepoKey(issue.repoNameWithOwner) : ''
  const boundLocalPath = repoKey ? snapshot?.repoLocalPaths?.[repoKey] ?? null : null
  const existingWorktree = useMemo(() => {
    if (!issue || !snapshot) return null
    const targetKey = makeWorktreeKey(issue.repoNameWithOwner, issue.number)
    return (
      snapshot.worktrees.find(
        (w) => makeWorktreeKey(w.repoNameWithOwner, w.issueNumber) === targetKey
      ) ?? null
    )
  }, [issue, snapshot])

  const branchName = existingWorktree?.branchName ?? (issue ? buildIssueBranchName(issue.number) : '')
  const worktreePreviewPath =
    existingWorktree?.worktreePath ??
    (issue && dispatchEnv
      ? buildIssueWorktreePath(dispatchEnv.worktreesRoot, issue.repoNameWithOwner, issue.number)
      : issue
        ? `~/.rail/worktrees/${buildIssueBranchName(issue.number)}`
        : '')

  const syncedBlockers = useMemo(
    () => (issue ? getDispatchBlockers(snapshot?.issues ?? [], issue.issueId) : null),
    [issue, snapshot?.issues]
  )
  const openBlockers = syncedBlockers ?? []
  const confirmedBlockerIds = blockerConfirmation?.issueId === issue?.issueId
    ? blockerConfirmation?.blockerIds
    : undefined
  const overrideBlockerGuard = openBlockers.length > 0 &&
    confirmedDispatchBlockers(openBlockers, confirmedBlockerIds)
  const firstOpenBlocker = openBlockers[0] ?? null
  const firstMatchedBlockerIssue = useMemo(() => {
    if (!firstOpenBlocker || !snapshot) return null
    return (
      snapshot.issues.find(
        (candidate) =>
          candidate.issueId === firstOpenBlocker.id ||
          (firstOpenBlocker.repoNameWithOwner &&
            candidate.repoNameWithOwner === firstOpenBlocker.repoNameWithOwner &&
            candidate.number === firstOpenBlocker.number)
      ) ?? null
    )
  }, [firstOpenBlocker, snapshot])

  const hasRunningCachedSession = useMemo(
    () => (issue ? parseCachedAgentSessions(issue).some((s) => s.status === 'running') : false),
    [issue]
  )

  const resumeContext = useMemo<DispatchResumeContext | undefined>(() => {
    if (!existingWorktree) return undefined
    return {
      reused: true,
      behindCount: preflight?.behindCount,
      aheadCount: preflight?.aheadCount ?? undefined,
      dirtyCount: preflight?.dirtyCount,
      baseRef: preflight?.baseRef
    }
  }, [existingWorktree, preflight])

  // Initialize defaults when modal opens for a given issue
  useEffect(() => {
    if (!issue) {
      initializedForItemRef.current = null
      setConfirmInstallAgent(null)
      setInstallingAgentId(null)
      setInstallError(null)
      setCopiedInstallCmd(false)
      setBlockerConfirmation(null)
      setPreflight(null)
      setPreflightLoading(false)
      return
    }
    initializedForItemRef.current = null
    setPrompt(formatDispatchPrompt(issue, resolvedLanguage, { branchName }))
    setPromptDirty(false)
    setDirWarning(null)
    setDirError(null)
    setSubmitError(null)
    setSubmitting(false)
    setConfirmInstallAgent(null)
    setInstallingAgentId(null)
    setInstallError(null)
    setCopiedInstallCmd(false)
    setBlockerConfirmation(null)
    setPreflight(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issue?.projectItemId])

  // Run worktree preflight when reusing an existing worktree
  useEffect(() => {
    if (!issue || !existingWorktree || !issue.repoNameWithOwner || issue.number <= 0) {
      setPreflight(null)
      setPreflightLoading(false)
      return
    }
    let cancelled = false
    setPreflightLoading(true)
    void preflightWorktree(issue.repoNameWithOwner, issue.number, true)
      .then((res) => {
        if (!cancelled) setPreflight(res)
      })
      .catch(() => {
        if (!cancelled) setPreflight(null)
      })
      .finally(() => {
        if (!cancelled) setPreflightLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [issue?.projectItemId, issue?.repoNameWithOwner, issue?.number, existingWorktree?.worktreePath, preflightWorktree])

  // Update default prompt on language / preflight change unless user edited it
  useEffect(() => {
    if (!issue || promptDirty) return
    setPrompt(formatDispatchPrompt(issue, resolvedLanguage, { branchName, resumeContext }))
  }, [issue, resolvedLanguage, branchName, resumeContext, promptDirty])

  // Select best available Agent CLI & Terminal once env is loaded for this modal open
  useEffect(() => {
    if (!issue || !dispatchEnv) return
    if (initializedForItemRef.current === issue.projectItemId) return
    initializedForItemRef.current = issue.projectItemId

    const prefAgent = snapshot?.settings.preferredAgentCli
    const prefAgentAvailable =
      prefAgent && dispatchEnv.agents.some((a) => a.id === prefAgent && a.installed)
    const firstInstalledAgent = dispatchEnv.agents.find((a) => a.installed)?.id
    setAgentCli(
      (prefAgentAvailable ? prefAgent : firstInstalledAgent ?? prefAgent ?? 'claude') as DispatchAgentCliId
    )

    const prefTerm = snapshot?.settings.preferredTerminal
    const prefTermAvailable =
      prefTerm && dispatchEnv.terminals.some((tm) => tm.id === prefTerm && tm.installed)
    const firstInstalledTerm = dispatchEnv.terminals.find((tm) => tm.installed)?.id
    setTerminalApp(
      (prefTermAvailable ? prefTerm : firstInstalledTerm ?? prefTerm ?? 'terminal') as DispatchTerminalId
    )
  }, [
    issue,
    dispatchEnv,
    snapshot?.settings.preferredAgentCli,
    snapshot?.settings.preferredTerminal
  ])

  // Re-detect installed CLIs whenever window regains focus while modal is open
  useEffect(() => {
    if (!issue) return
    const handleFocus = (): void => {
      void loadDispatchEnv(true)
    }
    window.addEventListener('focus', handleFocus)
    return () => window.removeEventListener('focus', handleFocus)
  }, [issue, loadDispatchEnv])

  // Poll after launching an installer until the CLI becomes available (or timeout after 90s)
  useEffect(() => {
    if (!issue || !installingAgentId) return
    const matched = dispatchEnv?.agents.find((a) => a.id === installingAgentId)
    if (matched?.installed) {
      setAgentCli(installingAgentId)
      setInstallingAgentId(null)
      showToast(t('toast.agentInstalledDetected', { agent: matched.label }))
      return
    }

    let ticks = 0
    const timer = window.setInterval(() => {
      ticks += 1
      if (ticks > 36) {
        window.clearInterval(timer)
        setInstallingAgentId(null)
        return
      }
      void loadDispatchEnv(true)
    }, 2500)
    return () => window.clearInterval(timer)
  }, [issue, installingAgentId, dispatchEnv, loadDispatchEnv, showToast, t])

  if (!issue) return null

  const agents = dispatchEnv?.agents ?? DISPATCH_AGENT_SPECS.map((s) => ({
    ...s,
    installed: false,
    binaryPath: null
  }))
  const terminals = dispatchEnv?.terminals ?? DISPATCH_TERMINAL_SPECS.map((s) => ({
    id: s.id,
    label: s.label,
    installed: s.id === 'terminal',
    appPath: null
  }))

  const selectedAgent = agents.find((a) => a.id === agentCli) ?? agents[0]
  const selectedTerminal = terminals.find((tm) => tm.id === terminalApp) ?? terminals[0]
  const effectiveInstallTerminal = selectedTerminal.installed
    ? selectedTerminal
    : (terminals.find((tm) => tm.installed) ?? selectedTerminal)

  const handleRefreshEnv = async (): Promise<void> => {
    setRefreshingEnv(true)
    try {
      await loadDispatchEnv(true)
    } finally {
      setRefreshingEnv(false)
    }
  }

  const openInstallConfirm = (agent: DispatchAgentCliInfo): void => {
    setAgentCli(agent.id)
    setInstallError(null)
    setCopiedInstallCmd(false)
    setConfirmInstallAgent(agent)
  }

  const handleConfirmInstall = async (): Promise<void> => {
    if (!confirmInstallAgent || installLaunching) return
    setInstallLaunching(true)
    setInstallError(null)
    try {
      const res = await installAgentCli({
        agentCli: confirmInstallAgent.id,
        terminalApp: effectiveInstallTerminal.id
      })
      if (res.ok) {
        const installedLabel = confirmInstallAgent.label
        const installedId = confirmInstallAgent.id
        setConfirmInstallAgent(null)
        setInstallingAgentId(installedId)
        showToast(
          t('toast.agentInstallStarted', {
            agent: installedLabel,
            terminal: effectiveInstallTerminal.label
          })
        )
      } else {
        setInstallError(res.error ?? 'Failed to launch installer')
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err))
    } finally {
      setInstallLaunching(false)
    }
  }

  const handlePickLocalRepo = async (): Promise<void> => {
    if (!issue.repoNameWithOwner) return
    setPickingDir(true)
    setDirError(null)
    setDirWarning(null)
    try {
      const res = await pickAndBindLocalRepo(issue.repoNameWithOwner)
      if (res.canceled) return
      const val: LocalRepoValidation | undefined = res.validation
      if (!val?.valid) {
        setDirError(t('dispatch.invalidGitRepo', { err: val?.error ?? 'unknown' }))
        return
      }
      if (val.remoteMatches === false && val.remoteUrl) {
        setDirWarning(
          t('dispatch.remoteMismatch', {
            remote: val.remoteUrl,
            repo: issue.repoNameWithOwner
          })
        )
      }
      if (val.repoRoot) {
        showToast(t('toast.repoBound', { path: compressHomePath(val.repoRoot) }))
      }
    } finally {
      setPickingDir(false)
    }
  }

  const blockedByDependency = openBlockers.length > 0 && !overrideBlockerGuard
  const canSubmit =
    Boolean(issue.repoNameWithOwner) &&
    issue.number > 0 &&
    Boolean(boundLocalPath) &&
    prompt.trim().length > 0 &&
    syncedBlockers !== null &&
    !blockedByDependency &&
    !submitting

  const handleSubmit = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await dispatchIssue({
        repoNameWithOwner: issue.repoNameWithOwner,
        issueId: issue.issueId,
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueUrl: issue.url,
        agentCli,
        terminalApp,
        prompt: prompt.trim(),
        confirmedBlockerIds: overrideBlockerGuard ? confirmedBlockerIds : undefined
      })
      if (res.ok) {
        closeDispatchModal()
        showToast(
          t('toast.dispatchedToAgent', {
            agent: selectedAgent.label,
            number: issue.number,
            terminal: selectedTerminal.label
          })
        )
      } else {
        setSubmitError(res.error ?? 'Dispatch failed')
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className={`fixed inset-0 z-50 bg-black/45 backdrop-blur-xs flex items-center justify-center ${
        compact ? 'p-2.5' : 'p-4'
      }`}
      onClick={closeDispatchModal}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (confirmInstallAgent) {
              setConfirmInstallAgent(null)
            } else {
              closeDispatchModal()
            }
          } else if (
            e.key === 'Enter' &&
            (e.metaKey || e.ctrlKey) &&
            canSubmit &&
            !confirmInstallAgent
          ) {
            e.preventDefault()
            void handleSubmit()
          }
        }}
        className={`w-full rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] flex flex-col overflow-hidden ${
          compact ? 'max-w-full max-h-[90vh]' : 'max-w-[600px] max-h-[88vh]'
        }`}
      >
        {/* Header */}
        <div className="shrink-0 px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <Terminal className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
            <span className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)] truncate">
              {t('dispatch.title')}
            </span>
            <span className="text-[length:var(--fs-meta)] font-medium text-[var(--text-id)] tabular-nums shrink-0">
              #{issue.number}
            </span>
          </div>
          <button
            type="button"
            onClick={closeDispatchModal}
            className="w-[26px] h-[26px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
            title={t('dispatch.closeTitle')}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3.5 space-y-4">
          {/* Issue summary */}
          <div className="px-3 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <div className="text-[length:var(--fs-ui)] font-medium text-[var(--text-primary)] line-clamp-2">
              {issue.title}
            </div>
            {issue.repoNameWithOwner && (
              <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)] mt-0.5 font-mono">
                {issue.repoNameWithOwner}
              </div>
            )}
          </div>

          {!issue.repoNameWithOwner ? (
            <div className="p-2.5 rounded-[8px] bg-amber-500/10 border border-amber-500/25 text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
              {t('dispatch.issueMissingRepo')}
            </div>
          ) : issue.number <= 0 ? (
            <div className="p-2.5 rounded-[8px] bg-amber-500/10 border border-amber-500/25 text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
              {t('dispatch.issueDraftNumber')}
            </div>
          ) : null}

          {/* Dependency Guard Banner */}
          {openBlockers.length > 0 && (
            <div className="p-3 rounded-[8px] bg-amber-500/10 border border-amber-500/30 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <ShieldAlert className="w-4 h-4 text-[#E5A00D] shrink-0 mt-0.5" />
                  <div className="space-y-1 min-w-0">
                    <div className="text-[length:var(--fs-meta)] font-semibold text-amber-700 dark:text-amber-300">
                      {t('dispatch.blockerGuardTitle', { count: openBlockers.length })}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {openBlockers.map((b) => (
                        <span
                          key={b.id}
                          className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded bg-[var(--bg-elevated)] border border-amber-500/25 text-[11px] text-[var(--text-primary)] max-w-full"
                        >
                          <span className="font-medium tabular-nums text-[var(--text-id)] shrink-0">
                            #{b.number}
                          </span>
                          <span className="truncate max-w-[240px]">{b.title}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                {firstOpenBlocker && (
                  <button
                    type="button"
                    onClick={() => {
                      if (firstMatchedBlockerIssue) {
                        openDispatchModal(firstMatchedBlockerIssue)
                      } else if (firstOpenBlocker.url) {
                        void window.rail.openExternal(firstOpenBlocker.url)
                      }
                    }}
                    className="inline-flex items-center gap-1 h-[26px] px-2.5 rounded-[6px] bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-[length:var(--fs-xs)] font-medium text-amber-800 dark:text-amber-200 shrink-0 transition-colors"
                  >
                    <span>
                      {firstMatchedBlockerIssue
                        ? t('dispatch.dispatchBlockerInstead', { number: firstOpenBlocker.number })
                        : t('dispatch.openBlockerGithub', { number: firstOpenBlocker.number })}
                    </span>
                    <ArrowUpRight className="w-3 h-3" />
                  </button>
                )}
              </div>

              <label className="flex items-center gap-2 text-[length:var(--fs-xs)] text-[var(--text-secondary)] cursor-pointer select-none pt-0.5">
                <input
                  type="checkbox"
                  checked={overrideBlockerGuard}
                  onChange={(e) => setBlockerConfirmation(e.target.checked
                    ? { issueId: issue.issueId, blockerIds: openBlockers.map((blocker) => blocker.id) }
                    : null)}
                  className="accent-[var(--accent)] w-3.5 h-3.5"
                />
                <span>{t('dispatch.blockerOverrideLabel')}</span>
              </label>
            </div>
          )}

          {syncedBlockers === null && (
            <p className="text-[length:var(--fs-xs)] text-amber-700 dark:text-amber-300">
              {t('dispatch.dependenciesUnavailable')}
            </p>
          )}

          {/* 1. Local Repo Binding */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                {t('dispatch.localRepoLabel')}
              </span>
              {boundLocalPath && (
                <button
                  type="button"
                  disabled={pickingDir}
                  onClick={() => void handlePickLocalRepo()}
                  className="text-[length:var(--fs-xs)] font-medium text-[var(--accent-text)] hover:underline disabled:opacity-50"
                >
                  {t('dispatch.changeDirBtn')}
                </button>
              )}
            </div>

            {boundLocalPath ? (
              <div className="flex items-center gap-2 px-2.5 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <FolderGit2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                <span className="text-[length:var(--fs-meta)] font-mono text-[var(--text-primary)] truncate flex-1">
                  {boundLocalPath}
                </span>
              </div>
            ) : (
              <div className="p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-dashed border-[var(--border-strong)] flex items-center justify-between gap-3">
                <span className="text-[length:var(--fs-xs)] text-[var(--text-secondary)] leading-snug">
                  {t('dispatch.localRepoUnbound', { repo: issue.repoNameWithOwner || 'repo' })}
                </span>
                <button
                  type="button"
                  disabled={pickingDir || !issue.repoNameWithOwner}
                  onClick={() => void handlePickLocalRepo()}
                  className="h-[28px] px-2.5 rounded-[6px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium shrink-0 disabled:opacity-45 transition-colors"
                >
                  {pickingDir ? '...' : t('dispatch.bindDirBtn')}
                </button>
              </div>
            )}

            {dirWarning && (
              <div className="flex items-start gap-1.5 text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{dirWarning}</span>
              </div>
            )}
            {dirError && (
              <div className="text-[length:var(--fs-xs)] text-red-500">{dirError}</div>
            )}
          </div>

          {/* 2. Isolated Worktree Preview */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                {t('dispatch.worktreeLabel')}
              </span>
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10.5px] font-medium ${
                  existingWorktree
                    ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                    : 'bg-[var(--accent-soft)] text-[var(--accent-text)]'
                }`}
              >
                {existingWorktree ? t('dispatch.worktreeReused') : t('dispatch.worktreeNew')}
              </span>
            </div>
            <div className="px-2.5 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[length:var(--fs-meta)] font-mono text-[var(--text-primary)] min-w-0">
                  <GitBranch className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                  <span className="truncate">{branchName}</span>
                </div>
                {existingWorktree && (
                  <div className="flex items-center gap-1 shrink-0">
                    {preflightLoading && (
                      <Loader2 className="w-3 h-3 animate-spin text-[var(--text-muted)]" />
                    )}
                    {(preflight?.locked ?? (existingWorktree.locked || existingWorktree.blockerReason)) && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400"
                        title={(preflight?.lockReason ?? existingWorktree.lockReason ?? existingWorktree.blockerReason) ?? undefined}
                      >
                        <Lock className="w-2.5 h-2.5" />
                        <span>{t(preflight?.nativeLocked ? 'drawer.worktreeLocked' : 'drawer.worktreeLockPending')}</span>
                      </span>
                    )}
                    {preflight && preflight.dirtyCount > 0 && (
                      <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-[#E5A00D] tabular-nums">
                        {t('drawer.worktreeDirty', { count: preflight.dirtyCount })}
                      </span>
                    )}
                    {preflight && (preflight.aheadCount ?? 0) > 0 && (
                      <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-sky-500/12 text-sky-600 dark:text-sky-400 tabular-nums">
                        ↑{preflight.aheadCount}
                      </span>
                    )}
                    {preflight && preflight.behindCount > 0 && (
                      <span className="px-1.5 py-[1px] rounded-full text-[10px] font-medium bg-amber-500/12 text-amber-600 dark:text-amber-400 tabular-nums">
                        {t('dispatch.preflightBehind', {
                          count: preflight.behindCount,
                          base: preflight.baseRef ?? 'origin/main'
                        })}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <div className="text-[length:var(--fs-xs)] font-mono text-[var(--text-muted)] truncate pl-5">
                {worktreePreviewPath}
              </div>
              {((preflight && preflight.runningSessionsCount > 0) || hasRunningCachedSession) && (
                <div className="flex items-center gap-1.5 pl-5 text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>{t('dispatch.activeSessionWarning')}</span>
                </div>
              )}
            </div>
            <div className="text-[length:var(--fs-xs)] text-[var(--text-muted)]">
              {t('dispatch.worktreeSafeHint')}
            </div>
          </div>

          {/* 3. Target Agent CLI */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                {t('dispatch.agentLabel')}
              </span>
              <button
                type="button"
                disabled={refreshingEnv}
                onClick={() => void handleRefreshEnv()}
                className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
              >
                <RefreshCw className={`w-3 h-3 ${refreshingEnv ? 'animate-spin' : ''}`} />
                <span>{t('dispatch.refreshEnvBtn')}</span>
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              {agents.map((ag) => {
                const active = ag.id === agentCli
                const isInstalling = installingAgentId === ag.id && !ag.installed
                return (
                  <button
                    key={ag.id}
                    type="button"
                    onClick={() => setAgentCli(ag.id)}
                    onDoubleClick={() => {
                      if (!ag.installed) {
                        openInstallConfirm(ag)
                      }
                    }}
                    className={`h-[32px] px-2.5 rounded-[7px] border flex items-center justify-between gap-1.5 text-left transition-colors ${
                      active
                        ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    } ${!ag.installed && !active ? 'opacity-65' : ''}`}
                    title={
                      ag.binaryPath ??
                      t('dispatch.notInstalledDoubleClick', { binary: ag.binary })
                    }
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <AgentProviderIcon provider={ag.provider} size={13} />
                      <span className="text-[length:var(--fs-meta)] font-medium truncate">
                        {ag.label}
                      </span>
                    </span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        ag.installed
                          ? 'bg-[#22C55E]'
                          : isInstalling
                            ? 'bg-amber-400 animate-pulse'
                            : 'bg-[var(--border-strong)]'
                      }`}
                    />
                  </button>
                )
              })}
            </div>
            {!selectedAgent.installed && (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[length:var(--fs-xs)] text-amber-600 dark:text-amber-400 leading-snug">
                  {installingAgentId === selectedAgent.id
                    ? t('dispatch.installingWatchHint', { agent: selectedAgent.label })
                    : t('dispatch.agentNotFound', { binary: selectedAgent.binary })}
                </span>
                <button
                  type="button"
                  onClick={() => openInstallConfirm(selectedAgent)}
                  className="inline-flex items-center gap-1 h-[24px] px-2 rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] text-[length:var(--fs-xs)] font-medium text-[var(--text-primary)] shrink-0 transition-colors"
                >
                  <Download className="w-3 h-3" />
                  <span>{t('dispatch.installBtn', { agent: selectedAgent.label })}</span>
                </button>
              </div>
            )}
          </div>

          {/* 4. Target Terminal */}
          <div className="space-y-1.5">
            <span className="block text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
              {t('dispatch.terminalLabel')}
            </span>
            <div className={`grid gap-1.5 ${compact ? 'grid-cols-2' : 'grid-cols-4'}`}>
              {terminals.map((tm) => {
                const active = tm.id === terminalApp
                return (
                  <button
                    key={tm.id}
                    type="button"
                    onClick={() => setTerminalApp(tm.id)}
                    className={`h-[30px] px-2 rounded-[7px] border flex items-center justify-between gap-1.5 text-[length:var(--fs-meta)] font-medium transition-colors ${
                      active
                        ? 'bg-[var(--bg-active-nav)] border-[var(--border-strong)] text-[var(--text-primary)]'
                        : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    } ${!tm.installed && !active ? 'opacity-55' : ''}`}
                    title={tm.appPath ?? t('dispatch.notInstalled')}
                  >
                    <span className="truncate">{tm.label}</span>
                    {active ? (
                      <Check className="w-3 h-3 text-[var(--accent-text)] shrink-0" />
                    ) : (
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          tm.installed ? 'bg-[#22C55E]' : 'bg-[var(--border-strong)]'
                        }`}
                      />
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 5. Prefilled Prompt */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                {t('dispatch.promptLabel')}
              </span>
              {promptDirty && (
                <button
                  type="button"
                  onClick={() => {
                    setPrompt(
                      formatDispatchPrompt(issue, resolvedLanguage, { branchName, resumeContext })
                    )
                    setPromptDirty(false)
                  }}
                  className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{t('dispatch.resetPrompt')}</span>
                </button>
              )}
            </div>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value)
                setPromptDirty(true)
              }}
              className="w-full p-2.5 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-ui)] leading-relaxed text-[var(--text-primary)] focus:outline-none focus:border-[var(--border-strong)] resize-y"
            />
          </div>

          {submitError && (
            <div className="p-2.5 rounded-[8px] bg-red-500/10 border border-red-500/25 text-[length:var(--fs-xs)] text-red-500 break-words">
              {submitError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-shell)]/60 flex items-center justify-between gap-3 select-none">
          <span className="text-[length:var(--fs-xs)] text-[var(--text-muted)] truncate">
            {blockedByDependency
              ? t('dispatch.blockerBlockedHint')
              : !boundLocalPath
                ? t('dispatch.bindFirstHint')
                : t('dispatch.pasteInTuiHint')}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={closeDispatchModal}
              className="h-[30px] px-3 rounded-[7px] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              title={!boundLocalPath ? t('dispatch.bindFirstHint') : undefined}
              className="inline-flex items-center gap-1.5 h-[30px] px-3.5 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium transition-colors"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{t('dispatch.submittingBtn')}</span>
                </>
              ) : (
                <>
                  <Terminal className="w-3.5 h-3.5" />
                  <span>{t('dispatch.submitBtn', { agent: selectedAgent.label })}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </form>

      {confirmInstallAgent && (
        <div
          className="fixed inset-0 z-[60] bg-black/45 flex items-center justify-center p-4"
          onClick={(e) => {
            e.stopPropagation()
            setConfirmInstallAgent(null)
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[12px] bg-[var(--bg-elevated)] shadow-[var(--shadow-popover)] overflow-hidden flex flex-col"
          >
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2 select-none">
              <div className="flex items-center gap-2 min-w-0">
                <AgentProviderIcon provider={confirmInstallAgent.provider} size={15} />
                <span className="text-[length:var(--fs-base)] font-semibold text-[var(--text-primary)] truncate">
                  {t('dispatch.installConfirmTitle', { agent: confirmInstallAgent.label })}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setConfirmInstallAgent(null)}
                className="w-[24px] h-[24px] rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="px-4 py-3.5 space-y-3">
              <p className="text-[length:var(--fs-ui)] text-[var(--text-secondary)] leading-relaxed">
                {t('dispatch.installConfirmDesc', { terminal: effectiveInstallTerminal.label })}
              </p>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[length:var(--fs-xs)] font-medium text-[var(--text-secondary)]">
                    {t('dispatch.installCommandLabel')}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(confirmInstallAgent.installCommand)
                      setCopiedInstallCmd(true)
                      window.setTimeout(() => setCopiedInstallCmd(false), 1500)
                    }}
                    className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    {copiedInstallCmd ? (
                      <Check className="w-3 h-3 text-emerald-500" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>
                      {copiedInstallCmd
                        ? t('dispatch.installCopiedCmd')
                        : t('dispatch.installCopyCmd')}
                    </span>
                  </button>
                </div>
                <pre className="px-2.5 py-2 rounded-[8px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[length:var(--fs-xs)] font-mono text-[var(--text-primary)] overflow-x-auto select-all whitespace-pre-wrap break-all">
                  {confirmInstallAgent.installCommand}
                </pre>
              </div>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => void window.rail.openExternal(confirmInstallAgent.docsUrl)}
                  className="inline-flex items-center gap-1 text-[length:var(--fs-xs)] text-[var(--accent-text)] hover:underline"
                >
                  <span>{t('dispatch.installDocsLink')}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              </div>

              {installError && (
                <div className="p-2.5 rounded-[8px] bg-red-500/10 border border-red-500/25 text-[length:var(--fs-xs)] text-red-500 break-words">
                  {installError}
                </div>
              )}
            </div>

            <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-shell)]/60 flex items-center justify-end gap-2 select-none">
              <button
                type="button"
                onClick={() => setConfirmInstallAgent(null)}
                className="h-[30px] px-3 rounded-[7px] text-[length:var(--fs-meta)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={installLaunching}
                onClick={() => void handleConfirmInstall()}
                className="inline-flex items-center gap-1.5 h-[30px] px-3.5 rounded-[7px] bg-[var(--btn-primary-bg)] hover:bg-[var(--btn-primary-hover)] disabled:opacity-45 text-[var(--btn-primary-text)] text-[length:var(--fs-meta)] font-medium transition-colors"
              >
                {installLaunching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>
                  {t('dispatch.installConfirmBtn', {
                    terminal: effectiveInstallTerminal.label
                  })}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
