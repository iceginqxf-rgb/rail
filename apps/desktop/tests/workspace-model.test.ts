import { describe, expect, it } from 'vitest'
import {
  addWorkspaceRepoEntry,
  aggregateWorkspaceGithubRepos,
  assignRepoAccounts,
  buildWorkspaceTree,
  duplicateWorkstreamNameError,
  filterPullRequestsByRepos,
  filterPullRequestsForWorkspace,
  isDuplicateWorkstreamName,
  isTemporaryWorkspacePathString,
  listAdoptableWorkstreams,
  markFoundWorkstreams,
  matchRepoAccount,
  normalizeWorkspace,
  normalizeWorkspaceRepo,
  removeWorkspaceRepoEntry,
  repoCountKind,
  sortWorkspaces,
  workspaceRepoAccountBindings,
  workspaceRepoNameWithOwner,
  workspaceReposByPath
} from '../src/shared/workspace-model'
import type { WorkspaceRepoRef } from '../src/shared/types'

const ROOT_A = '/Users/alice/work/rail'
const ROOT_B = '/Users/alice/work/atlas'
const ROOT_MISSING = '/Users/alice/work/missing'

function repo(overrides: Partial<WorkspaceRepoRef> = {}): WorkspaceRepoRef {
  return {
    id: 'rail',
    name: 'rail',
    path: '.',
    github: { owner: 'alice', repo: 'rail' },
    ...overrides
  }
}

describe('workspace-model tree grouping', () => {
  it('builds a two-level workspace → workstream tree without recovery or remote-board remnants', () => {
    const tree = buildWorkspaceTree({
      recoveries: [{ root: '/Users/alice/work/old', name: 'Old Recovery' }],
      projects: [{ id: 'p1', workspaceRoot: '/Users/alice/work/remote-board', title: 'Remote Board' }],
      workspaces: [
        {
          root: ROOT_A,
          name: 'Rail',
          icon: 'terminal',
          color: 'teal',
          repos: [repo(), repo({ id: 'docs', name: 'docs', path: 'docs', github: undefined })],
          workstreams: [
            {
              id: 'ws_default',
              name: 'Core',
              icon: 'rocket',
              color: 'forest',
              description: 'Main line',
              host: 'codex',
              active: true,
              totalTasks: 3,
              completedTasks: 1,
              incompleteTasks: 2,
              runningWorkers: 0,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-02T00:00:00.000Z'
            },
            {
              id: 'ws_second',
              name: 'Launch',
              icon: 'not-a-real-icon',
              color: 'not-a-color',
              host: null,
              active: false,
              totalTasks: 0,
              completedTasks: 0,
              incompleteTasks: 0,
              runningWorkers: 0,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z'
            }
          ],
          activeWorkstreamId: 'ws_default'
        },
        { root: ROOT_MISSING, name: 'Missing Folder', missing: true },
        { root: '/tmp/scratch', name: 'Temp Root' },
        { root: '/private/var/folders/aa/T/demo', name: 'Temp Fixture' },
        { root: '/Users/alice/work/legacy-remote', kind: 'board', name: 'Old Board' },
        { root: '/Users/alice/work/uninitialized', initialized: false, name: 'Never Opened' }
      ]
    })

    expect(tree.map((workspace) => workspace.root)).toEqual([ROOT_A, ROOT_MISSING])
    expect(tree.find((workspace) => workspace.root === ROOT_MISSING)?.missing).toBe(true)
    const rail = tree.find((workspace) => workspace.root === ROOT_A)!
    expect(rail.name).toBe('Rail')
    expect(rail.icon).toBe('terminal')
    expect(rail.color).toBe('teal')
    expect(rail.repos).toHaveLength(2)
    expect(rail.githubRepos).toEqual(['alice/rail'])
    expect(rail.workstreams.map((stream) => stream.name)).toEqual(['Core', 'Launch'])
    expect(rail.workstreams[0].description).toBe('Main line')
    expect(rail.workstreams[1].icon).toBe('project')
    expect(rail.workstreams[1].color).toBe('')
    expect(rail.activeWorkstreamId).toBe('ws_default')
  })

  it('normalizes legacy entries, defaults icons, and sorts missing rows last', () => {
    const legacy = normalizeWorkspace({
      root: '/Users/alice/legacy',
      title: 'Legacy Title',
      icon: 'mystery',
      color: 'mystery-color',
      workstreams: []
    })!
    expect(legacy.name).toBe('Legacy Title')
    expect(legacy.icon).toBe('cube')
    expect(legacy.color).toBe('')
    const sorted = sortWorkspaces([
      { ...legacy, root: ROOT_MISSING, name: 'Missing', missing: true },
      { ...legacy, root: ROOT_B, name: 'Zeta', missing: false },
      { ...legacy, root: ROOT_A, name: 'Alpha', missing: false }
    ])
    expect(sorted.map((workspace) => workspace.name)).toEqual(['Alpha', 'Zeta', 'Missing'])
  })

  it('only filters real temporary roots, not a nested folder named tmp', () => {
    expect(isTemporaryWorkspacePathString('/tmp/demo')).toBe(true)
    expect(isTemporaryWorkspacePathString('/private/var/folders/aa/T/demo')).toBe(true)
    expect(isTemporaryWorkspacePathString('/Users/alice/tmp/project')).toBe(false)
    expect(isTemporaryWorkspacePathString(ROOT_A)).toBe(false)
  })

  it('normalizes repos and ignores malformed entries', () => {
    expect(normalizeWorkspaceRepo(repo({ path: '  ' }))).toEqual({
      id: 'rail',
      name: 'rail',
      github: { owner: 'alice', repo: 'rail' }
    })
    expect(normalizeWorkspaceRepo({
      id: 'remote',
      name: 'remote',
      github: {
        owner: 'org-a',
        repo: 'api',
        accountLogin: 'alice',
        provider: 'github'
      }
    })).toEqual({
      id: 'remote',
      name: 'remote',
      github: {
        owner: 'org-a',
        repo: 'api',
        accountLogin: 'alice',
        provider: 'github'
      }
    })
    expect(normalizeWorkspaceRepo({ id: 'nowhere', name: 'nowhere' })).toBeNull()
    expect(normalizeWorkspaceRepo({ id: '', name: 'x', path: '.' })).toBeNull()
    expect(normalizeWorkspaceRepo({
      id: 'x',
      name: 'x',
      path: '.',
      github: { owner: ' ', repo: 'x' }
    })).toEqual({ id: 'x', name: 'x', path: '.' })
    expect(workspaceRepoNameWithOwner(repo())).toBe('alice/rail')
  })

  it('handles remote-only repos without fabricating a local checkout path', () => {
    const remoteOnly: WorkspaceRepoRef = {
      id: 'org-api',
      name: 'api',
      github: { owner: 'org', repo: 'api', accountLogin: 'alice', provider: 'github' }
    }
    const local: WorkspaceRepoRef = { id: 'local', name: 'local', path: 'packages/local' }
    const added = addWorkspaceRepoEntry([local], remoteOnly)
    expect(added.added).toBe(true)
    expect(added.repos).toHaveLength(2)
    expect(added.repos[1].path).toBeUndefined()
    expect(added.repos[1].github).toMatchObject({ owner: 'org', repo: 'api', accountLogin: 'alice', provider: 'github' })

    expect(removeWorkspaceRepoEntry(added.repos, 'org/api').repos.map((item) => item.id)).toEqual(['local'])
    expect(workspaceReposByPath(added.repos, '/workspace').map((item) => item.id)).toEqual(['local'])
  })
})

