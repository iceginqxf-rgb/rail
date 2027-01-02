import {
  DEFAULT_WORKSPACE_ICON,
  DEFAULT_WORKSTREAM_ICON,
  isIconColor,
  normalizeIconId
} from './icon-kit'
import type {
  FoundWorkstream,
  RailWorkspace,
  WorkspaceRepoRef,
  WorkspaceWorkstream
} from './types'

export const TEMPORARY_PATH_ROOTS = [
  '/tmp',
  '/private/tmp',
  '/var/folders',
  '/private/var/folders',
  '/var/tmp',
  '/private/var/tmp'
] as const

function normalizePathForCompare(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  return trimmed || '/'
}

/** Pure path-shape check used by both the main process and Node-safe tests. */
export function isTemporaryWorkspacePathString(workspaceRoot: string): boolean {
  const input = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : ''
  if (!input) return false
  const normalized = normalizePathForCompare(input)
  for (const root of TEMPORARY_PATH_ROOTS) {
    if (normalized === root || normalized.startsWith(root + '/')) return true
  }
  return false
}

export function isTemporaryWorkspacePath(workspaceRoot: string): boolean {
  return isTemporaryWorkspacePathString(workspaceRoot)
}

export interface WorkspaceTreeEntry {
  root?: string
  workspaceRoot?: string
  name?: string
  title?: string
  icon?: string
  color?: string
  repos?: WorkspaceRepoRef[]
  githubRepos?: string[]
  workstreams?: WorkspaceWorkstream[]
  activeWorkstreamId?: string | null
  missing?: boolean
  legacy?: boolean
  initialized?: boolean
  hasManifest?: boolean
  hasState?: boolean
  source?: string
  kind?: string
  closed?: boolean
  temporary?: boolean
}

function repoGithubFullName(repo: WorkspaceRepoRef): string | null {
  if (!repo.github) return null
  const owner = repo.github.owner?.trim()
  const name = repo.github.repo?.trim()
  if (!owner || !name) return null
  return `${owner}/${name}`
}

function slugifyRepoId(value: string): string {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || 'repo'
}

export function workspaceRepoNameWithOwner(repo: WorkspaceRepoRef): string | null {
  return repoGithubFullName(repo)
}

export function normalizeWorkspaceRepo(repo: WorkspaceRepoRef): WorkspaceRepoRef | null {
  if (!repo || typeof repo !== 'object') return null
  const id = typeof repo.id === 'string' ? repo.id.trim() : ''
  const name = typeof repo.name === 'string' ? repo.name.trim() : ''
  const repoPath = typeof repo.path === 'string' ? repo.path.trim() : ''
  if (!id || !name) return null
  const owner = repo.github?.owner?.trim()
  const githubRepo = repo.github?.repo?.trim()
  const github = owner && githubRepo
    ? { ...repo.github, owner, repo: githubRepo }
    : undefined
  if (!repoPath && !github) return null
  return {
    id,
    name,
    ...(repoPath ? { path: repoPath } : {}),
    ...(github ? { github } : {})
  }
}

