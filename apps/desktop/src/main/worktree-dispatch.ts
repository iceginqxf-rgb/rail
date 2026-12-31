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
  confirmedDispatchBlockers,
  getDispatchBlockers,
  getSyncedOpenBlockers,
  isCompletedStatus,
  isPullRequestHeadOid,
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
  IssueBlockerRef,
  IssueWorktreeRecord,
  LocalRepoValidation,
  RailIssue,
  RailPullRequest,
  RemoveWorktreeInput,
  RemoveWorktreeResult,
  WorktreeLockInput,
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

function readWorktreeEntry(record: IssueWorktreeRecord): string[] | undefined {
  const list = runGit(record.localRepoPath, ['worktree', 'list', '--porcelain', '-z'])
  const canonicalPath = normFsPath(record.worktreePath)
  return list.ok ? list.stdout.split('\0\0').map((item) => item.split('\0')).find(
    ([path]) => path.startsWith('worktree ') && normFsPath(path.slice(9)) === canonicalPath
  ) : undefined
}

function readNativeLock(entry: string[]): { locked: boolean; reason: string | null } {
  const field = entry.find((value) => value === 'locked' || value.startsWith('locked '))
  return { locked: field !== undefined, reason: field?.slice(7) || null }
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

function reconcileNativeWorktreeLock(
  db: RailDatabase,
  record: IssueWorktreeRecord,
  held: boolean
): { ok: true; changed: boolean } | { ok: false; error: string } {
  const entry = readWorktreeEntry(record)
  const invalid = verifyRegisteredWorktree(record, entry)
  if (invalid || !entry) {
    return { ok: false, error: invalid?.error ?? 'Git could not verify the registered worktree' }
  }

  const native = readNativeLock(entry)
  if (held && native.locked) {
    // External and legacy locks already protect the directory. Only an exact
    // token persisted by Rail gives us permission to unlock a native lock.
    if (record.nativeLockToken && native.reason !== record.nativeLockToken) {
      db.setIssueWorktreeNativeLockToken(record, null)
    }
    return { ok: true, changed: false }
  }

  const { localRepoPath, worktreePath, nativeLockToken } = record
  if (!held && (!native.locked || !nativeLockToken || native.reason !== nativeLockToken)) {
    if (nativeLockToken) db.setIssueWorktreeNativeLockToken(record, null)
    return { ok: true, changed: false }
  }

  const token = nativeLockToken ?? `Rail hold ${randomUUID()}`
  if (held) {
    db.setIssueWorktreeNativeLockToken(record, token)
    db.flush()
  }
  const args = held
    ? ['worktree', 'lock', '--reason', token, '--', worktreePath]
    : ['worktree', 'unlock', '--', worktreePath]
  const result = runGit(localRepoPath, args)
  const afterEntry = readWorktreeEntry(record)
  const after = afterEntry ? readNativeLock(afterEntry) : null
  if (!after || (held ? !after.locked : after.locked && after.reason === token)) {
    return { ok: false, error: result.stderr || 'Git could not verify the worktree lock change' }
  }
  if (!held || after.reason !== token) db.setIssueWorktreeNativeLockToken(record, null)
  return { ok: true, changed: result.ok && (held ? after.reason === token : !after.locked) }
}

export function setRecordedWorktreeLock(db: RailDatabase, input: WorktreeLockInput): IssueWorktreeRecord {
  const { repoNameWithOwner, issueNumber, locked, reason } = input
  const record = db.getIssueWorktree(repoNameWithOwner, issueNumber)
  if (!record) throw new Error('Worktree record not found')

  if (locked) db.setIssueWorktreeLock(repoNameWithOwner, issueNumber, true, reason)
  const change = reconcileNativeWorktreeLock(db, record, locked || Boolean(record.blockerReason))
  if (!change.ok) throw new Error(change.error)
  if (!locked) db.setIssueWorktreeLock(repoNameWithOwner, issueNumber, false)
  return db.getIssueWorktree(repoNameWithOwner, issueNumber) ?? record
}

export function inspectWorktreeStatus(
  record: IssueWorktreeRecord,
  opts?: { fetchOrigin?: boolean }
): WorktreeRuntimeStatus {
  const exists = existsSync(record.worktreePath) && existsSync(join(record.worktreePath, '.git'))
  const entry = existsSync(record.localRepoPath) ? readWorktreeEntry(record) : undefined
  const native = entry ? readNativeLock(entry) : null
  const nativeLocked = native?.locked ?? false
  const manualLocked = Boolean(record.locked)
  const locked = manualLocked || Boolean(record.blockerReason) || nativeLocked
  const lockReason = record.lockReason ?? record.blockerReason ?? native?.reason ?? null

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
      nativeLocked,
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
    nativeLocked,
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
  const { worktreePath } = record
  if (!isStrictlyInsideDir(worktreePath, worktreesRoot) ||
      !isStrictlyInsideDir(normFsPath(worktreePath), normFsPath(worktreesRoot))) {
    return { reason: 'outside_root', error: 'Worktree is outside its configured root' }
  }
  const entry = readWorktreeEntry(record)
  if (entry && readNativeLock(entry).locked) {
    return { reason: 'locked', error: 'Worktree is locked; unlock it before removing it' }
  }
  return verifyRegisteredWorktree(record, entry, record.branchName)
}

function verifyRegisteredWorktree(
  record: IssueWorktreeRecord,
  entry: string[] | undefined,
  branchName?: string
): { reason: string; error: string } | null {
  const { localRepoPath, worktreePath } = record
  if (!existsSync(localRepoPath)) {
    return { reason: 'missing_repo', error: 'Original repository directory was moved or deleted' }
  }
  if (!existsSync(join(worktreePath, '.git'))) {
    return { reason: 'missing_git', error: 'Worktree is missing or its Git metadata is missing' }
  }
  const canonicalPath = normFsPath(worktreePath)
  const worktree = runGit(worktreePath, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'
  ])
  const clone = runGit(localRepoPath, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'
  ])
  const [root, gitDir, commonDir] = worktree.stdout.split('\n')
  const [cloneRoot, cloneCommonDir] = clone.stdout.split('\n')
  if (branchName) {
    const branch = runGit(worktreePath, ['symbolic-ref', 'HEAD'])
    const expectedBranch = `refs/heads/${branchName}`
    if (!entry?.includes(`branch ${expectedBranch}`) || !branch.ok || branch.stdout !== expectedBranch) {
      return { reason: 'invalid_git', error: 'Git could not verify the registered worktree branch' }
    }
  }
  if (!entry || !worktree.ok || !clone.ok ||
      normFsPath(root) !== canonicalPath || normFsPath(cloneRoot) !== normFsPath(localRepoPath) ||
      normFsPath(gitDir) === normFsPath(commonDir) ||
      normFsPath(commonDir) !== normFsPath(cloneCommonDir)) {
    return { reason: 'invalid_git', error: 'Git could not verify the registered worktree' }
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

type MergedPullRequestEvidence = Pick<
  RailPullRequest,
  'repoNameWithOwner' | 'state' | 'headRefOid' | 'baseRefName'
>

function readWorktreeHeadOid(worktreePath: string): string | null {
  const res = runGit(worktreePath, ['rev-parse', 'HEAD'])
  if (!res.ok || !isPullRequestHeadOid(res.stdout)) return null
  return res.stdout.toLowerCase()
}

function extractDefaultBranchName(defaultRef: string | null): string | null {
  if (!defaultRef) return null
  if (defaultRef.startsWith('refs/remotes/origin/')) {
    return defaultRef.slice('refs/remotes/origin/'.length) || null
  }
  if (defaultRef.startsWith('refs/heads/')) {
    return defaultRef.slice('refs/heads/'.length) || null
  }
  return null
}

function isWorktreeHeadMerged(
  record: IssueWorktreeRecord,
  opts?: {
    defaultRef?: string | null
    confirmedMergedHeadOids?: ReadonlySet<string>
    mergedPullRequests?: MergedPullRequestEvidence[]
  }
): boolean {
  const defaultRef = opts?.defaultRef ?? remoteDefaultRef(record.localRepoPath)
  if (defaultRef && defaultRef !== `refs/remotes/origin/${record.branchName}`) {
    const merged = runGit(record.worktreePath, ['merge-base', '--is-ancestor', 'HEAD', defaultRef])
    if (merged.ok) return true
  }

  const localHeadOid = readWorktreeHeadOid(record.worktreePath)
  if (!localHeadOid) return false

  if (opts?.confirmedMergedHeadOids?.has(localHeadOid)) {
    return true
  }

  const defaultBranchName = extractDefaultBranchName(defaultRef)
  if (defaultBranchName && opts?.mergedPullRequests) {
    const repoKey = normalizeRepoKey(record.repoNameWithOwner)
    const matched = opts.mergedPullRequests.some(
      (pr) =>
        pr.state === 'MERGED' &&
        normalizeRepoKey(pr.repoNameWithOwner) === repoKey &&
        isPullRequestHeadOid(pr.headRefOid) &&
        pr.headRefOid.toLowerCase() === localHeadOid &&
        pr.baseRefName === defaultBranchName
    )
    if (matched) return true
  }

  return false
}

function isPathInsideOrEqual(candidatePath: string, canonicalPath: string, rawPath: string): boolean {
  const canonicalPrefix = `${canonicalPath}${sep}`
  const rawPrefix = `${rawPath}${sep}`
  if (
    candidatePath === canonicalPath ||
    candidatePath.startsWith(canonicalPrefix) ||
    candidatePath === rawPath ||
    candidatePath.startsWith(rawPrefix)
  ) {
    return true
  }
  if (candidatePath === '/' || !candidatePath) return false
  const normCandidate = normFsPath(candidatePath)
  return normCandidate === canonicalPath || normCandidate.startsWith(canonicalPrefix)
}

function parseLsofCwdOutput(stdout: string, canonicalPath: string, rawPath: string): 'idle' | 'busy' | 'unknown' {
  if (!stdout.trim()) return 'unknown'
  let sawPid = false
  for (const line of stdout.split('\n')) {
    if (!line) continue
    if (line.startsWith('p') && line.length > 1) {
      sawPid = true
    } else if (line.startsWith('n') && line.length > 1) {
      const p = line.slice(1)
      if (isPathInsideOrEqual(p, canonicalPath, rawPath)) {
        return 'busy'
      }
    }
  }
  return sawPid ? 'idle' : 'unknown'
}

function worktreeOccupancy(worktreePath: string): 'idle' | 'busy' | 'unknown' {
  const canonicalPath = normFsPath(worktreePath)
  const rawPath = resolve(worktreePath)
  try {
    // Query only process cwd entries (-d cwd) so large ignored trees like node_modules never stall lsof.
    const output = execFileSync(process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof', [
      '-nP', '-Fpn', '-d', 'cwd'
    ], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] })
    return parseLsofCwdOutput(output, canonicalPath, rawPath)
  } catch (error) {
    const result = error as { status?: number; stdout?: string; stderr?: string }
    if (result.stdout) {
      const parsed = parseLsofCwdOutput(result.stdout, canonicalPath, rawPath)
      if (parsed === 'busy') return 'busy'
    }
    return 'unknown'
  }
}

