import { describe, expect, it } from 'vitest'
import {
  listRemoteRepoOptions,
  parseRepoNameWithOwner,
  pendingRemoteFromOption,
  pendingRemoteFromSlug,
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

    const manual = pendingRemoteFromSlug('https://github.com/acme/rail.git', accounts)
    expect(manual).toEqual({ owner: 'acme', repo: 'rail', name: 'rail' })
    expect(pendingRemoteFromSlug('bad', accounts)).toBeNull()
    expect(remoteRepoKeys([
      { github: { owner: 'Org-A', repo: 'API' } },
      { github: { owner: 'org', repo: 'rail' } }
    ])).toEqual(new Set(['org-a/api', 'org/rail']))
  })
})