export function normalizeWorkspace(entry: WorkspaceTreeEntry): RailWorkspace | null {
  const root = typeof entry.root === 'string'
    ? entry.root.trim()
    : typeof entry.workspaceRoot === 'string' ? entry.workspaceRoot.trim() : ''
  if (!root) return null
  const repos = (Array.isArray(entry.repos) ? entry.repos : [])
    .map(normalizeWorkspaceRepo)
    .filter((repo): repo is WorkspaceRepoRef => Boolean(repo))
  const githubSet = new Set<string>()
  for (const full of entry.githubRepos ?? []) {
    if (typeof full === 'string' && /^[\w.-]+\/[\w.-]+$/.test(full.trim())) githubSet.add(full.trim())
  }
  for (const repo of repos) {
    const full = repoGithubFullName(repo)
    if (full) githubSet.add(full)
  }
  const workstreams = (Array.isArray(entry.workstreams) ? entry.workstreams : []).map((stream) => ({
    ...stream,
    icon: normalizeIconId('workstream', stream.icon) || DEFAULT_WORKSTREAM_ICON,
    color: isIconColor(stream.color) ? stream.color : ''
  }))
  const activeWorkstreamId = entry.activeWorkstreamId ??
    workstreams.find((stream) => stream.active)?.id ??
    workstreams[0]?.id ??
    null
  const missing = entry.missing === true
  return {
    root,
    name: (typeof entry.name === 'string' && entry.name.trim()) ||
      (typeof entry.title === 'string' && entry.title.trim()) ||
      root.split('/').filter(Boolean).pop() || root,
    icon: normalizeIconId('workspace', entry.icon) || DEFAULT_WORKSPACE_ICON,
    color: isIconColor(entry.color) ? entry.color : '',
    repos,
    githubRepos: [...githubSet],
    workstreams,
    activeWorkstreamId,
    missing,
    legacy: entry.legacy === true,
    initialized: entry.initialized !== false && (entry.hasManifest !== false || entry.hasState !== false),
    updatedAt: workstreams[0]?.updatedAt ?? new Date(0).toISOString()
  }
}

/**
 * Old rail-v2.db remote boards were uninitialized local placeholders pointing at a
 * GitHub Project. They must never surface as Workspace rows in the Rail 2.0 tree.
 */
export function isUninitializedRemoteBoardRemnant(entry: WorkspaceTreeEntry): boolean {
  if (entry.kind === 'board' || entry.kind === 'remote' || entry.source === 'remote' || entry.source === 'github-board') {
    return true
  }
  if (entry.missing === true) return false
  if (entry.hasManifest === true || entry.hasState === true) return false
  if (entry.initialized === true && (entry.workstreams?.length ?? 0) > 0) return false
  return entry.initialized === false || entry.source === 'board' || entry.closed === true
}

export function isVisibleWorkspaceEntry(entry: WorkspaceTreeEntry): boolean {
  const root = entry.root ?? entry.workspaceRoot ?? ''
  if (!root) return false
  if (entry.temporary === true || isTemporaryWorkspacePathString(root)) return false
  if (isUninitializedRemoteBoardRemnant(entry)) return false
  if (entry.missing === true) return true
  return entry.initialized !== false
}

export interface WorkspaceTreeInput {
  workspaces?: WorkspaceTreeEntry[]
  recoveries?: unknown[]
  legacyProjects?: Array<{ id?: string; workspaceRoot?: string; title?: string; initialized?: boolean; closed?: boolean; source?: string }>
  projects?: Array<{ id?: string; workspaceRoot?: string; title?: string; initialized?: boolean; closed?: boolean; source?: string }>
}

/** Build the top-level Workspace rows only; no path-invalid recovery stack and no remote boards. */
export function buildWorkspaceTree(input: WorkspaceTreeInput | WorkspaceTreeEntry[]): RailWorkspace[] {
  if (Array.isArray(input)) {
    return input
      .filter(isVisibleWorkspaceEntry)
      .map(normalizeWorkspace)
      .filter((workspace): workspace is RailWorkspace => Boolean(workspace))
  }
  const entries: WorkspaceTreeEntry[] = [...(input.workspaces ?? [])]
  // Legacy project caches have no local initialized workspace: always drop them.
  for (const leftover of [...(input.legacyProjects ?? []), ...(input.projects ?? [])]) {
    if (!leftover || !leftover.workspaceRoot) continue
    entries.push({
      root: leftover.workspaceRoot,
      title: leftover.title,
      initialized: false,
      source: 'remote',
      closed: leftover.closed ?? true
    })
  }
  // `recoveries` are deliberately ignored: relocation lives in the right properties panel.
  return buildWorkspaceTree(entries)
}

export function sortWorkspaces(workspaces: RailWorkspace[]): RailWorkspace[] {
  return [...workspaces].sort((a, b) => Number(a.missing) - Number(b.missing) || a.name.localeCompare(b.name))
}

export function repoCountKind(count: number): 'none' | 'single' | 'multi' {
  if (count <= 0) return 'none'
  return count === 1 ? 'single' : 'multi'
}

