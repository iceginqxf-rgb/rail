import { describe, expect, it } from 'vitest'
import {
  listRemoteRepoOptions,
  parseRepoNameWithOwner,
  pendingRemoteFromOption,
  remoteRepoKeys,
  toRemoteWorkspaceRepoInput
} from '../src/shared/remote-repos'

const accounts = [
  { login: 'alice', avatarUrl: 'https://avatars/alice', enabled: true },
  { login: 'bob', avatarUrl: 'https://avatars/bob', enabled: true },
  { login: 'disabled', avatarUrl: '', enabled: false }
]

const repos = [
  { id: '1', accountLogin: 'alice', nameWithOwner: 'org-a/api', isPrivate: true, updatedAt: '2026-01-03' },
  { id: '2', accountLogin: 'bob', nameWithOwner: 'org-b/web', isPrivate: false, updatedAt: '2026-01-02' },
  { id: '3', accountLogin: 'disabled', nameWithOwner: 'org-c/hidden', isPrivate: false },
  { id: '4', accountLogin: 'alice', nameWithOwner: 'invalid-slug', isPrivate: false }
]

describe('remote repo catalog helpers', () => {
  it('parses owner/repo slugs and GitHub URLs with optional .git suffix', () => {
    expect(parseRepoNameWithOwner('org-a/api')).toEqual({
      owner: 'org-a', repo: 'api', nameWithOwner: 'org-a/api'
    })
    expect(parseRepoNameWithOwner('https://github.com/org-a/api.git')).toEqual({
      owner: 'org-a', repo: 'api', nameWithOwner: 'org-a/api'
    })
    expect(parseRepoNameWithOwner('not a repo')).toBeNull()
    expect(parseRepoNameWithOwner('owner/repo/extra')).toBeNull()
  })

  it('lists repos only for enabled accounts, marks local paths, and filters by query', () => {
    const options = listRemoteRepoOptions({
      repos,
      accounts,
      repoLocalPaths: { 'ORG-A/API': '/work/api' }
    })
    expect(options.map((option) => option.nameWithOwner)).toEqual(['org-b/web', 'org-a/api'])
    const api = options.find((option) => option.nameWithOwner === 'org-a/api')!
    expect(api).toMatchObject({
      accountLogin: 'alice',
      avatarUrl: 'https://avatars/alice',
      isPrivate: true,
      localPath: '/work/api'
    })
    expect(listRemoteRepoOptions({ repos, accounts, query: 'bob' }).map((option) => option.nameWithOwner))
      .toEqual(['org-b/web'])
    expect(listRemoteRepoOptions({ repos, accounts, query: 'org-a' }).map((option) => option.nameWithOwner))
      .toEqual(['org-a/api'])
  })

  it('filters disabled-account cached rows without falling back to the repo owner account', () => {
    const options = listRemoteRepoOptions({
      accounts,
      repos: [
        { id: '5', accountLogin: 'disabled', nameWithOwner: 'alice/shared', isPrivate: false },
        { id: '6', accountLogin: '', nameWithOwner: 'alice/no-account', isPrivate: false },
        { id: '7', accountLogin: 'alice', nameWithOwner: 'alice/shared', isPrivate: false }
      ]
    })
    expect(options.map((option) => [option.accountLogin, option.nameWithOwner])).toEqual([
      ['alice', 'alice/shared']
    ])
  })

  it('keeps shared repositories for each enabled account and dedupes by owner/repo only at selection', () => {
    const sharedRepos = [
      { id: 'a', accountLogin: 'alice', nameWithOwner: 'org/shared', isPrivate: false },
      { id: 'd', accountLogin: 'disabled', nameWithOwner: 'org/shared', isPrivate: false },
      { id: 'b', accountLogin: 'bob', nameWithOwner: 'org/shared', isPrivate: true }
    ]
    const options = listRemoteRepoOptions({ accounts, repos: sharedRepos })
    expect(options.map((option) => [option.accountLogin, option.avatarUrl])).toEqual([
      ['alice', 'https://avatars/alice'],
      ['bob', 'https://avatars/bob']
    ])
    expect(listRemoteRepoOptions({ accounts, repos: sharedRepos, query: 'alice' })
      .map((option) => option.accountLogin)).toEqual(['alice'])
    expect(listRemoteRepoOptions({ accounts, repos: sharedRepos, query: 'bob' })
      .map((option) => option.accountLogin)).toEqual(['bob'])
    const alice = pendingRemoteFromOption(options[0])
    const bob = pendingRemoteFromOption(options[1])
    expect(alice).toMatchObject({ owner: 'org', repo: 'shared', accountLogin: 'alice' })
    expect(bob).toMatchObject({ owner: 'org', repo: 'shared', accountLogin: 'bob' })
    expect(remoteRepoKeys([
      { github: { owner: 'org', repo: 'shared', accountLogin: 'alice', provider: 'github' } },
      { github: { owner: 'Org', repo: 'Shared', accountLogin: 'bob', provider: 'github' } }
    ])).toEqual(new Set(['org/shared']))
  })

  it('builds remote-only workspace repo inputs without inventing a local path', () => {
    const option = listRemoteRepoOptions({ repos, accounts })
      .find((candidate) => candidate.nameWithOwner === 'org-a/api')!
    const pending = pendingRemoteFromOption(option)
    expect(pending).toMatchObject({ owner: 'org-a', repo: 'api', name: 'api', accountLogin: 'alice' })
    expect(toRemoteWorkspaceRepoInput(pending)).toEqual({
      name: 'api',
      github: {
        owner: 'org-a',
        repo: 'api',
        accountLogin: 'alice',
        provider: 'github'
      }
    })
    expect('path' in toRemoteWorkspaceRepoInput(pending)).toBe(false)

    expect(remoteRepoKeys([
      { github: { owner: 'Org-A', repo: 'API' } },
      { github: { owner: 'org', repo: 'rail' } }
    ])).toEqual(new Set(['org-a/api', 'org/rail']))
  })
})
