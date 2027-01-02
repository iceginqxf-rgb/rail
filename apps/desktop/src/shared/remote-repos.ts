import type {
  AddWorkspaceRepoInput,
  GitHubAccount,
  RepoSummary,
  WorkspaceRepoRef
} from './types'

export interface RemoteRepoOption {
  id: string
  nameWithOwner: string
  owner: string
  repo: string
  accountLogin: string
  avatarUrl: string
  isPrivate: boolean
  updatedAt?: string
  localPath?: string
}

export interface PendingRemoteRepo {
  owner: string
  repo: string
  name: string
  accountLogin?: string
  remoteUrl?: string
  isPrivate?: boolean
}

export function parseRepoNameWithOwner(
  value: string
): { owner: string; repo: string; nameWithOwner: string } | null {
  const trimmed = typeof value === 'string'
    ? value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '')
    : ''
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed)
  if (!match) return null
  return { owner: match[1], repo: match[2], nameWithOwner: `${match[1]}/${match[2]}` }
}

function localPathFor(repoNameWithOwner: string, repoLocalPaths?: Record<string, string>): string | undefined {
  if (!repoLocalPaths) return undefined
  const key = repoNameWithOwner.toLowerCase()
  for (const [repo, localPath] of Object.entries(repoLocalPaths)) {
    if (repo.toLowerCase() === key && typeof localPath === 'string' && localPath.trim()) return localPath
  }
  return undefined
}

export function listRemoteRepoOptions(input: {
  repos: ReadonlyArray<RepoSummary>
  accounts: ReadonlyArray<Pick<GitHubAccount, 'login' | 'avatarUrl' | 'enabled'>>
  repoLocalPaths?: Record<string, string>
  query?: string
}): RemoteRepoOption[] {
  const accounts = input.accounts.filter((account) => account.enabled !== false && account.login.trim())
  const accountByLogin = new Map(accounts.map((account) => [account.login.toLowerCase(), account]))
  const seen = new Set<string>()
  const out: RemoteRepoOption[] = []
  for (const repo of input.repos) {
    const parsed = parseRepoNameWithOwner(repo.nameWithOwner)
    if (!parsed) continue
    const key = parsed.nameWithOwner.toLowerCase()
    if (seen.has(key)) continue
    const login = repo.accountLogin?.trim() || parsed.owner
    const account = accountByLogin.get(login.toLowerCase()) ??
      accountByLogin.get(parsed.owner.toLowerCase())
    if (!account) continue
    seen.add(key)
    out.push({
      id: repo.id || key,
      ...parsed,
      accountLogin: account.login,
      avatarUrl: account.avatarUrl ?? '',
      isPrivate: repo.isPrivate === true,
      ...(repo.updatedAt ? { updatedAt: repo.updatedAt } : {}),
      localPath: localPathFor(parsed.nameWithOwner, input.repoLocalPaths)
    })
  }
  const query = input.query?.trim().toLowerCase() ?? ''
  const filtered = query
    ? out.filter((option) =>
        option.nameWithOwner.toLowerCase().includes(query) ||
        option.accountLogin.toLowerCase().includes(query))
    : out
  return filtered.sort((a, b) => {
    const localDiff = Number(Boolean(a.localPath)) - Number(Boolean(b.localPath))
    if (localDiff !== 0) return localDiff
    const updated = (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')
    return updated !== 0 ? updated : a.nameWithOwner.localeCompare(b.nameWithOwner)
  })
}

export function pendingRemoteFromOption(option: RemoteRepoOption): PendingRemoteRepo {
  return {
    owner: option.owner,
    repo: option.repo,
    name: option.repo,
    accountLogin: option.accountLogin,
    isPrivate: option.isPrivate
  }
}

export function pendingRemoteFromSlug(
  value: string,
  accounts: ReadonlyArray<Pick<GitHubAccount, 'login'>> = []
): PendingRemoteRepo | null {
  const parsed = parseRepoNameWithOwner(value)
  if (!parsed) return null
  const ownerAccount = accounts.find((account) =>
    account.login.trim().toLowerCase() === parsed.owner.toLowerCase())
  return {
    owner: parsed.owner,
    repo: parsed.repo,
    name: parsed.repo,
    ...(ownerAccount ? { accountLogin: ownerAccount.login } : {})
  }
}

export function remoteRepoKeys(repos: ReadonlyArray<Pick<WorkspaceRepoRef, 'github'>>): Set<string> {
  const keys = new Set<string>()
  for (const repo of repos) {
    if (!repo.github?.owner || !repo.github?.repo) continue
    keys.add(`${repo.github.owner}/${repo.github.repo}`.toLowerCase())
  }
  return keys
}

export function toRemoteWorkspaceRepoInput(remote: PendingRemoteRepo): AddWorkspaceRepoInput {
  const owner = remote.owner.trim()
  const repo = remote.repo.trim()
  return {
    name: remote.name?.trim() || repo,
    github: {
      owner,
      repo,
      ...(remote.remoteUrl ? { remoteUrl: remote.remoteUrl } : {}),
      ...(remote.accountLogin ? { accountLogin: remote.accountLogin } : {}),
      provider: 'github'
    }
  }
}