export function findWorkstream(workspace: RailWorkspace | null | undefined, workstreamId: string | null | undefined): WorkspaceWorkstream | null {
  if (!workspace) return null
  if (workstreamId) {
    const found = workspace.workstreams.find((stream) => stream.id === workstreamId)
    if (found) return found
  }
  const active = workspace.workstreams.find((stream) => stream.id === workspace.activeWorkstreamId)
  return active ?? workspace.workstreams.find((stream) => !stream.archived) ?? workspace.workstreams[0] ?? null
}

export function findWorkspace(workspaces: RailWorkspace[], root: string | null | undefined): RailWorkspace | null {
  if (!root) return null
  return workspaces.find((workspace) => workspace.root === root) ?? null
}

export function normalizeWorkstreamName(name: string): string {
  return typeof name === 'string' ? name.trim() : ''
}

export function isValidWorkstreamName(name: string): boolean {
  const trimmed = normalizeWorkstreamName(name)
  return trimmed.length > 0 && trimmed.length <= 120
}

export function isDuplicateWorkstreamName(
  name: string,
  streams: ReadonlyArray<{ id: string; name: string }>,
  exceptId?: string
): boolean {
  const needle = normalizeWorkstreamName(name).toLowerCase()
  if (!needle) return false
  return streams.some((stream) => stream.id !== exceptId && stream.name.trim().toLowerCase() === needle)
}

export function duplicateWorkstreamNameError(
  name: string,
  streams: ReadonlyArray<{ id: string; name: string }>,
  exceptId?: string
): string | null {
  const trimmed = normalizeWorkstreamName(name)
  if (!trimmed) return 'Workstream name must not be empty.'
  if (trimmed.length > 120) return 'Workstream name must be at most 120 characters.'
  if (isDuplicateWorkstreamName(trimmed, streams, exceptId)) {
    return `A workstream named "${trimmed}" already exists in this workspace.`
  }
  return null
}

export interface WorkstreamCandidate {
  id: string
  name: string
}