describe('one-step create and workstream validation helpers', () => {
  it('classifies zero, single, and multi repos', () => {
    expect(repoCountKind(0)).toBe('none')
    expect(repoCountKind(1)).toBe('single')
    expect(repoCountKind(3)).toBe('multi')
  })

  it('validates duplicate names case-insensitively', () => {
    const streams = [
      { id: 'ws_default', name: 'Core' },
      { id: 'ws_two', name: 'Launch' }
    ]
    expect(isDuplicateWorkstreamName(' core ', streams)).toBe(true)
    expect(isDuplicateWorkstreamName('CORE', streams, 'ws_default')).toBe(false)
    expect(isDuplicateWorkstreamName('', streams)).toBe(false)
    expect(duplicateWorkstreamNameError('', streams)).toMatch(/must not be empty/)
    expect(duplicateWorkstreamNameError('x'.repeat(121), streams)).toMatch(/120/)
    expect(duplicateWorkstreamNameError(' launch ', streams)).toMatch(/already exists/)
    expect(duplicateWorkstreamNameError('Beta', streams)).toBeNull()
  })

  it('lists only not-already-shown existing workstreams for adoption without duplicates', () => {
    const existing = [
      { id: 'ws_default', name: 'Core' },
      { id: 'ws_two', name: 'Launch' },
      { id: 'ws_two', name: 'Duplicate id' }
    ]
    expect(listAdoptableWorkstreams(existing, ['WS_DEFAULT']).map((item) => item.id))
      .toEqual(['ws_two'])
    expect(markFoundWorkstreams(existing, ['ws_default']).map((item) => [item.id, item.alreadyShown]))
      .toEqual([['ws_default', true], ['ws_two', false], ['ws_two', false]])
  })
})

