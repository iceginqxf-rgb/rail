import { execFileSync } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import {
  buildIssueBranchName,
  buildIssueWorktreePath,
  buildRepoWorktreeSlug,
  buildTerminalAppleScript,
  DISPATCH_AGENT_SPECS,
  DISPATCH_TERMINAL_SPECS,
  getDispatchAgentSpec,
  makeWorktreeKey,
  normalizeRepoKey,
  parseGitHubRepoFromRemoteUrl,
  renderAgentInstallScript,
  renderDispatchLauncherScript,
  renderWarpLaunchConfigYaml,
  shellSingleQuote
} from '../shared/agent-dispatch'
import { isCompletedStatus } from '../shared/helpers'
import type {
  BatchCleanupWorktreesResult,
  DispatchEnvironment,
  DispatchIssueInput,
  DispatchIssueResult,
  DispatchTerminalId,
  InstallAgentCliInput,
  InstallAgentCliResult,
  IssueWorktreeRecord,
  LocalRepoValidation,
  RemoveWorktreeResult,
  WorktreeRuntimeStatus
} from '../shared/types'
import { RailDatabase } from './db'
import { syncRailSkill } from './rail-skill'

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  RAIL_GH_SHIM_BYPASS: '1',
  GIT_TERMINAL_PROMPT: '0'
}

let cachedLoginShellDirs: string[] | null = null

export function getWorktreesRoot(homeDir = homedir()): string {
  return join(homeDir, '.rail', 'worktrees')
}

export function getDispatchDir(homeDir = homedir()): string {
  return join(homeDir, '.rail', 'dispatch')
}