/** Existing workstreams that are not yet visible in the Rail sidebar. */
export function listAdoptableWorkstreams<T extends WorkstreamCandidate>(
  existing: readonly T[],
  shownIds: Iterable<string>
): T[] {
  const shown = new Set<string>()
  for (const id of shownIds) shown.add(id.toLowerCase())
  const seen = new Set<string>()
  return existing.filter((stream) => {
    const id = stream.id.toLowerCase()
    if (shown.has(id) || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export function markFoundWorkstreams<T extends WorkstreamCandidate & { active?: boolean }>(
  existing: readonly T[],
  shownIds: Iterable<string>
): Array<T & { alreadyShown: boolean }> {
  const shown = new Set<string>()
  for (const id of shownIds) shown.add(id.toLowerCase())
  return existing.map((stream) => ({ ...stream, alreadyShown: shown.has(stream.id.toLowerCase()) }))
}

export function aggregateWorkspaceGithubRepos(workspaces: ReadonlyArray<Pick<RailWorkspace, 'repos' | 'githubRepos'>>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (full: string | null) => {
    if (!full) return
    const trimmed = full.trim()
    if (!/^[\w.-]+\/[\w.-]+$/.test(trimmed)) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(trimmed)
  }
  for (const workspace of workspaces) {
    for (const repo of workspace.repos ?? []) add(repoGithubFullName(repo))
    for (const full of workspace.githubRepos ?? []) add(full)
  }
  return out
}

export interface RepoAccountRef {
  login: string
  enabled?: boolean
}

export interface RepoAccountMatch {
  repoNameWithOwner: string
  accountLogin: string
}

/**
 * Match each GitHub repository to the credential whose login owns it. The owner
 * login is matched case-insensitively; an optional per-account repository list
 * augments matching for organization repositories.
 */
export function matchRepoAccount(
  repoNameWithOwner: string,
  accounts: ReadonlyArray<RepoAccountRef>,
  ownedReposByLogin: Readonly<Record<string, ReadonlyArray<string>>> = {}
): string | null {
  const full = repoNameWithOwner.trim()
  if (!/^[\w.-]+\/[\w.-]+$/.test(full)) return null
  const owner = full.split('/')[0].toLowerCase()
  const enabled = accounts.filter((account) => account.enabled !== false)
  const exact = enabled.find((account) => account.login.toLowerCase() === owner)
  if (exact) return exact.login
  const key = full.toLowerCase()
  for (const account of enabled) {
    const owned = ownedReposByLogin[account.login] ?? ownedReposByLogin[account.login.toLowerCase()] ?? []
    if (owned.some((repo) => repo.toLowerCase() === key)) return account.login
  }
  return null
}

export function assignRepoAccounts(
  repos: ReadonlyArray<string>,
  accounts: ReadonlyArray<RepoAccountRef>,
  ownedReposByLogin: Readonly<Record<string, ReadonlyArray<string>>> = {}
): RepoAccountMatch[] {
  const out: RepoAccountMatch[] = []
  const seen = new Set<string>()
  for (const repo of repos) {
    const key = repo.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const login = matchRepoAccount(repo, accounts, ownedReposByLogin)
    if (login) out.push({ repoNameWithOwner: repo.trim(), accountLogin: login })
  }
  return out
}

export function filterPullRequestsByRepos<T extends { repoNameWithOwner: string }>(
  pullRequests: readonly T[],
  repos: ReadonlyArray<string> | null | undefined
): T[] {
  if (!repos || repos.length === 0) return []
  const allowed = new Set(repos.map((repo) => repo.trim().toLowerCase()).filter(Boolean))
  if (allowed.size === 0) return []
  return pullRequests.filter((pr) => allowed.has(pr.repoNameWithOwner.trim().toLowerCase()))
}

function enabledAccountLoginSet(
  accounts: ReadonlyArray<RepoAccountRef> | null | undefined
): Set<string> | null {
  if (!accounts) return null
  return new Set(
    accounts
      .filter((account) => account.enabled !== false)
      .map((account) => account.login.trim().toLowerCase())
      .filter(Boolean)
  )
}

/**
 * Workspace-level repository account bindings keyed by lowercase owner/repo.
 * Repositories linked without an explicit account are intentionally omitted so
 * callers fall back to the un-scoped behavior. When enabled accounts are
 * provided, bindings whose login is disabled or removed are ignored as well.
 */
export function workspaceRepoAccountBindings(
  repos: ReadonlyArray<Pick<WorkspaceRepoRef, 'github'>> | null | undefined,
  accounts?: ReadonlyArray<RepoAccountRef> | null
): Record<string, string> {
  const enabled = enabledAccountLoginSet(accounts)
  const out: Record<string, string> = {}
  for (const repo of repos ?? []) {
    const full = repoGithubFullName(repo as WorkspaceRepoRef)?.trim().toLowerCase()
    const login = repo.github?.accountLogin?.trim()
    if (!full || !login || full in out) continue
    if (enabled && !enabled.has(login.toLowerCase())) continue
    out[full] = login
  }
  return out
}

/**
 * Filter PR rows by repository scope and, when a workspace explicitly links a
 * repository to an enabled account, prefer rows synchronized by that account.
 * Rows for repositories without a valid account binding keep the legacy
 * repo-only fallback among enabled accounts.
 */
export function filterPullRequestsForWorkspace<
  T extends { repoNameWithOwner: string; accountLogin: string }
>(
  pullRequests: readonly T[],
  repos: ReadonlyArray<string> | null | undefined,
  workspaceOrBindings?:
    | (Pick<RailWorkspace, 'repos'> & { accounts?: ReadonlyArray<RepoAccountRef> })
    | ReadonlyArray<Pick<WorkspaceRepoRef, 'github'>>
    | Readonly<Record<string, string | null | undefined>>
    | null,
  accounts?: ReadonlyArray<RepoAccountRef> | null
): T[] {
  const embeddedAccounts = !Array.isArray(workspaceOrBindings) &&
    workspaceOrBindings &&
    typeof workspaceOrBindings === 'object' &&
    Array.isArray((workspaceOrBindings as { accounts?: unknown }).accounts)
    ? (workspaceOrBindings as { accounts: ReadonlyArray<RepoAccountRef> }).accounts
    : undefined
  const accountFilter = accounts ?? embeddedAccounts
  const enabled = enabledAccountLoginSet(accountFilter)
  const repoScoped = filterPullRequestsByRepos(pullRequests, repos)
  const scoped = enabled
    ? repoScoped.filter((pr) => enabled.has(pr.accountLogin.trim().toLowerCase()))
    : repoScoped
  if (!workspaceOrBindings) return scoped
  let bindings: Record<string, string>
  if (Array.isArray(workspaceOrBindings)) {
    bindings = workspaceRepoAccountBindings(workspaceOrBindings, accountFilter)
  } else {
    const rawRepos = (workspaceOrBindings as Pick<RailWorkspace, 'repos'>).repos
    bindings = Array.isArray(rawRepos)
      ? workspaceRepoAccountBindings(rawRepos, accountFilter)
      : Object.fromEntries(
          Object.entries(workspaceOrBindings as Readonly<Record<string, string | null | undefined>>)
            .map(([repo, login]) => [repo.trim().toLowerCase(), typeof login === 'string' ? login.trim() : ''])
            .filter(([repo, login]) => Boolean(repo && login) && (!enabled || enabled.has(login.toLowerCase())))
        )
  }
  if (Object.keys(bindings).length === 0) return scoped
  const rowsByRepo = new Map<string, typeof scoped>()
  for (const pr of scoped) {
    const key = pr.repoNameWithOwner.trim().toLowerCase()
    const rows = rowsByRepo.get(key)
    if (rows) rows.push(pr)
    else rowsByRepo.set(key, [pr])
  }
  return scoped.filter((pr) => {
    const repoKey = pr.repoNameWithOwner.trim().toLowerCase()
    const preferred = bindings[repoKey]
    if (!preferred) return true
    const repoRows = rowsByRepo.get(repoKey) ?? []
    const hasPreferredRows = repoRows.some(
      (candidate) => candidate.accountLogin.trim().toLowerCase() === preferred.toLowerCase()
    )
    // When the linked account has cached PRs, keep only its rows; when it
    // failed or has no data yet, fall back to the enabled account that synced.
    if (hasPreferredRows) {
      return pr.accountLogin.trim().toLowerCase() === preferred.toLowerCase()
    }
    return true
  })
}

export function addWorkspaceRepoEntry(
  repos: ReadonlyArray<WorkspaceRepoRef>,
  input: WorkspaceRepoRef
): { repos: WorkspaceRepoRef[]; added: boolean } {
  const normalized = normalizeWorkspaceRepo(input)
  if (!normalized) return { repos: [...repos], added: false }
  const incomingFull = repoGithubFullName(normalized)?.toLowerCase() ?? null
  const duplicate = repos.some((repo) => {
    const existingFull = repoGithubFullName(repo)?.toLowerCase() ?? null
    // Remote repositories are identified by normalized owner/repo first. Two
    // organizations can both own a repository named "api"; a shared short name
    // or relative path must not collapse them into one entry.
    if (incomingFull && existingFull) return incomingFull === existingFull
    if (repo.id.toLowerCase() === normalized.id.toLowerCase()) return true
    return Boolean(
      repo.path &&
      normalized.path &&
      normalizePathForCompare(repo.path) === normalizePathForCompare(normalized.path)
    )
  })
  if (duplicate) return { repos: [...repos], added: false }
  let entry = normalized
  if (repos.some((repo) => repo.id.toLowerCase() === normalized.id.toLowerCase())) {
    const base = slugifyRepoId(incomingFull ?? normalized.name)
    let id = base
    for (let n = 2; repos.some((repo) => repo.id.toLowerCase() === id.toLowerCase()); n += 1) {
      id = `${base}-${n}`
    }
    entry = { ...normalized, id }
  }
  return { repos: [...repos.map((repo) => ({ ...repo })), entry], added: true }
}

export function upsertWorkspaceRepoEntry(
  repos: ReadonlyArray<WorkspaceRepoRef>,
  input: WorkspaceRepoRef
): { repos: WorkspaceRepoRef[]; changed: boolean } {
  const normalized = normalizeWorkspaceRepo(input)
  if (!normalized) return { repos: [...repos], changed: false }
  const incomingFull = repoGithubFullName(normalized)?.toLowerCase() ?? null
  const duplicateIndex = repos.findIndex((repo) => {
    const existingFull = repoGithubFullName(repo)?.toLowerCase() ?? null
    if (incomingFull && existingFull) {
      if (incomingFull === existingFull) return true
      // The workspace root can only be one repository even if a manifest still
      // carries stale remote metadata on its `path: "."` entry.
      return Boolean(
        repo.path &&
        normalized.path &&
        normalizePathForCompare(repo.path) === '.' &&
        normalizePathForCompare(normalized.path) === '.'
      )
    }
    if (repo.id.toLowerCase() === normalized.id.toLowerCase()) return true
    return Boolean(
      repo.path &&
      normalized.path &&
      normalizePathForCompare(repo.path) === normalizePathForCompare(normalized.path)
    )
  })
  if (duplicateIndex < 0) {
    const added = addWorkspaceRepoEntry(repos, normalized)
    return { repos: added.repos, changed: added.added }
  }
  const existing = repos[duplicateIndex]
  const mergedGithub = normalized.github
    ? { ...(existing.github ?? {}), ...normalized.github }
    : existing.github
  const mergedPath = normalized.path ?? existing.path
  const merged = normalizeWorkspaceRepo({
    id: existing.id,
    name: existing.github || !normalized.github ? existing.name : normalized.name,
    ...(mergedPath ? { path: mergedPath } : {}),
    ...(mergedGithub ? { github: mergedGithub } : {})
  })
  if (!merged) return { repos: [...repos], changed: false }
  return {
    repos: repos.map((repo, index) => index === duplicateIndex ? merged : { ...repo }),
    changed: JSON.stringify(existing) !== JSON.stringify(merged)
  }
}

export function findWorkspaceRepoEntryIndex(
  repos: ReadonlyArray<WorkspaceRepoRef>,
  target: string
): number | null {
  const needle = target.trim().toLowerCase()
  if (!needle) return null
  const idMatches = repos
    .map((repo, index) => ({ repo, index }))
    .filter(({ repo }) => repo.id.toLowerCase() === needle)
  if (idMatches.length === 1) return idMatches[0].index
  if (idMatches.length > 0) return null
  const nameOrPathMatches = repos
    .map((repo, index) => ({ repo, index }))
    .filter(({ repo }) =>
      repo.name.toLowerCase() === needle ||
      repo.path?.toLowerCase() === needle ||
      (repoGithubFullName(repo)?.toLowerCase() ?? '') === needle
    )
  return nameOrPathMatches.length === 1 ? nameOrPathMatches[0].index : null
}

export function removeWorkspaceRepoEntry(
  repos: ReadonlyArray<WorkspaceRepoRef>,
  target: string
): { repos: WorkspaceRepoRef[]; removed: boolean } {
  const matchedIndex = findWorkspaceRepoEntryIndex(repos, target)
  if (matchedIndex === null) return { repos: [...repos], removed: false }
  return {
    repos: repos.filter((_, index) => index !== matchedIndex),
    removed: true
  }
}

export function workspaceReposByPath(
  repos: ReadonlyArray<WorkspaceRepoRef>,
  root: string
): Array<WorkspaceRepoRef & { path: string; absolutePath: string }> {
  const normalizedRoot = root.replace(/\/+$/, '')
  return repos.flatMap((repo) => {
    const repoPath = typeof repo.path === 'string' ? repo.path.trim() : ''
    if (!repoPath) return []
    const absolutePath = repoPath.startsWith('/') ? repoPath : repoPath === '.' ? normalizedRoot : `${normalizedRoot}/${repoPath}`
    return [{ ...repo, path: repoPath, absolutePath }]
  })
}
