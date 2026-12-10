import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join, resolve, sep } from 'node:path'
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
import {
  getOpenBlockers,
  isCompletedStatus,
  parseCachedAgentSessions
} from '../shared/helpers'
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
  RailIssue,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  WorktreePreflightResult,
  WorktreeRuntimeStatus
} from '../shared/types'
import { RailDatabase } from './db'
import { syncRailSkill } from './rail-skill'

const GIT_ENV: NodeJS.ProcessEnv = {
  ...process.env,
  RAIL_GH_SHIM_BYPASS: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_REPLACE_OBJECTS: '1'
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

function normFsPath(p: string): string {
  try {
    if (existsSync(p)) return realpathSync(p)
  } catch {
    // fallback
  }
  return resolve(p)
}

function getWorktreeLockMap(repoRoot: string): Map<string, string | null> {
  const map = new Map<string, string | null>()
  const res = runGit(repoRoot, ['worktree', 'list', '--porcelain'])
  if (!res.ok || !res.stdout) return map

  let currentPath: string | null = null
  for (const rawLine of res.stdout.split('\n')) {
    const line = rawLine.trimEnd()
    if (!line.trim()) {
      currentPath = null
      continue
    }
    if (line.startsWith('worktree ')) {
      currentPath = normFsPath(line.slice('worktree '.length).trim())
    } else if ((line === 'locked' || line.startsWith('locked ')) && currentPath) {
      const reason = line === 'locked' ? null : line.slice('locked '.length).trim() || null
      map.set(currentPath, reason)
    }
  }
  return map
}

function computeAheadBehind(
  record: IssueWorktreeRecord
): { aheadCount: number | null; behindCount: number; baseRef: string | null } {
  const baseRef = resolveCleanupBase(record)
  const upstream = runGit(record.worktreePath, ['rev-parse', '--symbolic-full-name', '@{upstream}'])
  const aheadCount = countCommitsAhead(
    record.worktreePath,
    upstream.ok && upstream.stdout !== `refs/heads/${record.branchName}`
      ? upstream.stdout
      : baseRef
  )
  const behind = baseRef ? runGit(record.worktreePath, [
    'rev-list', '--count', `HEAD..${baseRef}`, '--'
  ]) : null
  return {
    aheadCount,
    behindCount: behind?.ok ? Number(behind.stdout) || 0 : 0,
    baseRef: baseRef?.replace(/^refs\/(?:remotes|heads)\//, '') ?? null
  }
}

export function setWorktreeLockState(
  record: IssueWorktreeRecord,
  locked: boolean,
  reason?: string | null
): { ok: boolean; locked: boolean; lockReason: string | null; error?: string } {
  const cleanReason = locked ? reason?.trim() || null : null
  if (!existsSync(record.worktreePath) || !existsSync(record.localRepoPath)) {
    return { ok: true, locked, lockReason: cleanReason }
  }

  const lockMap = getWorktreeLockMap(record.localRepoPath)
  const normWt = normFsPath(record.worktreePath)
  const currentlyLocked = lockMap.has(normWt)

  if (locked) {
    if (currentlyLocked) {
      return { ok: true, locked: true, lockReason: lockMap.get(normWt) ?? null }
    }
    const args = ['worktree', 'lock']
    if (cleanReason) {
      args.push('--reason', cleanReason)
    }
    args.push(record.worktreePath)
    const res = runGit(record.localRepoPath, args)
    if (!res.ok) {
      return {
        ok: false,
        locked: currentlyLocked,
        lockReason: lockMap.get(normWt) ?? null,
        error: res.stderr || 'Failed to lock worktree'
      }
    }
    return { ok: true, locked: true, lockReason: cleanReason }
  }

  if (currentlyLocked) {
    const res = runGit(record.localRepoPath, ['worktree', 'unlock', record.worktreePath])
    if (!res.ok && !res.stderr.toLowerCase().includes('not locked')) {
      return {
        ok: false,
        locked: true,
        lockReason: lockMap.get(normWt) ?? null,
        error: res.stderr || 'Failed to unlock worktree'
      }
    }
  }
  return { ok: true, locked: false, lockReason: null }
}

export function inspectWorktreeStatus(
  record: IssueWorktreeRecord,
  opts?: { fetchOrigin?: boolean }
): WorktreeRuntimeStatus {
  const exists = existsSync(record.worktreePath) && existsSync(join(record.worktreePath, '.git'))
  const lockMap = existsSync(record.localRepoPath) ? getWorktreeLockMap(record.localRepoPath) : new Map()
  const normWt = normFsPath(record.worktreePath)
  const nativeLocked = lockMap.has(normWt)
  const nativeReason = lockMap.get(normWt) ?? null
  const manualLocked = Boolean(record.locked) || nativeLocked
  const locked = manualLocked || Boolean(record.blockerReason)
  const lockReason = record.lockReason ?? nativeReason ?? record.blockerReason ?? null

  if (!exists) {
    return {
      ...record,
      exists: false,
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
      baseRef: null,
      currentBranch: null,
      manualLocked,
      locked,
      lockReason
    }
  }

  if (opts?.fetchOrigin && existsSync(record.localRepoPath)) {
    const hasOrigin = runGit(record.localRepoPath, ['remote', 'get-url', 'origin']).ok
    if (hasOrigin) {
      runGit(record.localRepoPath, ['fetch', 'origin', '--prune'], 5000)
    }
  }

  const statusRes = runGit(record.worktreePath, ['status', '--porcelain'])
  const dirtyCount =
    statusRes.ok && statusRes.stdout
      ? statusRes.stdout.split('\n').filter((line) => line.trim().length > 0).length
      : 0

  const branchRes = runGit(record.worktreePath, ['symbolic-ref', '--short', 'HEAD'])
  const currentBranch = branchRes.ok && branchRes.stdout ? branchRes.stdout : record.branchName

  const { aheadCount, behindCount, baseRef } = computeAheadBehind(record)

  return {
    ...record,
    exists: true,
    dirtyCount,
    aheadCount,
    behindCount,
    baseRef,
    currentBranch,
    manualLocked,
    locked,
    lockReason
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

function remoteDefaultRef(repoRoot: string): string | null {
  const result = runGit(repoRoot, ['symbolic-ref', 'refs/remotes/origin/HEAD'])
  return result.ok && result.stdout.startsWith('refs/remotes/origin/') &&
    result.stdout !== 'refs/remotes/origin/HEAD'
    ? result.stdout
    : null
}

function resolveCleanupBase(record: IssueWorktreeRecord): string | null {
  const remoteDefault = remoteDefaultRef(record.localRepoPath)
  if (remoteDefault) return remoteDefault
  return ['refs/heads/main', 'refs/heads/master'].find(
    (ref) => ref !== `refs/heads/${record.branchName}` && gitRefExists(record.localRepoPath, ref)
  ) ?? null
}

function countCommitsAhead(worktreePath: string, baseRef: string | null): number | null {
  if (!baseRef) return null
  const result = runGit(worktreePath, ['rev-list', '--count', `${baseRef}..HEAD`, '--'])
  return result.ok && /^\d+$/.test(result.stdout) ? Number(result.stdout) : null
}

function verifyCleanupWorktree(
  record: IssueWorktreeRecord,
  worktreesRoot: string
): { reason: string; error: string } | null {
  if (record.locked || record.blockerReason) {
    return { reason: 'locked', error: 'Worktree is held; clear the hold before removing it' }
  }
  const { localRepoPath, worktreePath, branchName } = record
  if (!isStrictlyInsideDir(worktreePath, worktreesRoot) ||
      !isStrictlyInsideDir(normFsPath(worktreePath), normFsPath(worktreesRoot))) {
    return { reason: 'outside_root', error: 'Worktree is outside its configured root' }
  }
  if (!existsSync(localRepoPath)) {
    return { reason: 'missing_repo', error: 'Original repository directory was moved or deleted' }
  }
  if (!existsSync(join(worktreePath, '.git'))) {
    return { reason: 'missing_git', error: 'Worktree is missing or its Git metadata is missing' }
  }
  const list = runGit(localRepoPath, ['worktree', 'list', '--porcelain', '-z'])
  const canonicalPath = normFsPath(worktreePath)
  const entry = list.ok ? list.stdout.split('\0\0').map((item) => item.split('\0')).find(
    ([path]) => path.startsWith('worktree ') && normFsPath(path.slice(9)) === canonicalPath
  ) : undefined
  if (entry?.some((field) => field === 'locked' || field.startsWith('locked '))) {
    return { reason: 'locked', error: 'Worktree is locked; unlock it before removing it' }
  }
  const worktree = runGit(worktreePath, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'
  ])
  const clone = runGit(localRepoPath, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'
  ])
  const [root, gitDir, commonDir] = worktree.stdout.split('\n')
  const [cloneRoot, cloneCommonDir] = clone.stdout.split('\n')
  const branch = runGit(worktreePath, ['symbolic-ref', 'HEAD'])
  const expectedBranch = `refs/heads/${branchName}`
  if (!entry?.includes(`branch ${expectedBranch}`) || !worktree.ok || !clone.ok ||
      !branch.ok || branch.stdout !== expectedBranch ||
      normFsPath(root) !== canonicalPath || normFsPath(cloneRoot) !== normFsPath(localRepoPath) ||
      normFsPath(gitDir) === normFsPath(commonDir) ||
      normFsPath(commonDir) !== normFsPath(cloneCommonDir)) {
    return { reason: 'invalid_git', error: 'Git could not verify the registered worktree and its branch' }
  }
  return null
}

function dispatchReservationPath(worktreePath: string): string {
  return join(normFsPath(dirname(worktreePath)), `.${basename(worktreePath)}.rail-dispatch`)
}

function releaseDispatchReservation(reservationPath: string, tokenPath?: string): void {
  try {
    // Removing the empty token directory revokes any terminal launch that has
    // not claimed it. A live launcher owns its non-empty token directory.
    if (tokenPath) rmdirSync(tokenPath)
    rmdirSync(reservationPath)
  } catch {
    // Keep the reservation when ownership or terminal state is uncertain.
  }
}

function worktreeOccupancy(worktreePath: string): 'idle' | 'busy' | 'unknown' {
  try {
    // Field output keeps diagnostics enabled. lsof -t implicitly suppresses warnings.
    const output = execFileSync(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', [
      '-nP', '-Fp', '+D', normFsPath(worktreePath)
    ], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
    return output.trim() ? 'busy' : 'unknown'
  } catch (error) {
    const result = error as { status?: number; stdout?: string; stderr?: string }
    if (result.stdout?.trim()) return 'busy'
    // lsof exits 1 without output when it found no matching open files.
    return result.status === 1 && !result.stderr?.trim() ? 'idle' : 'unknown'
  }
}

function cleanupStatus(worktreePath: string): ReturnType<typeof runGit> {
  return runGit(worktreePath, [
    'status', '--porcelain', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'
  ])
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

  const invalid = verifyCleanupWorktree(record, worktreesRoot)
  if (invalid) return { removed: false, error: invalid.error }

  const status = cleanupStatus(record.worktreePath)
  if (!status.ok) {
    return { removed: false, error: status.stderr || 'Git could not verify worktree status' }
  }
  if (!force) {
    const dirtyCount = status.stdout ? status.stdout.split('\n').length : 0
    const aheadCount = countCommitsAhead(record.worktreePath, resolveCleanupBase(record))
    if (aheadCount === null) {
      return { removed: false, error: 'Git could not verify the base branch and local commits' }
    }
    if (dirtyCount > 0 || aheadCount > 0) {
      return { removed: false, needsForce: true, dirtyCount, aheadCount }
    }
  }

  const reservationPath = dispatchReservationPath(record.worktreePath)
  try {
    mkdirSync(reservationPath, { mode: 0o700 })
  } catch {
    return { removed: false, error: 'Worktree is reserved for dispatch or its reservation cannot be verified' }
  }
  try {
    const occupancy = worktreeOccupancy(record.worktreePath)
    if (occupancy !== 'idle') {
      return {
        removed: false,
        error: occupancy === 'busy' ? 'A process is using the worktree' : 'Could not verify worktree occupancy'
      }
    }

    const args = ['worktree', 'remove', ...(force ? ['--force'] : []), '--', record.worktreePath]
    const result = runGit(record.localRepoPath, args, 15000)
    if (!result.ok || existsSync(record.worktreePath)) {
      return { removed: false, error: result.stderr || 'Git did not remove the worktree' }
    }
    removeDispatchArtifacts(dispatchDir, record.repoNameWithOwner, record.issueNumber)
    const deletedBranch = deleteBranch && runGit(record.localRepoPath, [
      'branch', '-d', '--', record.branchName
    ]).ok
    return { removed: true, deletedBranch }
  } finally {
    releaseDispatchReservation(reservationPath)
  }
}

export function removeRecordedIssueWorktree(
  db: RailDatabase,
  input: RemoveWorktreeInput,
  homeDir = homedir()
): RemoveWorktreeResult {
  const record = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber)
  if (!record) return { removed: false, error: 'Worktree record not found' }

  const result = cleanupIssueWorktree({
    record,
    force: input.force,
    deleteBranch: input.deleteBranch,
    worktreesRoot: getWorktreesRoot(homeDir),
    dispatchDir: getDispatchDir(homeDir)
  })
  if (result.removed) db.removeIssueWorktree(record.repoNameWithOwner, record.issueNumber)
  return result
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
  const minAgeMs = opts?.minAgeMs ?? 0
  const nowMs = opts?.nowMs ?? Date.now()
  const dispatchedAt = Date.parse(record.lastDispatchedAt)
  if (minAgeMs > 0 && (!Number.isFinite(dispatchedAt) || nowMs - dispatchedAt < minAgeMs)) {
    return { safe: false, reason: 'recently_dispatched' }
  }
  const invalid = verifyCleanupWorktree(record, opts?.worktreesRoot ?? getWorktreesRoot())
  if (invalid) return { safe: false, reason: invalid.reason }

  const status = cleanupStatus(record.worktreePath)
  if (!status.ok) return { safe: false, reason: 'status_failed' }
  if (status.stdout) return { safe: false, reason: 'dirty' }

  const defaultRef = remoteDefaultRef(record.localRepoPath)
  if (!defaultRef || defaultRef === `refs/remotes/origin/${record.branchName}`) {
    return { safe: false, reason: 'unknown_default_branch' }
  }
  const merged = runGit(record.worktreePath, ['merge-base', '--is-ancestor', 'HEAD', defaultRef])
  if (!merged.ok) return { safe: false, reason: 'not_merged' }

  if (existsSync(dispatchReservationPath(record.worktreePath))) {
    return { safe: false, reason: 'occupied' }
  }
  const occupancy = worktreeOccupancy(record.worktreePath)
  return occupancy === 'idle'
    ? { safe: true }
    : { safe: false, reason: occupancy === 'busy' ? 'occupied' : 'occupancy_unknown' }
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

export function preflightIssueWorktree(
  db: RailDatabase,
  repoNameWithOwner: string,
  issueNumber: number,
  opts?: { fetchOrigin?: boolean }
): WorktreePreflightResult {
  const record = db.getIssueWorktree(repoNameWithOwner, issueNumber)
  const targetRepoKey = normalizeRepoKey(repoNameWithOwner)
  const matchingIssue = db
    .listIssues()
    .find(
      (i) => normalizeRepoKey(i.repoNameWithOwner) === targetRepoKey && i.number === issueNumber
    )
  const runningSessionsCount = matchingIssue
    ? parseCachedAgentSessions(matchingIssue).filter((s) => s.status === 'running').length
    : 0

  if (!record) {
    return {
      exists: false,
      branchName: null,
      baseRef: null,
      dirtyCount: 0,
      aheadCount: 0,
      behindCount: 0,
      locked: false,
      lockReason: null,
      runningSessionsCount
    }
  }

  const status = inspectWorktreeStatus(record, { fetchOrigin: opts?.fetchOrigin })
  return {
    exists: status.exists,
    branchName: status.currentBranch ?? status.branchName,
    baseRef: status.baseRef,
    dirtyCount: status.dirtyCount,
    aheadCount: status.aheadCount,
    behindCount: status.behindCount,
    locked: status.locked,
    lockReason: status.lockReason,
    runningSessionsCount
  }
}

export function syncWorktreeLocksForIssues(
  db: RailDatabase,
  issues: RailIssue[]
): { lockedNumbers: number[]; unlockedNumbers: number[] } {
  const allIssues = db.listIssues()
  const issuePool = allIssues.length > 0 ? allIssues : issues
  const lockedNumbers: number[] = []
  const unlockedNumbers: number[] = []

  for (const issue of issues) {
    const record = db.getIssueWorktree(issue.repoNameWithOwner, issue.number)
    if (!record) continue
    const openBlockers = getOpenBlockers(issue, issuePool)
    const reason = openBlockers.length
      ? `Blocked by ${openBlockers.map((blocker) => `#${blocker.number}`).join(', ')}`
      : null
    if (reason !== (record.blockerReason ?? null)) {
      db.setIssueWorktreeBlocker(record.repoNameWithOwner, record.issueNumber, reason)
      if (reason) lockedNumbers.push(record.issueNumber)
      else unlockedNumbers.push(record.issueNumber)
    }
  }

  return { lockedNumbers, unlockedNumbers }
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
  reservation?: { path: string; token: string }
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
    repoNameWithOwner: opts.repoNameWithOwner,
    reservation: opts.reservation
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
    fetchOrigin?: boolean
    launch?: typeof launchTerminalTab
  }
): DispatchIssueResult {
  const homeDir = opts?.homeDir ?? homedir()
  const localRepoPath = db.getRepoLocalPath(input.repoNameWithOwner)
  if (!localRepoPath) {
    throw new Error(`No local repository directory bound for ${input.repoNameWithOwner}`)
  }

  const worktreesRoot = getWorktreesRoot(homeDir)
  const worktreePath = buildIssueWorktreePath(worktreesRoot, input.repoNameWithOwner, input.issueNumber)
  mkdirSync(dirname(worktreePath), { recursive: true })
  const reservationPath = dispatchReservationPath(worktreePath)
  try {
    mkdirSync(reservationPath, { mode: 0o700 })
  } catch {
    throw new Error('Worktree is already reserved for dispatch or its reservation cannot be created')
  }

  const token = randomUUID()
  const tokenPath = join(reservationPath, token)
  let tokenCreated = false
  let handedOff = false
  try {
    mkdirSync(tokenPath, { mode: 0o700 })
    tokenCreated = true
    if (existsSync(worktreePath) && worktreeOccupancy(worktreePath) !== 'idle') {
      throw new Error('Worktree is occupied or its occupancy cannot be verified')
    }
    const wt = ensureIssueWorktree({
      localRepoPath,
      repoNameWithOwner: input.repoNameWithOwner,
      issueNumber: input.issueNumber,
      worktreesRoot,
      baseBranch: input.baseBranch,
      fetchOrigin: opts?.fetchOrigin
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
      prompt: input.prompt,
      reservation: opts?.skipLaunch ? undefined : { path: reservationPath, token }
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

    if (!opts?.skipLaunch) {
      const command = `/bin/bash ${shellSingleQuote(launcherPath)} ${shellSingleQuote(token)}`
      const launch = opts?.launch ?? launchTerminalTab
      launch({
        terminalApp: input.terminalApp,
        worktreePath: wt.worktreePath,
        command,
        tabTitle: `#${input.issueNumber} ${spec.label}`,
        homeDir,
        warpConfigName: `rail-dispatch-${buildRepoWorktreeSlug(input.repoNameWithOwner)}-${input.issueNumber}`
      })
      handedOff = true
    }

    const status = inspectWorktreeStatus(db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber) ?? record)
    return {
      ok: true,
      worktree: status,
      reusedWorktree: wt.reused,
      promptCopied,
      launcherPath
    }
  } finally {
    if (!handedOff) releaseDispatchReservation(reservationPath, tokenCreated ? tokenPath : undefined)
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