export function discoverLoginShellPath(forceRefresh = false): string[] {
  if (forceRefresh) {
    cachedLoginShellDirs = null
  }
  if (cachedLoginShellDirs !== null) return cachedLoginShellDirs
  if (process.platform === 'win32') {
    cachedLoginShellDirs = []
    return cachedLoginShellDirs
  }
  const shell = process.env.SHELL || '/bin/zsh'
  try {
    const out = execFileSync(shell, ['-lc', 'printf %s "$PATH"'], {
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    cachedLoginShellDirs = out.split(delimiter).filter(Boolean)
  } catch {
    cachedLoginShellDirs = []
  }
  return cachedLoginShellDirs
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function resolveAgentBinary(
  binary: string,
  opts?: {
    homeDir?: string
    extraSearchDirs?: string[]
    skipLoginShell?: boolean
    forceRefresh?: boolean
  }
): string | null {
  const home = opts?.homeDir ?? homedir()
  const envPathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const loginDirs = opts?.skipLoginShell ? [] : discoverLoginShellPath(opts?.forceRefresh)
  const candidates = [
    ...(opts?.extraSearchDirs ?? []),
    ...envPathDirs,
    ...loginDirs,
    join(home, '.local', 'bin'),
    join(home, '.cargo', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.devin', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin'
  ]

  const seen = new Set<string>()
  for (const dir of candidates) {
    if (!dir) continue
    let norm = dir
    try {
      if (existsSync(dir)) norm = realpathSync(dir)
    } catch {
      norm = dir
    }
    if (seen.has(norm)) continue
    seen.add(norm)

    const fullPath = join(dir, binary)
    if (existsSync(fullPath) && isExecutableFile(fullPath)) {
      return fullPath
    }
  }
  return null
}

function findTerminalAppPath(appNames: string[], homeDir = homedir()): string | null {
  const searchRoots = [
    '/Applications',
    join(homeDir, 'Applications'),
    '/System/Applications/Utilities',
    '/System/Applications'
  ]
  for (const root of searchRoots) {
    for (const appName of appNames) {
      const candidate = join(root, appName)
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }
  return null
}

export function detectDispatchEnvironment(opts?: {
  homeDir?: string
  platform?: NodeJS.Platform
  extraSearchDirs?: string[]
  skipLoginShell?: boolean
  forceRefresh?: boolean
}): DispatchEnvironment {
  const homeDir = opts?.homeDir ?? homedir()
  const platform = opts?.platform ?? process.platform
  const worktreesRoot = getWorktreesRoot(homeDir)

  const agents = DISPATCH_AGENT_SPECS.map((spec) => {
    const binaryPath = resolveAgentBinary(spec.binary, {
      homeDir,
      extraSearchDirs: opts?.extraSearchDirs,
      skipLoginShell: opts?.skipLoginShell,
      forceRefresh: opts?.forceRefresh
    })
    return {
      id: spec.id,
      label: spec.label,
      provider: spec.provider,
      binary: spec.binary,
      installed: Boolean(binaryPath),
      binaryPath,
      installCommand: spec.installCommand,
      docsUrl: spec.docsUrl
    }
  })

  const terminals = DISPATCH_TERMINAL_SPECS.map((spec) => {
    const appPath = platform === 'darwin' ? findTerminalAppPath(spec.appNames, homeDir) : null
    return {
      id: spec.id,
      label: spec.label,
      installed: Boolean(appPath),
      appPath
    }
  })

  return {
    supported: platform === 'darwin',
    worktreesRoot,
    agents,
    terminals
  }
}

function runGit(
  cwd: string,
  args: string[],
  timeoutMs = 10000
): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: GIT_ENV,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { ok: true, stdout: stdout.trim(), stderr: '' }
  } catch (err) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string }
    return {
      ok: false,
      stdout: String(e.stdout ?? '').trim(),
      stderr: String(e.stderr ?? e.message ?? '').trim()
    }
  }
}

export function validateLocalGitRepo(
  dirPath: string,
  expectedRepoNameWithOwner?: string
): LocalRepoValidation {
  const trimmed = dirPath.trim()
  if (!trimmed || !existsSync(trimmed)) {
    return {
      valid: false,
      repoRoot: null,
      remoteUrl: null,
      defaultBranch: null,
      remoteMatches: null,
      error: 'Directory does not exist'
    }
  }

  let isDir = false
  try {
    isDir = statSync(trimmed).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) {
    return {
      valid: false,
      repoRoot: null,
      remoteUrl: null,
      defaultBranch: null,
      remoteMatches: null,
      error: 'Selected path is not a directory'
    }
  }

  const rootRes = runGit(trimmed, ['rev-parse', '--show-toplevel'])
  if (!rootRes.ok || !rootRes.stdout) {
    return {
      valid: false,
      repoRoot: null,
      remoteUrl: null,
      defaultBranch: null,
      remoteMatches: null,
      error: rootRes.stderr || 'Not a git repository'
    }
  }

  const repoRoot = rootRes.stdout
  const remoteRes = runGit(repoRoot, ['remote', 'get-url', 'origin'])
  const remoteUrl = remoteRes.ok && remoteRes.stdout ? remoteRes.stdout : null

  let defaultBranch: string | null = null
  const headSym = runGit(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (headSym.ok && headSym.stdout) {
    defaultBranch = headSym.stdout.replace(/^origin\//, '')
  } else {
    const curBranch = runGit(repoRoot, ['symbolic-ref', '--short', 'HEAD'])
    if (curBranch.ok && curBranch.stdout) {
      defaultBranch = curBranch.stdout
    }
  }

  let remoteMatches: boolean | null = null
  if (expectedRepoNameWithOwner && remoteUrl) {
    const parsed = parseGitHubRepoFromRemoteUrl(remoteUrl)
    if (parsed) {
      remoteMatches = parsed === normalizeRepoKey(expectedRepoNameWithOwner)
    }
  }

  return {
    valid: true,
    repoRoot,
    remoteUrl,
    defaultBranch,
    remoteMatches
  }
}

function gitRefExists(repoRoot: string, ref: string): boolean {
  return runGit(repoRoot, ['rev-parse', '--verify', '--quiet', ref]).ok
}

export function resolveBaseRef(repoRoot: string, explicitBase?: string | null): string {
  const candidates: string[] = []
  if (explicitBase && explicitBase.trim()) {
    const clean = explicitBase.trim()
    candidates.push(clean, `origin/${clean}`)
  }

  const originHead = runGit(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (originHead.ok && originHead.stdout) {
    candidates.push(originHead.stdout)
  }

  candidates.push('origin/main', 'origin/master', 'main', 'master', 'HEAD')

  for (const ref of candidates) {
    if (gitRefExists(repoRoot, ref)) {
      return ref
    }
  }
  return 'HEAD'
}

function getCheckedOutBranches(repoRoot: string): Map<string, string> {
  const map = new Map<string, string>()
  const res = runGit(repoRoot, ['worktree', 'list', '--porcelain'])
  if (!res.ok || !res.stdout) return map

  let currentPath: string | null = null
  for (const rawLine of res.stdout.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      currentPath = null
      continue
    }
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length).trim()
    } else if (line.startsWith('branch ') && currentPath) {
      const ref = line.slice('branch '.length).trim()
      const branch = ref.replace(/^refs\/heads\//, '')
      map.set(branch, currentPath)
    }
  }
  return map
}

export function ensureIssueWorktree(opts: {
  localRepoPath: string
  repoNameWithOwner: string
  issueNumber: number
  worktreesRoot?: string
  baseBranch?: string | null
  fetchOrigin?: boolean
}): {
  worktreePath: string
  branchName: string
  reused: boolean
  baseRef: string
} {
  const validation = validateLocalGitRepo(opts.localRepoPath, opts.repoNameWithOwner)
  if (!validation.valid || !validation.repoRoot) {
    throw new Error(validation.error || `Invalid local git repository: ${opts.localRepoPath}`)
  }

  const repoRoot = validation.repoRoot
  const worktreesRoot = opts.worktreesRoot ?? getWorktreesRoot()
  const worktreePath = buildIssueWorktreePath(
    worktreesRoot,
    opts.repoNameWithOwner,
    opts.issueNumber
  )
  const preferredBranch = buildIssueBranchName(opts.issueNumber)

  if (existsSync(worktreePath) && existsSync(join(worktreePath, '.git'))) {
    const branchRes = runGit(worktreePath, ['symbolic-ref', '--short', 'HEAD'])
    return {
      worktreePath,
      branchName: branchRes.ok && branchRes.stdout ? branchRes.stdout : preferredBranch,
      reused: true,
      baseRef: ''
    }
  }

  mkdirSync(dirname(worktreePath), { recursive: true })
  runGit(repoRoot, ['worktree', 'prune'])

  if (opts.fetchOrigin !== false) {
    const hasOrigin = runGit(repoRoot, ['remote', 'get-url', 'origin']).ok
    if (hasOrigin) {
      runGit(repoRoot, ['fetch', 'origin', '--prune'], 8000)
    }
  }

  const baseRef = resolveBaseRef(repoRoot, opts.baseBranch)
  const branchRef = `refs/heads/${preferredBranch}`
  const branchAlreadyExists = gitRefExists(repoRoot, branchRef)

  if (branchAlreadyExists) {
    const checkedOut = getCheckedOutBranches(repoRoot)
    const checkedOutAt = checkedOut.get(preferredBranch)
    if (!checkedOutAt) {
      const addExisting = runGit(repoRoot, ['worktree', 'add', worktreePath, preferredBranch], 15000)
      if (!addExisting.ok) {
        throw new Error(addExisting.stderr || `Failed to attach existing branch ${preferredBranch}`)
      }
      return {
        worktreePath,
        branchName: preferredBranch,
        reused: false,
        baseRef
      }
    }

    const fallbackBranch = `${preferredBranch}-${Date.now().toString(36)}`
    const addFallback = runGit(
      repoRoot,
      ['worktree', 'add', '-b', fallbackBranch, worktreePath, baseRef],
      15000
    )
    if (!addFallback.ok) {
      throw new Error(addFallback.stderr || `Failed to create worktree at ${worktreePath}`)
    }
    return {
      worktreePath,
      branchName: fallbackBranch,
      reused: false,
      baseRef
    }
  }

  const addRes = runGit(
    repoRoot,
    ['worktree', 'add', '-b', preferredBranch, worktreePath, baseRef],
    15000
  )
  if (!addRes.ok) {
    throw new Error(addRes.stderr || `Failed to create worktree at ${worktreePath}`)
  }

  return {
    worktreePath,
    branchName: preferredBranch,
    reused: false,
    baseRef
  }
}

export function inspectWorktreeStatus(record: IssueWorktreeRecord): WorktreeRuntimeStatus {
  const exists = existsSync(record.worktreePath) && existsSync(join(record.worktreePath, '.git'))
  if (!exists) {
    return {
      ...record,
      exists: false,
      dirtyCount: 0,
      aheadCount: 0,
      currentBranch: null
    }
  }

  const statusRes = runGit(record.worktreePath, ['status', '--porcelain'])
  const dirtyCount =
    statusRes.ok && statusRes.stdout
      ? statusRes.stdout.split('\n').filter((line) => line.trim().length > 0).length
      : 0

  const branchRes = runGit(record.worktreePath, ['symbolic-ref', '--short', 'HEAD'])
  const currentBranch = branchRes.ok && branchRes.stdout ? branchRes.stdout : record.branchName

  let aheadCount = 0
  const upstreamRes = runGit(record.worktreePath, [
    'rev-list',
    '--count',
    '@{upstream}..HEAD'
  ])
  if (upstreamRes.ok && upstreamRes.stdout) {
    aheadCount = Number.parseInt(upstreamRes.stdout, 10) || 0
  }

  return {
    ...record,
    exists: true,
    dirtyCount,
    aheadCount,
    currentBranch
  }
}

function isStrictlyInsideDir(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = resolve(rootDir)
  const resolvedTarget = resolve(targetPath)
  return resolvedTarget.startsWith(`${resolvedRoot}${sep}`)
}

function removeDispatchArtifacts(
  dispatchDir: string,
  repoNameWithOwner: string,
  issueNumber: number
): void {
  const slug = buildRepoWorktreeSlug(repoNameWithOwner)
  const prefix = `${slug}--issue-${issueNumber}`
  for (const ext of ['.prompt.txt', '.launch.sh']) {
    const p = join(dispatchDir, `${prefix}${ext}`)
    try {
      if (existsSync(p)) unlinkSync(p)
    } catch {
      // ignore cleanup failure
    }
  }
}

export function cleanupIssueWorktree(opts: {
  record: IssueWorktreeRecord
  force?: boolean
  deleteBranch?: boolean
  worktreesRoot?: string
  dispatchDir?: string
}): RemoveWorktreeResult {
  const worktreesRoot = opts.worktreesRoot ?? getWorktreesRoot()
  const dispatchDir = opts.dispatchDir ?? getDispatchDir()
  const { record, force = false, deleteBranch = false } = opts

  if (!isStrictlyInsideDir(record.worktreePath, worktreesRoot)) {
    return {
      removed: false,
      error: `Refusing to remove path outside ${worktreesRoot}: ${record.worktreePath}`
    }
  }

  if (existsSync(record.worktreePath)) {
    if (!existsSync(record.localRepoPath)) {
      if (!force) {
        return {
          removed: false,
          error:
            'Original repository directory was moved or deleted; cannot verify git status safely. Restore the repository or remove the folder manually.'
        }
      }
      rmSync(record.worktreePath, { recursive: true, force: true })
      if (existsSync(record.worktreePath)) {
        return {
          removed: false,
          error: `Failed to remove worktree directory: ${record.worktreePath}`
        }
      }
    } else if (!force) {
      if (!existsSync(join(record.worktreePath, '.git'))) {
        return {
          removed: false,
          error: 'Unable to verify git worktree status; refusing to remove worktree without force.'
        }
      }
      const statusRes = runGit(record.worktreePath, ['status', '--porcelain'])
      if (!statusRes.ok) {
        return {
          removed: false,
          error:
            statusRes.stderr ||
            'Unable to verify git worktree status; refusing to remove worktree without force.'
        }
      }
      const dirtyCount = statusRes.stdout
        ? statusRes.stdout.split('\n').filter((line) => line.trim().length > 0).length
        : 0
      if (dirtyCount > 0) {
        return {
          removed: false,
          needsForce: true,
          dirtyCount
        }
      }

      const res = runGit(record.localRepoPath, ['worktree', 'remove', record.worktreePath], 15000)
      if (!res.ok || existsSync(record.worktreePath)) {
        return {
          removed: false,
          error:
            res.stderr ||
            'Git refused to remove worktree; directory, branch, and record were preserved.'
        }
      }
    } else {
      const res = runGit(
        record.localRepoPath,
        ['worktree', 'remove', '--force', record.worktreePath],
        15000
      )
      if (!res.ok && existsSync(record.worktreePath)) {
        rmSync(record.worktreePath, { recursive: true, force: true })
        runGit(record.localRepoPath, ['worktree', 'prune'])
      }
      if (existsSync(record.worktreePath)) {
        return {
          removed: false,
          error: res.stderr || `Failed to force remove worktree directory: ${record.worktreePath}`
        }
      }
    }
  }

  if (existsSync(record.localRepoPath)) {
    runGit(record.localRepoPath, ['worktree', 'prune'])
  }

  // Clean up empty parent repo slug directory under worktreesRoot
  const parentDir = dirname(record.worktreePath)
  if (isStrictlyInsideDir(parentDir, worktreesRoot) && existsSync(parentDir)) {
    try {
      if (readdirSync(parentDir).length === 0) {
        rmSync(parentDir, { recursive: true, force: true })
      }
    } catch {
      // ignore
    }
  }

  removeDispatchArtifacts(dispatchDir, record.repoNameWithOwner, record.issueNumber)

  let deletedBranch = false
  if (deleteBranch && existsSync(record.localRepoPath) && record.branchName) {
    const flag = force ? '-D' : '-d'
    const delRes = runGit(record.localRepoPath, ['branch', flag, record.branchName])
    deletedBranch = delRes.ok
  }

  return {
    removed: true,
    deletedBranch
  }
}

export const DEFAULT_AUTO_CLEANUP_GRACE_MS = 10 * 60 * 1000

export function checkWorktreeSafeForAutoCleanup(
  record: IssueWorktreeRecord,
  opts?: {
    worktreesRoot?: string
    minAgeMs?: number
    nowMs?: number
  }
): { safe: boolean; reason?: string } {
  const worktreesRoot = opts?.worktreesRoot ?? getWorktreesRoot()
  const minAgeMs = opts?.minAgeMs ?? 0
  const nowMs = opts?.nowMs ?? Date.now()

  if (!isStrictlyInsideDir(record.worktreePath, worktreesRoot)) {
    return { safe: false, reason: 'outside_root' }
  }

  if (minAgeMs > 0) {
    const dispatchedAt = Date.parse(record.lastDispatchedAt)
    if (Number.isFinite(dispatchedAt) && nowMs - dispatchedAt < minAgeMs) {
      return { safe: false, reason: 'recently_dispatched' }
    }
  }

  if (!existsSync(record.worktreePath)) {
    return { safe: true }
  }

  if (!existsSync(record.localRepoPath)) {
    return { safe: false, reason: 'missing_repo' }
  }

  if (!existsSync(join(record.worktreePath, '.git'))) {
    return { safe: false, reason: 'missing_git' }
  }

  const statusRes = runGit(record.worktreePath, ['status', '--porcelain'])
  if (!statusRes.ok) {
    return { safe: false, reason: 'status_failed' }
  }
  const hasDirty = statusRes.stdout
    .split('\n')
    .some((line) => line.trim().length > 0)
  if (hasDirty) {
    return { safe: false, reason: 'dirty' }
  }

  const upstreamRes = runGit(record.worktreePath, [
    'rev-list',
    '--count',
    '@{upstream}..HEAD'
  ])
  if (upstreamRes.ok) {
    const ahead = Number.parseInt(upstreamRes.stdout, 10)
    if (!Number.isFinite(ahead) || ahead > 0) {
      return { safe: false, reason: 'unpushed' }
    }
    return { safe: true }
  }

  const baseRef = resolveBaseRef(record.localRepoPath)
  const baseRes = runGit(record.worktreePath, ['rev-list', '--count', `${baseRef}..HEAD`])
  if (baseRes.ok) {
    const ahead = Number.parseInt(baseRes.stdout, 10)
    if (Number.isFinite(ahead) && ahead === 0) {
      return { safe: true }
    }
  }

  return { safe: false, reason: 'unpushed' }
}

export function cleanupCompletedWorktrees(
  db: RailDatabase,
  opts?: {
    homeDir?: string
    targetIssueId?: string
    minAgeMs?: number
    nowMs?: number
  }
): BatchCleanupWorktreesResult {
  const worktrees = db.listIssueWorktrees()
  if (worktrees.length === 0) {
    return {
      removedCount: 0,
      skippedCount: 0,
      removedNumbers: [],
      skippedReasons: []
    }
  }

  const homeDir = opts?.homeDir ?? homedir()
  const worktreesRoot = getWorktreesRoot(homeDir)
  const dispatchDir = getDispatchDir(homeDir)

  const completedKeys = new Set<string>()
  const completedIssueIds = new Set<string>()
  if (!opts?.targetIssueId) {
    for (const issue of db.listIssues()) {
      if (issue.state === 'CLOSED' || isCompletedStatus(issue.statusName)) {
        completedKeys.add(makeWorktreeKey(issue.repoNameWithOwner, issue.number))
        completedIssueIds.add(issue.issueId)
      }
    }
  }

  const eligible = worktrees.filter((rec) => {
    if (opts?.targetIssueId) {
      return rec.issueId === opts.targetIssueId
    }
    return (
      completedKeys.has(makeWorktreeKey(rec.repoNameWithOwner, rec.issueNumber)) ||
      completedIssueIds.has(rec.issueId)
    )
  })

  const removedNumbers: number[] = []
  const skippedReasons: Array<{ repoNameWithOwner: string; issueNumber: number; reason: string }> =
    []

  for (const record of eligible) {
    const check = checkWorktreeSafeForAutoCleanup(record, {
      worktreesRoot,
      minAgeMs: opts?.minAgeMs ?? 0,
      nowMs: opts?.nowMs
    })
    if (!check.safe) {
      skippedReasons.push({
        repoNameWithOwner: record.repoNameWithOwner,
        issueNumber: record.issueNumber,
        reason: check.reason ?? 'unsafe'
      })
      continue
    }

    const res = cleanupIssueWorktree({
      record,
      force: false,
      deleteBranch: false,
      worktreesRoot,
      dispatchDir
    })
    if (res.removed) {
      db.removeIssueWorktree(record.repoNameWithOwner, record.issueNumber)
      removedNumbers.push(record.issueNumber)
    } else {
      skippedReasons.push({
        repoNameWithOwner: record.repoNameWithOwner,
        issueNumber: record.issueNumber,
        reason: res.error ?? 'git_refused'
      })
    }
  }

  return {
    removedCount: removedNumbers.length,
    skippedCount: skippedReasons.length,
    removedNumbers,
    skippedReasons
  }
}

export function writeDispatchArtifacts(opts: {
  dispatchDir?: string
  repoNameWithOwner: string
  issueNumber: number
  agentCli: DispatchIssueInput['agentCli']
  agentBinaryPath: string
  worktreePath: string
  branchName: string
  prompt: string
}): { promptFilePath: string; launcherPath: string } {
  const dispatchDir = opts.dispatchDir ?? getDispatchDir()
  mkdirSync(dispatchDir, { recursive: true })

  const slug = buildRepoWorktreeSlug(opts.repoNameWithOwner)
  const stem = `${slug}--issue-${opts.issueNumber}`
  const promptFilePath = join(dispatchDir, `${stem}.prompt.txt`)
  const launcherPath = join(dispatchDir, `${stem}.launch.sh`)

  writeFileSync(promptFilePath, opts.prompt, { encoding: 'utf8', mode: 0o600 })

  const script = renderDispatchLauncherScript({
    agentCli: opts.agentCli,
    agentBinaryPath: opts.agentBinaryPath,
    worktreePath: opts.worktreePath,
    promptFilePath,
    branchName: opts.branchName,
    issueNumber: opts.issueNumber,
    repoNameWithOwner: opts.repoNameWithOwner
  })
  writeFileSync(launcherPath, script, { encoding: 'utf8', mode: 0o700 })
  chmodSync(launcherPath, 0o700)

  return { promptFilePath, launcherPath }
}

function copyTextViaPbcopy(text: string): boolean {
  if (process.platform !== 'darwin') return false
  try {
    execFileSync('pbcopy', [], {
      input: text,
      encoding: 'utf8',
      timeout: 3000
    })
    return true
  } catch {
    return false
  }
}

export function launchTerminalTab(opts: {
  terminalApp: DispatchTerminalId
  worktreePath: string
  command: string
  tabTitle: string
  homeDir?: string
  warpConfigName?: string
}): void {
  const homeDir = opts.homeDir ?? homedir()
  if (process.platform !== 'darwin') {
    throw new Error('Terminal launch is currently supported on macOS only')
  }

  if (opts.terminalApp === 'warp') {
    const warpConfigDir = join(homeDir, '.warp', 'launch_configurations')
    mkdirSync(warpConfigDir, { recursive: true })
    const configName = opts.warpConfigName ?? 'rail-dispatch'
    const configPath = join(warpConfigDir, `${configName}.yaml`)
    const yaml = renderWarpLaunchConfigYaml({
      name: configName,
      tabTitle: opts.tabTitle,
      cwd: opts.worktreePath,
      command: opts.command
    })
    writeFileSync(configPath, yaml, 'utf8')
    execFileSync('open', [`warp://launch/${configName}`], { timeout: 5000 })
    return
  }

  if (opts.terminalApp === 'ghostty') {
    const script = buildTerminalAppleScript('ghostty', {
      cwd: opts.worktreePath,
      command: opts.command
    })
    try {
      execFileSync('osascript', ['-e', script], { timeout: 6000 })
      return
    } catch {
      execFileSync(
        'open',
        [
          '-na',
          'Ghostty',
          '--args',
          `--working-directory=${opts.worktreePath}`,
          '-e',
          '/bin/bash',
          '-c',
          opts.command
        ],
        { timeout: 6000 }
      )
      return
    }
  }

  const script = buildTerminalAppleScript(opts.terminalApp, {
    cwd: opts.worktreePath,
    command: opts.command
  })
  execFileSync('osascript', ['-e', script], { timeout: 6000 })
}

export function dispatchIssueToAgent(
  db: RailDatabase,
  input: DispatchIssueInput,
  opts?: {
    homeDir?: string
    copyToClipboard?: (text: string) => void
    skipLaunch?: boolean
  }
): DispatchIssueResult {
  const homeDir = opts?.homeDir ?? homedir()
  const localRepoPath = db.getRepoLocalPath(input.repoNameWithOwner)
  if (!localRepoPath) {
    throw new Error(`No local repository directory bound for ${input.repoNameWithOwner}`)
  }

  const wt = ensureIssueWorktree({
    localRepoPath,
    repoNameWithOwner: input.repoNameWithOwner,
    issueNumber: input.issueNumber,
    worktreesRoot: getWorktreesRoot(homeDir),
    baseBranch: input.baseBranch
  })

  const spec =
    DISPATCH_AGENT_SPECS.find((s) => s.id === input.agentCli) ?? DISPATCH_AGENT_SPECS[0]
  const resolvedBin = resolveAgentBinary(spec.binary, { homeDir }) ?? spec.binary

  try {
    syncRailSkill({ homeDir, targetAgentCli: input.agentCli })
  } catch {
    // non-fatal: skill sync must not block issue dispatch
  }

  const { launcherPath } = writeDispatchArtifacts({
    dispatchDir: getDispatchDir(homeDir),
    repoNameWithOwner: input.repoNameWithOwner,
    issueNumber: input.issueNumber,
    agentCli: input.agentCli,
    agentBinaryPath: resolvedBin,
    worktreePath: wt.worktreePath,
    branchName: wt.branchName,
    prompt: input.prompt
  })

  let promptCopied = false
  if (opts?.copyToClipboard) {
    try {
      opts.copyToClipboard(input.prompt)
      promptCopied = true
    } catch {
      promptCopied = copyTextViaPbcopy(input.prompt)
    }
  } else {
    promptCopied = copyTextViaPbcopy(input.prompt)
  }

  if (!opts?.skipLaunch) {
    const command = `/bin/bash ${shellSingleQuote(launcherPath)}`
    launchTerminalTab({
      terminalApp: input.terminalApp,
      worktreePath: wt.worktreePath,
      command,
      tabTitle: `#${input.issueNumber} ${spec.label}`,
      homeDir
    })
  }

  const existing = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber)
  const now = new Date().toISOString()
  const record: IssueWorktreeRecord = {
    repoNameWithOwner: normalizeRepoKey(input.repoNameWithOwner),
    issueNumber: input.issueNumber,
    issueId: input.issueId,
    localRepoPath,
    worktreePath: wt.worktreePath,
    branchName: wt.branchName,
    agentCli: input.agentCli,
    terminalApp: input.terminalApp,
    createdAt: existing?.createdAt ?? now,
    lastDispatchedAt: now
  }
  db.upsertIssueWorktree(record)
  db.setSetting('preferredAgentCli', input.agentCli)
  db.setSetting('preferredTerminal', input.terminalApp)

  const status = inspectWorktreeStatus(record)
  return {
    ok: true,
    worktree: status,
    reusedWorktree: wt.reused,
    promptCopied,
    launcherPath
  }
}

export function installAgentCli(
  input: InstallAgentCliInput,
  opts?: {
    homeDir?: string
    skipLaunch?: boolean
  }
): InstallAgentCliResult {
  const homeDir = opts?.homeDir ?? homedir()
  const spec = getDispatchAgentSpec(input.agentCli)
  const dispatchDir = getDispatchDir(homeDir)
  mkdirSync(dispatchDir, { recursive: true })

  const launcherPath = join(dispatchDir, `install-${spec.id}.sh`)
  const script = renderAgentInstallScript({ agentCli: spec.id })
  writeFileSync(launcherPath, script, { encoding: 'utf8', mode: 0o700 })
  chmodSync(launcherPath, 0o700)

  try {
    syncRailSkill({ homeDir, targetAgentCli: input.agentCli })
  } catch {
    // non-fatal: skill sync must not block CLI installation
  }

  if (!opts?.skipLaunch) {
    const command = `/bin/bash ${shellSingleQuote(launcherPath)}`
    launchTerminalTab({
      terminalApp: input.terminalApp,
      worktreePath: homeDir,
      command,
      tabTitle: `Install ${spec.label}`,
      homeDir,
      warpConfigName: 'rail-install'
    })
  }

  return {
    ok: true,
    launcherPath,
    command: spec.installCommand
  }
}