describe('multi-repo PR aggregation and account matching', () => {
  it('aggregates unique valid GitHub repos from repo entries and string lists', () => {
    const repos = aggregateWorkspaceGithubRepos([
      {
        repos: [
          repo(),
          repo({ id: 'docs', name: 'docs', path: 'docs', github: { owner: 'alice', repo: 'docs' } }),
          repo({ id: 'local', name: 'local', path: 'local', github: undefined })
        ],
        githubRepos: ['alice/rail', 'org/shared', 'bad repo']
      },
      {
        repos: [],
        githubRepos: ['ALICE/docs', 'org/shared']
      }
    ])
    expect(repos).toEqual(['alice/rail', 'alice/docs', 'org/shared'])
  })

  it('matches owner logins first, then cached org repo access, and skips disabled creds', () => {
    const accounts = [
      { login: 'Alice', enabled: true },
      { login: 'bob', enabled: true },
      { login: 'disabled', enabled: false }
    ]
    expect(matchRepoAccount('alice/rail', accounts)).toBe('Alice')
    expect(matchRepoAccount('org/shared', accounts, { bob: ['org/shared'] })).toBe('bob')
    expect(matchRepoAccount('disabled/repo', accounts)).toBeNull()
    expect(matchRepoAccount('not-a-repo', accounts)).toBeNull()
  })

  it('assigns accounts to unique repos and drops unmatched repos', () => {
    const accounts = [{ login: 'alice', enabled: true }, { login: 'bob', enabled: true }]
    expect(assignRepoAccounts(
      ['alice/rail', 'ALICE/rail', 'org/shared', 'unknown/repo'],
      accounts,
      { bob: ['org/shared'] }
    )).toEqual([
      { repoNameWithOwner: 'alice/rail', accountLogin: 'alice' },
      { repoNameWithOwner: 'org/shared', accountLogin: 'bob' }
    ])
  })

  it('filters PRs by the scoped workspace repos and returns none for pure local', () => {
    const prs = [
      { id: '1', repoNameWithOwner: 'alice/rail', title: 'One' },
      { id: '2', repoNameWithOwner: 'alice/docs', title: 'Two' },
      { id: '3', repoNameWithOwner: 'org/shared', title: 'Three' }
    ]
    expect(filterPullRequestsByRepos(prs, ['ALICE/RAIL', 'org/shared']).map((pr) => pr.id))
      .toEqual(['1', '3'])
    expect(filterPullRequestsByRepos(prs, [])).toEqual([])
  })

  it('ignores disabled or removed workspace account bindings and keeps enabled account rows', () => {
    const repos = [repo({
      id: 'shared',
      name: 'shared',
      path: undefined,
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })]
    const prs = [
      { id: 'alice', repoNameWithOwner: 'org/shared', accountLogin: 'alice' },
      { id: 'bob', repoNameWithOwner: 'org/shared', accountLogin: 'bob' },
      { id: 'carol', repoNameWithOwner: 'org/shared', accountLogin: 'carol' }
    ]
    const disabledAlice = [
      { login: 'alice', enabled: false },
      { login: 'bob', enabled: true }
    ]

    expect(workspaceRepoAccountBindings(repos)).toEqual({ 'org/shared': 'alice' })
    expect(workspaceRepoAccountBindings(repos, disabledAlice)).toEqual({})
    expect(filterPullRequestsForWorkspace(prs, ['org/shared'], repos, disabledAlice).map((pr) => pr.id))
      .toEqual(['bob'])

    const removedAlice = [{ login: 'bob', enabled: true }, { login: 'carol', enabled: true }]
    expect(workspaceRepoAccountBindings(repos, removedAlice)).toEqual({})
    expect(filterPullRequestsForWorkspace(prs, ['org/shared'], repos, removedAlice).map((pr) => pr.id))
      .toEqual(['bob', 'carol'])

    const enabledAlice = [
      { login: 'alice', enabled: true },
      { login: 'bob', enabled: true }
    ]
    expect(workspaceRepoAccountBindings(repos, enabledAlice)).toEqual({ 'org/shared': 'alice' })
    expect(filterPullRequestsForWorkspace(prs, ['org/shared'], repos, enabledAlice).map((pr) => pr.id))
      .toEqual(['alice'])
  })

  it('shows fallback account PRs only when the linked account has no cached rows for that repo', () => {
    const repos = [repo({
      id: 'shared',
      name: 'shared',
      path: undefined,
      github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
    })]
    const bobRow = { id: 'bob', repoNameWithOwner: 'org/shared', accountLogin: 'bob' }
    const aliceRow = { id: 'alice', repoNameWithOwner: 'org/shared', accountLogin: 'alice' }
    const enabled = [
      { login: 'alice', enabled: true },
      { login: 'bob', enabled: true }
    ]

    expect(filterPullRequestsForWorkspace([bobRow], ['org/shared'], repos, enabled).map((pr) => pr.id))
      .toEqual(['bob'])
    expect(filterPullRequestsForWorkspace([bobRow, aliceRow], ['org/shared'], repos, enabled).map((pr) => pr.id))
      .toEqual(['alice'])

    const disabledBob = [
      { login: 'alice', enabled: true },
      { login: 'bob', enabled: false }
    ]
    expect(filterPullRequestsForWorkspace([bobRow], ['org/shared'], repos, disabledBob)).toEqual([])
  })
})