function cleanupStatus(worktreePath: string): ReturnType<typeof runGit> {
  return runGit(worktreePath, [
    'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'
  ])
}

export function cleanupIssueWorktree(opts: {
  record: IssueWorktreeRecord
  force?: boolean
  deleteBranch?: boolean
  worktreesRoot?: string
  dispatchDir?: string
  confirmedMergedHeadOids?: ReadonlySet<string>
  mergedPullRequests?: MergedPullRequestEvidence[]
}): RemoveWorktreeResult {
  const worktreesRoot = opts.worktreesRoot ?? getWorktreesRoot()
  const dispatchDir = opts.dispatchDir ?? getDispatchDir()
  const { record, force = false, deleteBranch = false } = opts

  if (record.locked || record.blockerReason) {
    return { removed: false, error: 'Worktree is held; clear the hold before removing it' }
  }
  if (!isStrictlyInsideDir(record.worktreePath, worktreesRoot)) {
    return { removed: false, error: 'Worktree is outside its configured root' }
  }

  // Allow clearing stale DB records when the worktree directory was already removed on disk
  if (!existsSync(record.worktreePath)) {
    if (existsSync(record.localRepoPath)) {
      const entry = readWorktreeEntry(record)
      if (entry && readNativeLock(entry).locked) {
        return { removed: false, error: 'Worktree is locked; unlock it before removing it' }
      }
      runGit(record.localRepoPath, ['worktree', 'prune'])
    }
    removeDispatchArtifacts(dispatchDir, record.repoNameWithOwner, record.issueNumber)
    const deletedBranch = Boolean(
      deleteBranch &&
      existsSync(record.localRepoPath) &&
      runGit(record.localRepoPath, ['branch', '-d', '--', record.branchName]).ok
    )
    return { removed: true, deletedBranch }
  }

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
    const effectiveAheadCount =
      aheadCount > 0 &&
      dirtyCount === 0 &&
      isWorktreeHeadMerged(record, {
        confirmedMergedHeadOids: opts.confirmedMergedHeadOids,
        mergedPullRequests: opts.mergedPullRequests
      })
        ? 0
        : aheadCount
    if (dirtyCount > 0 || effectiveAheadCount > 0) {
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
    if (occupancy === 'busy') {
      return { removed: false, error: 'A process is using the worktree' }
    }
    if (occupancy === 'unknown' && !force) {
      return { removed: false, needsForce: true, error: 'Could not verify worktree occupancy' }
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
    dispatchDir: getDispatchDir(homeDir),
    mergedPullRequests: db.listPullRequests()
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
    confirmedMergedHeadOids?: ReadonlySet<string>
    mergedPullRequests?: MergedPullRequestEvidence[]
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
  if (
    !isWorktreeHeadMerged(record, {
      defaultRef,
      confirmedMergedHeadOids: opts?.confirmedMergedHeadOids,
      mergedPullRequests: opts?.mergedPullRequests
    })
  ) {
    return { safe: false, reason: 'not_merged' }
  }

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
    confirmedMergedHeadOids?: ReadonlySet<string>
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
  const mergedPullRequests = db.listPullRequests().filter((pr) => pr.state === 'MERGED')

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
      nowMs: opts?.nowMs,
      confirmedMergedHeadOids: opts?.confirmedMergedHeadOids,
      mergedPullRequests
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
      dispatchDir,
      confirmedMergedHeadOids: opts?.confirmedMergedHeadOids,
      mergedPullRequests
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
      nativeLocked: false,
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
    nativeLocked: status.nativeLocked,
    lockReason: status.lockReason,
    runningSessionsCount
  }
}

function blockerHoldReason(blockers: IssueBlockerRef[]): string | null {
  return blockers.length ? `Blocked by ${blockers.map((blocker) => `#${blocker.number}`).join(', ')}` : null
}

function updateBlockerHold(db: RailDatabase, record: IssueWorktreeRecord, reason: string | null) {
  const previous = record.blockerReason ?? null
  const held = Boolean(record.locked || reason)
  if (!held && !previous) return { ok: true, changed: false } as const
  if (reason && reason !== previous) {
    db.setIssueWorktreeBlocker(record.repoNameWithOwner, record.issueNumber, reason)
  }
  const change = reconcileNativeWorktreeLock(db, record, held)
  if (change.ok && !reason && previous) {
    db.setIssueWorktreeBlocker(record.repoNameWithOwner, record.issueNumber, null)
  }
  return change
}

export function syncWorktreeLocksForIssues(
  db: RailDatabase,
  issues: RailIssue[]
): { lockedNumbers: number[]; unlockedNumbers: number[]; failedNumbers: number[] } {
  const lockedNumbers: number[] = []
  const unlockedNumbers: number[] = []
  const failedNumbers: number[] = []

  for (const issue of issues) {
    const record = db.getIssueWorktree(issue.repoNameWithOwner, issue.number)
    if (!record || record.issueId !== issue.issueId) continue
    const openBlockers = getSyncedOpenBlockers(issue)
    const reason = openBlockers === null ? record.blockerReason ?? null : blockerHoldReason(openBlockers)
    const change = updateBlockerHold(db, record, reason)
    if (!change.ok) failedNumbers.push(record.issueNumber)
    else if (change.changed) {
      (record.locked || reason ? lockedNumbers : unlockedNumbers).push(record.issueNumber)
    }
  }

  return { lockedNumbers, unlockedNumbers, failedNumbers }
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

export function dispatchIssueFromDesktop(
  db: RailDatabase,
  input: DispatchIssueInput,
  opts?: Parameters<typeof dispatchIssueToAgent>[2]
): DispatchIssueResult {
  const localIssues = db.listIssues().filter((issue) =>
    normalizeRepoKey(issue.repoNameWithOwner) === normalizeRepoKey(input.repoNameWithOwner) &&
    issue.number === input.issueNumber
  )
  const blockers = getDispatchBlockers(localIssues, input.issueId)
  if (blockers === null) {
    throw new Error('Dependency state is unavailable in the local sync. Refresh the project before dispatch.')
  }
  if (blockers.length && !confirmedDispatchBlockers(blockers, input.confirmedBlockerIds)) {
    const numbers = [...new Set(blockers.map((blocker) => `#${blocker.number}`))]
    throw new Error(`Dispatch blocked by ${numbers.join(', ')}. Confirm the current dependencies before dispatch.`)
  }
  return dispatchIssueToAgent(db, input, opts, blockerHoldReason(blockers))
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
  },
  dependencyHold?: string | null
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
    if (dependencyHold !== undefined) {
      const stored = db.getIssueWorktree(input.repoNameWithOwner, input.issueNumber) ?? record
      const hold = updateBlockerHold(db, stored, dependencyHold)
      if (!hold.ok) throw new Error(hold.error)
    }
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
