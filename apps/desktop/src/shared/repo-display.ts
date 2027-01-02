import type { GitHubAccount, WorkspaceRepoRef } from './types'
import { matchRepoAccount } from './workspace-model'

export interface WorkspaceRepoDisplay {
  id: string
  name: string
  fullName: string | null
  path: string | null
  login: string | null
  avatarUrl: string
  githubUrl: string | null
  isGitHub: boolean
}

function accountForLogin(
  accounts: ReadonlyArray<GitHubAccount> | null | undefined,
  login: string | null
): GitHubAccount | null {
  if (!login || !accounts) return null
  const needle = login.trim().toLowerCase()
  return accounts.find((account) => account.login.trim().toLowerCase() === needle) ?? null
}

export function buildWorkspaceRepoDisplays(
  repos: ReadonlyArray<WorkspaceRepoRef> | null | undefined,
  accounts?: ReadonlyArray<GitHubAccount> | null
): WorkspaceRepoDisplay[] {
  const list = repos ?? []
  const knownAccounts = accounts ?? []
  return list.map((repo) => {
    const github = repo.github
    if (!github) {
      return {
        id: repo.id,
        name: repo.name,
        fullName: null,
        path: repo.path ?? null,
        login: null,
        avatarUrl: '',
        githubUrl: null,
        isGitHub: false
      }
    }
    const fullName = `${github.owner}/${github.repo}`
    const login =
      github.accountLogin?.trim() ||
      matchRepoAccount(fullName, knownAccounts) ||
      github.owner?.trim() ||
      null
    const account = accountForLogin(knownAccounts, login)
    return {
      id: repo.id,
      name: repo.name || github.repo || fullName,
      fullName,
      path: repo.path ?? null,
      login,
      avatarUrl: account?.avatarUrl ?? '',
      githubUrl: `https://github.com/${fullName}`,
      isGitHub: true
    }
  })
}

export function resolveLeadAccount(
  repos: ReadonlyArray<WorkspaceRepoRef> | null | undefined,
  accounts?: ReadonlyArray<GitHubAccount> | null
): { login: string; avatarUrl: string } | null {
  const knownAccounts = accounts ?? []
  if (knownAccounts.length === 0) return null
  for (const display of buildWorkspaceRepoDisplays(repos, knownAccounts)) {
    if (!display.login) continue
    const account = accountForLogin(knownAccounts, display.login)
    if (account) return { login: account.login, avatarUrl: account.avatarUrl }
  }
  const enabled = knownAccounts.find((account) => account.enabled !== false)
  const fallback = enabled ?? knownAccounts[0]
  return fallback ? { login: fallback.login, avatarUrl: fallback.avatarUrl } : null
}