describe('properties multi-repo mutations', () => {
  it('adds and removes repo entries by id, path, or GitHub full name without duplicates', () => {
    const base = [repo()]
    const added = addWorkspaceRepoEntry(base, {
      id: 'docs',
      name: 'docs',
      path: 'docs',
      github: { owner: 'alice', repo: 'docs' }
    })
    expect(added.added).toBe(true)
    expect(added.repos.map((item) => item.id)).toEqual(['rail', 'docs'])

    expect(addWorkspaceRepoEntry(added.repos, {
      id: 'docs-copy',
      name: 'docs-copy',
      path: 'docs'
    }).added).toBe(false)
    expect(addWorkspaceRepoEntry(added.repos, {
      id: 'rail-copy',
      name: 'rail-copy',
      path: 'other',
      github: { owner: 'ALICE', repo: 'RAIL' }
    }).added).toBe(false)

    const removedBySlug = removeWorkspaceRepoEntry(added.repos, 'alice/docs')
    expect(removedBySlug.removed).toBe(true)
    expect(removedBySlug.repos.map((item) => item.id)).toEqual(['rail'])
    const removedById = removeWorkspaceRepoEntry(removedBySlug.repos, 'rail')
    expect(removedById.repos).toEqual([])
    expect(removeWorkspaceRepoEntry(added.repos, 'missing').removed).toBe(false)
  })

  it('keeps distinct remote owner/repo entries even when id, name, and path match', () => {
    const orgA = repo({
      id: 'api',
      name: 'api',
      path: 'api',
      github: { owner: 'org-a', repo: 'api' }
    })
    const orgB = repo({
      id: 'api',
      name: 'api',
      path: 'api',
      github: { owner: 'org-b', repo: 'api' }
    })
    const first = addWorkspaceRepoEntry([], orgA)
    expect(first.added).toBe(true)
    const second = addWorkspaceRepoEntry(first.repos, orgB)
    expect(second.added).toBe(true)
    expect(second.repos).toHaveLength(2)
    expect(second.repos.map((item) => item.id)).toEqual(['api', 'org-b-api'])
    expect(second.repos.map((item) => workspaceRepoNameWithOwner(item))).toEqual(['org-a/api', 'org-b/api'])
    expect(addWorkspaceRepoEntry(second.repos, {
      ...orgA,
      id: 'alias',
      path: 'other',
      github: { owner: 'ORG-A', repo: 'API' }
    }).added).toBe(false)
  })

  it('removes same-name repositories precisely without deleting the other repository', () => {
    const repos = [
      repo({
        id: 'repo-a',
        name: 'api',
        path: 'org-a/api',
        github: { owner: 'org-a', repo: 'api' }
      }),
      repo({
        id: 'repo-b',
        name: 'api',
        path: 'org-b/api',
        github: { owner: 'org-b', repo: 'api' }
      })
    ]

    const ambiguous = removeWorkspaceRepoEntry(repos, 'api')
    expect(ambiguous.removed).toBe(false)
    expect(ambiguous.repos.map((item) => item.id)).toEqual(['repo-a', 'repo-b'])

    const removedByName = removeWorkspaceRepoEntry(repos, 'org-a/api')
    expect(removedByName.removed).toBe(true)
    expect(removedByName.repos.map((item) => item.id)).toEqual(['repo-b'])

    const removedById = removeWorkspaceRepoEntry(repos, 'repo-b')
    expect(removedById.removed).toBe(true)
    expect(removedById.repos.map((item) => item.id)).toEqual(['repo-a'])

    const uniquePath = removeWorkspaceRepoEntry([
      repo({ id: 'repo-a', name: 'api', path: 'services/a' }),
      repo({ id: 'repo-b', name: 'api', path: 'services/b' })
    ], 'services/a')
    expect(uniquePath.removed).toBe(true)
    expect(uniquePath.repos.map((item) => item.id)).toEqual(['repo-b'])
  })

  it('resolves absolute paths for workspace repo entries', () => {
    const resolved = workspaceReposByPath([
      repo({ path: '.' }),
      repo({ id: 'docs', name: 'docs', path: 'packages/docs' }),
      repo({ id: 'ext', name: 'ext', path: '/Users/alice/external' })
    ], '/Users/alice/work/rail/')
    expect(resolved.map((item) => item.absolutePath)).toEqual([
      '/Users/alice/work/rail',
      '/Users/alice/work/rail/packages/docs',
      '/Users/alice/external'
    ])
  })
})
