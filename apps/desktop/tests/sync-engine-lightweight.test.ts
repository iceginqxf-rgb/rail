import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { RailSyncEngine } from '../src/main/sync-engine'
import {
  CATALOG_FOCUS_MIN_AGE_MS,
  CATALOG_SAVING_MIN_AGE_MS,
  FOCUS_SYNC_COOLDOWN_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  SAVING_REFRESH_INTERVAL_MS
} from '../src/shared/sync-policy'
import type { RailPullRequest } from '../src/shared/types'
import { filterPullRequestsForWorkspace } from '../src/shared/workspace-model'

vi.mock('../src/main/gh-auth', () => ({
  discoverGhAccounts: async () => [],
  getGhTokenForUser: async () => null
}))

interface FetchCall {
  token: string
  repo: string
}

describe('RailSyncEngine lightweight pull request sync', () => {
  let dir: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let nowMs: number
  let calls: FetchCall[]

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-sync-light-')))
    db = new RailDatabase(path.join(dir, 'rail.db'))
    await db.init()
    engine = new RailSyncEngine(db)
    nowMs = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
    calls = []
  })

  afterEach(() => {
    engine.stopBackgroundSync()
    db.close()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function addAccount(login: string, token: string): void {
    db.upsertAccount({ login, nodeId: `U_${login}`, source: 'pat', patToken: token, enabled: true })
  }

  function samplePullRequest(
    accountLogin: string,
    overrides: Partial<RailPullRequest> = {}
  ): RailPullRequest {
    return {
      id: `PR_${accountLogin}`,
      accountLogin,
      repoNameWithOwner: 'org/shared',
      number: accountLogin === 'alice' ? 1 : 2,
      title: `${accountLogin} PR`,
      body: '',
      url: `https://github.com/org/shared/pull/${accountLogin === 'alice' ? 1 : 2}`,
      state: 'OPEN',
      isDraft: true,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefName: 'feature',
      headRefOid: 'a'.repeat(40),
      baseRefName: 'main',
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      checksState: 'SUCCESS',
      authorLogin: accountLogin,
      authorAvatarUrl: '',
      createdAt: new Date(nowMs - 1000).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
      mergedAt: null,
      closingIssues: [],
      ...overrides
    }
  }

  function prResponse(
    repo: string,
    opts?: { remaining?: number; resetAtMs?: number; httpError?: string }
  ): Response {
    if (opts?.httpError) {
      return new Response(opts.httpError, { status: 403, headers: { 'content-type': 'text/plain' } })
    }
    const resetAt = opts?.resetAtMs ?? nowMs + 3_600_000
    const remaining = opts?.remaining ?? 4000
    return Response.json({
      data: {
        repository: {
          pullRequests: { nodes: [] }
        },
        rateLimit: {
          cost: 1,
          limit: 5000,
          remaining,
          resetAt: new Date(resetAt).toISOString()
        }
      }
    })
  }

  function stubFetch(handler: (call: FetchCall) => Response): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers as HeadersInit | undefined)
        const auth = headers.get('authorization') ?? ''
        const token = auth.replace(/^bearer\s+/i, '')
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          query?: string
          variables?: { owner?: string; name?: string }
        }
        if (!parsed.query?.includes('query RailPullRequests')) {
          return Response.json({ data: {} })
        }
        const repo = `${parsed.variables?.owner ?? ''}/${parsed.variables?.name ?? ''}`
        const call = { token, repo }
        calls.push(call)
        return handler(call)
      })
    )
  }

  it('falls back across enabled accounts for an org repository and remembers the working account', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    stubFetch((call) => {
      if (call.token === 'token-alice') {
        return Response.json({ errors: [{ message: 'Resource not accessible by integration' }] })
      }
      return prResponse(call.repo)
    })

    const first = await engine.syncPullRequests({ repos: ['org/shared'] })
    expect(first).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice', 'token-bob'])
    expect(engine.accountForRepo('org/shared')?.login).toBe('bob')
    expect(db.listAccounts().find((account) => account.login === 'alice')?.syncError ?? null).toBeNull()

    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    const second = await engine.syncPullRequests({ repos: ['org/shared'] })
    expect(second).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])

    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    const relaunched = new RailSyncEngine(db)
    const third = await relaunched.syncPullRequests({ repos: ['org/shared'] })
    expect(third).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])
    relaunched.stopBackgroundSync()
  })

  it('prefers workspace-linked accountLogin for shared repositories and falls back when unavailable', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const shared = (accountLogin: string) => [{
      id: 'R_shared',
      accountLogin,
      nameWithOwner: 'org/shared',
      isPrivate: false,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }]
    db.replaceAccountRepos('alice', shared('alice'))
    db.replaceAccountRepos('bob', shared('bob'))
    db.setSetting('syncRepoAccountCache', JSON.stringify({ 'org/shared': 'alice' }))
    let linked: Record<string, string> = { 'org/shared': 'bob' }
    let seenWorkspaceRoot: string | null | undefined
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared'],
      repoAccountLogins: (workspaceRoot) => {
        seenWorkspaceRoot = workspaceRoot
        return linked
      }
    })
    stubFetch((call) => prResponse(call.repo))

    expect(engine.accountForRepo('org/shared', dir)?.login).toBe('bob')
    expect(seenWorkspaceRoot).toBe(dir)
    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])

    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    linked = {}
    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])

    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    linked = { 'org/shared': 'carol' }
    expect(engine.accountForRepo('org/shared', dir)?.login).toBe('bob')
    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])

    db.setAccountEnabled('bob', false)
    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    linked = { 'org/shared': 'bob' }
    expect(engine.accountForRepo('org/shared', dir)?.login).toBe('alice')
    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice'])
  })

  it('keeps the successful fallback account PRs when the linked account sync fails', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const shared = (accountLogin: string) => [{
      id: `R_${accountLogin}`,
      accountLogin,
      nameWithOwner: 'org/shared',
      isPrivate: false,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }]
    db.replaceAccountRepos('alice', shared('alice'))
    db.replaceAccountRepos('bob', shared('bob'))
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared'],
      repoAccountLogins: () => ({ 'org/shared': 'alice' })
    })
    stubFetch((call) => {
      if (call.token === 'token-alice') {
        return Response.json({ errors: [{ message: 'Resource not accessible by integration' }] })
      }
      return Response.json({
        data: {
          repository: {
            pullRequests: {
              nodes: [{
                id: 'PR_bob',
                number: 2,
                title: 'Bob fallback PR',
                body: '',
                url: 'https://github.com/org/shared/pull/2',
                state: 'OPEN',
                isDraft: false,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
                headRefName: 'feature',
                headRefOid: 'a'.repeat(40),
                baseRefName: 'main',
                additions: 1,
                deletions: 0,
                changedFiles: 1,
                reviewDecision: null,
                createdAt: '2027-01-01T00:00:00Z',
                updatedAt: '2027-01-01T00:00:00Z',
                mergedAt: null,
                author: { login: 'dev', avatarUrl: '' },
                closingIssuesReferences: { nodes: [] },
                commits: { nodes: [] }
              }]
            }
          },
          rateLimit: {
            cost: 1,
            limit: 5000,
            remaining: 4000,
            resetAt: new Date(nowMs + 3_600_000).toISOString()
          }
        }
      })
    })

    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice', 'token-bob'])
    const snapshot = engine.getSnapshot()
    expect(snapshot.pullRequests.map((pr) => [pr.id, pr.accountLogin])).toEqual([['PR_bob', 'bob']])
    const workspace = {
      repos: [{
        id: 'org-shared',
        name: 'shared',
        path: '.',
        github: { owner: 'org', repo: 'shared', accountLogin: 'alice' }
      }]
    }
    expect(filterPullRequestsForWorkspace(
      snapshot.pullRequests,
      ['org/shared'],
      workspace,
      snapshot.accounts
    ).map((pr) => pr.id)).toEqual(['PR_bob'])
  })

  it('isolates PR cache and Issue lookup across workspaces linked to different accounts for one repository', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const shared = (accountLogin: string) => [{
      id: 'R_shared',
      accountLogin,
      nameWithOwner: 'org/shared',
      isPrivate: false,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }]
    db.replaceAccountRepos('alice', shared('alice'))
    db.replaceAccountRepos('bob', shared('bob'))
    const rootA = path.join(dir, 'workspace-a')
    const rootB = path.join(dir, 'workspace-b')
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared'],
      repoAccountLogins: (workspaceRoot) => workspaceRoot === rootB
        ? { 'org/shared': 'bob' }
        : { 'org/shared': 'alice' }
    })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers as HeadersInit | undefined)
      const auth = headers.get('authorization') ?? ''
      const token = auth.replace(/^bearer\s+/i, '')
      if (String(url).includes('/repos/')) {
        calls.push({ token, repo: 'org/shared#1' })
        return Response.json({
          number: 1,
          title: `issue-${token}`,
          state: 'open',
          html_url: 'https://github.com/org/shared/issues/1',
          node_id: 'I_1'
        })
      }
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        query?: string
        variables?: { owner?: string; name?: string }
      }
      if (!parsed.query?.includes('query RailPullRequests')) return Response.json({ data: {} })
      const repo = `${parsed.variables?.owner ?? ''}/${parsed.variables?.name ?? ''}`
      calls.push({ token, repo })
      const suffix = token.replace(/^token-/, '')
      return Response.json({
        data: {
          repository: {
            pullRequests: {
              nodes: [{
                id: `PR_${suffix}`,
                number: 1,
                title: `PR ${suffix}`,
                body: '',
                url: 'https://github.com/org/shared/pull/1',
                state: 'OPEN',
                isDraft: false,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
                headRefName: 'feature',
                headRefOid: 'a'.repeat(40),
                baseRefName: 'main',
                additions: 1,
                deletions: 0,
                changedFiles: 1,
                reviewDecision: null,
                createdAt: '2027-01-01T00:00:00Z',
                updatedAt: '2027-01-01T00:00:00Z',
                mergedAt: null,
                author: { login: 'dev', avatarUrl: '' },
                closingIssuesReferences: { nodes: [] },
                commits: { nodes: [] }
              }]
            }
          },
          rateLimit: {
            cost: 1,
            limit: 5000,
            remaining: 4000,
            resetAt: new Date(nowMs + 3_600_000).toISOString()
          }
        }
      })
    }))

    expect(await engine.syncPullRequests({ workspaceRoot: rootA })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice'])
    expect(db.listPullRequests().map((pr) => ({ id: pr.id, accountLogin: pr.accountLogin }))).toEqual([
      { id: 'PR_alice', accountLogin: 'alice' }
    ])

    calls = []
    expect(await engine.syncPullRequests({ workspaceRoot: rootB })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])
    expect(db.listPullRequests().map((pr) => ({ id: pr.id, accountLogin: pr.accountLogin })).sort((a, b) =>
      a.accountLogin.localeCompare(b.accountLogin)
    )).toEqual([
      { id: 'PR_alice', accountLogin: 'alice' },
      { id: 'PR_bob', accountLogin: 'bob' }
    ])

    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1_000
    expect(await engine.syncPullRequests({ workspaceRoot: rootA })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice'])
    expect(db.listPullRequests().map((pr) => ({ id: pr.id, accountLogin: pr.accountLogin })).sort((a, b) =>
      a.accountLogin.localeCompare(b.accountLogin)
    )).toEqual([
      { id: 'PR_alice', accountLogin: 'alice' },
      { id: 'PR_bob', accountLogin: 'bob' }
    ])

    calls = []
    expect(await engine.syncPullRequests({ workspaceRoot: rootA })).toEqual({ status: 'refreshed' })
    expect(calls).toEqual([])

    calls = []
    expect((await engine.lookupGitHubIssue('org', 'shared', 1, rootA)).title).toBe('issue-token-alice')
    expect((await engine.lookupGitHubIssue('org', 'shared', 1, rootB)).title).toBe('issue-token-bob')
    expect(calls.map((call) => call.token)).toEqual(['token-alice', 'token-bob'])
  })

  it('keeps concurrent out-of-order responses and focus refreshes isolated per account', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const shared = (accountLogin: string) => [{
      id: 'R_shared',
      accountLogin,
      nameWithOwner: 'org/shared',
      isPrivate: false,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }]
    db.replaceAccountRepos('alice', shared('alice'))
    db.replaceAccountRepos('bob', shared('bob'))
    const rootA = path.join(dir, 'workspace-a')
    const rootB = path.join(dir, 'workspace-b')
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared'],
      repoAccountLogins: (workspaceRoot) => workspaceRoot === rootB
        ? { 'org/shared': 'bob' }
        : { 'org/shared': 'alice' }
    })

    const resolvers = new Map<string, () => void>()
    let deferResponses = true
    const graphqlResponse = (suffix: string, title: string): Response => Response.json({
      data: {
        repository: {
          pullRequests: {
            nodes: [{
              id: `PR_${suffix}`,
              number: 1,
              title,
              body: '',
              url: 'https://github.com/org/shared/pull/1',
              state: 'OPEN',
              isDraft: false,
              mergeable: 'MERGEABLE',
              mergeStateStatus: 'CLEAN',
              headRefName: 'feature',
              headRefOid: 'a'.repeat(40),
              baseRefName: 'main',
              additions: 1,
              deletions: 0,
              changedFiles: 1,
              reviewDecision: null,
              createdAt: '2027-01-01T00:00:00Z',
              updatedAt: '2027-01-01T00:00:00Z',
              mergedAt: null,
              author: { login: 'dev', avatarUrl: '' },
              closingIssuesReferences: { nodes: [] },
              commits: { nodes: [] }
            }]
          }
        },
        rateLimit: {
          cost: 1,
          limit: 5000,
          remaining: 4000,
          resetAt: new Date(nowMs + 3_600_000).toISOString()
        }
      }
    })
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers as HeadersInit | undefined)
      const auth = headers.get('authorization') ?? ''
      const token = auth.replace(/^bearer\s+/i, '')
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { query?: string }
      if (!parsed.query?.includes('query RailPullRequests')) return Response.json({ data: {} })
      const suffix = token.replace(/^token-/, '')
      calls.push({ token, repo: 'org/shared' })
      if (!deferResponses) return graphqlResponse(suffix, `PR ${suffix} focus`)
      return await new Promise<Response>((resolve) => {
        resolvers.set(token, () => resolve(graphqlResponse(suffix, `PR ${suffix} concurrent`)))
      })
    }))

    const syncA = engine.syncPullRequests({ workspaceRoot: rootA })
    const syncB = engine.syncPullRequests({ workspaceRoot: rootB })
    await vi.waitFor(() => {
      expect([...resolvers.keys()].sort()).toEqual(['token-alice', 'token-bob'])
    })

    // Bob's response lands first even though Alice's request started first.
    resolvers.get('token-bob')!()
    expect(await syncB).toEqual({ status: 'refreshed' })
    expect(db.listPullRequests().map((pr) => [pr.id, pr.accountLogin])).toEqual([
      ['PR_bob', 'bob']
    ])
    resolvers.get('token-alice')!()
    expect(await syncA).toEqual({ status: 'refreshed' })
    expect(db.listPullRequests()
      .map((pr) => [pr.id, pr.accountLogin, pr.title])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ['PR_alice', 'alice', 'PR alice concurrent'],
      ['PR_bob', 'bob', 'PR bob concurrent']
    ])

    deferResponses = false
    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS + 1_000
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-alice'])
    expect(db.listPullRequests()
      .map((pr) => [pr.id, pr.accountLogin, pr.title])
      .sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      ['PR_alice', 'alice', 'PR alice focus'],
      ['PR_bob', 'bob', 'PR bob concurrent']
    ])
  })

  it('makes no request at all for a pure local workspace without GitHub repositories', async () => {
    addAccount('alice', 'token-alice')
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => [],
      workspaceGithubRepos: () => []
    })
    stubFetch((call) => prResponse(call.repo))

    expect(await engine.syncPullRequests({ workspaceRoot: dir })).toEqual({ status: 'refreshed' })
    expect(await engine.syncPullRequests({})).toEqual({ status: 'refreshed' })
    expect(await engine.refreshCurrentView('manual')).toEqual({ status: 'refreshed' })
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    engine.setWindowVisible(true)
    await Promise.resolve()
    expect(calls).toEqual([])
  })

  it('pauses automatic focus refreshes while the quota is critical', async () => {
    addAccount('alice', 'token-alice')
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared']
    })
    stubFetch((call) => prResponse(call.repo, { remaining: 300, resetAtMs: nowMs + 3_000_000 }))

    expect(await engine.syncPullRequests({ repos: ['org/shared'] })).toEqual({ status: 'refreshed' })
    expect(engine.getSnapshot().syncStatus.budgetTier).toBe('critical')
    expect(engine.getSnapshot().syncStatus.accountSync[0].budgetTier).toBe('critical')

    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS + 60_000
    expect(await engine.refreshCurrentView('focus')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])

    engine.setWindowVisible(false)
    engine.setWindowVisible(true)
    await Promise.resolve()
    expect(calls).toEqual([])

    // A relaunch keeps using what it has while the persisted quota is still critical.
    const relaunched = new RailSyncEngine(db, () => 'dark', {
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared']
    })
    calls = []
    nowMs += 60_000
    expect(await relaunched.refreshCurrentView('startup')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])
    relaunched.stopBackgroundSync()
  })

  it('slows automatic focus down to the saving interval below half of the quota', async () => {
    addAccount('alice', 'token-alice')
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared']
    })
    stubFetch((call) => prResponse(call.repo, { remaining: 2000, resetAtMs: nowMs + 3_600_000 }))

    expect(await engine.syncPullRequests({ repos: ['org/shared'] })).toEqual({ status: 'refreshed' })
    expect(engine.getSnapshot().syncStatus.budgetTier).toBe('saving')

    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS
    expect(await engine.refreshCurrentView('focus')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])

    nowMs += SAVING_REFRESH_INTERVAL_MS
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    expect(calls).toHaveLength(1)
  })

  it('refreshes every repository for one account in an automatic batch before applying cooldown', async () => {
    addAccount('alice', 'token-alice')
    const repos = ['org/a', 'org/b', 'org/c']
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => repos,
      workspaceGithubRepos: () => repos
    })
    stubFetch((call) => prResponse(call.repo))

    expect(await engine.refreshCurrentView('startup')).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.repo)).toEqual(repos)

    calls = []
    expect(await engine.refreshCurrentView('focus')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])

    nowMs += FOCUS_SYNC_COOLDOWN_MS + 1_000
    calls = []
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.repo)).toEqual(repos)
  })

  it('stops the rest of an automatic batch once quota turns critical mid-batch', async () => {
    addAccount('alice', 'token-alice')
    const repos = ['org/a', 'org/b', 'org/c']
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => repos,
      workspaceGithubRepos: () => repos
    })
    stubFetch((call) => prResponse(call.repo, { remaining: 300, resetAtMs: nowMs + 3_600_000 }))

    expect(await engine.refreshCurrentView('startup')).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.repo)).toEqual(['org/a'])
    expect(engine.getSnapshot().syncStatus.budgetTier).toBe('critical')
  })

  it('reports partial repository failure instead of claiming a full refresh', async () => {
    addAccount('alice', 'token-alice')
    stubFetch((call) => {
      if (call.repo === 'org/fail') return prResponse(call.repo, { httpError: 'Resource not accessible by integration' })
      return prResponse(call.repo)
    })

    const result = await engine.syncPullRequests({ repos: ['org/ok', 'org/fail'] })
    expect(result.status).toBe('error')
    expect(result.failedRepos).toEqual(['org/fail'])
    expect(calls.map((call) => call.repo)).toEqual(['org/ok', 'org/fail'])
  })

  it('uses rate-limit reset seconds directly, persists the pause, and blocks reads while paused', async () => {
    addAccount('alice', 'token-alice')
    const resetEpochSec = Math.floor(nowMs / 1000) + 3600
    let fetchCalls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      fetchCalls += 1
      return new Response('Forbidden', {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(resetEpochSec)
        }
      })
    }))

    const result = await engine.syncPullRequests({ repos: ['org/shared'] })
    const expectedUntil = resetEpochSec * 1000 + 2000
    expect(result).toEqual({ status: 'rate_limited', retryAt: expectedUntil })
    expect(expectedUntil).toBeGreaterThan(nowMs + 3_500_000)
    expect(fetchCalls).toBe(1)
    expect(db.listPausedAccounts()).toEqual([{ login: 'alice', until: expectedUntil }])
    expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([{ login: 'alice', retryAt: expectedUntil }])

    const relaunched = new RailSyncEngine(db)
    expect(relaunched.getSnapshot().syncStatus.rateLimits).toEqual([{ login: 'alice', retryAt: expectedUntil }])
    expect(await relaunched.syncPullRequests({ repos: ['org/shared'] })).toEqual({
      status: 'rate_limited',
      retryAt: expectedUntil
    })
    await expect(relaunched.lookupGitHubIssue('org', 'shared', 1)).rejects.toThrow(/rate limit/i)
    expect(await relaunched.loadIssueComments('alice', 'ISSUE_1')).toMatchObject({
      result: { status: 'rate_limited', retryAt: expectedUntil }
    })
    expect(fetchCalls).toBe(1)
    relaunched.stopBackgroundSync()
  })

  it('does not refresh pull requests after a merge hits rate limit and persists the account pause', async () => {
    addAccount('alice', 'token-alice')
    const headOid = 'a'.repeat(40)
    const pr: RailPullRequest = {
      id: 'PR_1',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      number: 1,
      title: 'Rate limited merge',
      body: '',
      url: 'https://github.com/org/shared/pull/1',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      headRefName: 'feature',
      headRefOid: headOid,
      baseRefName: 'main',
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      reviewDecision: null,
      checksState: 'SUCCESS',
      authorLogin: 'alice',
      authorAvatarUrl: '',
      createdAt: new Date(nowMs - 1000).toISOString(),
      updatedAt: new Date(nowMs).toISOString(),
      mergedAt: null,
      closingIssues: []
    }
    db.upsertPullRequest(pr)
    const resetEpochSec = Math.floor(nowMs / 1000) + 1800
    let fetchCalls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      fetchCalls += 1
      return new Response('Forbidden', {
        status: 403,
        headers: {
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': String(resetEpochSec)
        }
      })
    }))

    await expect(engine.mergePullRequest({
      accountLogin: 'alice',
      pullRequestId: 'PR_1',
      mergeMethod: 'SQUASH',
      expectedHeadOid: headOid
    })).rejects.toThrow()
    const expectedUntil = resetEpochSec * 1000 + 2000
    expect(fetchCalls).toBe(1)
    expect(db.listPausedAccounts()).toEqual([{ login: 'alice', until: expectedUntil }])
    expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([{ login: 'alice', retryAt: expectedUntil }])
    expect(db.listPullRequests().find((item) => item.id === 'PR_1')?.state).toBe('OPEN')

    await expect(engine.markPullRequestReady({
      accountLogin: 'alice',
      pullRequestId: 'PR_1'
    })).rejects.toThrow(/rate limit/i)
    expect(fetchCalls).toBe(1)
  })

  it('rejects merge and ready writes for disabled or removed accounts without calling GitHub', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const alicePr = samplePullRequest('alice')
    const bobPr = samplePullRequest('bob')
    db.upsertPullRequest(alicePr)
    db.upsertPullRequest(bobPr)
    db.setAccountEnabled('alice', false)
    const fetchMock = vi.fn(async () => {
      throw new Error('unexpected GitHub request')
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(engine.mergePullRequest({
      accountLogin: 'alice',
      pullRequestId: alicePr.id,
      mergeMethod: 'SQUASH',
      expectedHeadOid: alicePr.headRefOid ?? 'a'.repeat(40)
    })).rejects.toThrow(/disabled/i)
    await expect(engine.markPullRequestReady({
      accountLogin: 'alice',
      pullRequestId: alicePr.id
    })).rejects.toThrow(/disabled/i)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.listPullRequests().find((pr) => pr.id === alicePr.id)).toMatchObject({
      state: 'OPEN',
      isDraft: true
    })

    db.removeAccount('bob')
    await expect(engine.mergePullRequest({
      accountLogin: 'bob',
      pullRequestId: bobPr.id,
      mergeMethod: 'MERGE',
      expectedHeadOid: bobPr.headRefOid ?? 'a'.repeat(40)
    })).rejects.toThrow(/not connected|removed/i)
    await expect(engine.markPullRequestReady({
      accountLogin: 'bob',
      pullRequestId: bobPr.id
    })).rejects.toThrow(/not connected|removed/i)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(db.listPullRequests().find((pr) => pr.id === bobPr.id)).toMatchObject({
      state: 'OPEN',
      isDraft: true
    })
  })

  it('ignores a disabled workspace binding, hides disabled PR rows, and syncs with an enabled account', async () => {
    addAccount('alice', 'token-alice')
    addAccount('bob', 'token-bob')
    const shared = (accountLogin: string) => [{
      id: `R_${accountLogin}`,
      accountLogin,
      nameWithOwner: 'org/shared',
      isPrivate: false,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }]
    db.replaceAccountRepos('alice', shared('alice'))
    db.replaceAccountRepos('bob', shared('bob'))
    db.replaceRepoPullRequests('alice', 'org/shared', [samplePullRequest('alice')])
    db.replaceRepoPullRequests('bob', 'org/shared', [samplePullRequest('bob')])
    engine.setWorkspaceReposProvider({
      allGithubRepos: () => ['org/shared'],
      workspaceGithubRepos: () => ['org/shared'],
      repoAccountLogins: () => ({ 'org/shared': 'alice' })
    })
    db.setAccountEnabled('alice', false)

    expect(engine.getSnapshot().pullRequests.map((pr) => pr.accountLogin)).toEqual(['bob'])
    expect(engine.accountForRepo('org/shared')?.login).toBe('bob')
    stubFetch((call) => prResponse(call.repo))
    expect(await engine.syncPullRequests({ repos: ['org/shared'] })).toEqual({ status: 'refreshed' })
    expect(calls.map((call) => call.token)).toEqual(['token-bob'])
  })

  function stubCatalogFetch(): string[] {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { query?: string }
      const query = parsed.query ?? ''
      requests.push(query)
      if (!query.includes('query RailRepos')) return Response.json({ data: {} })
      return Response.json({
        data: {
          viewer: {
            repositories: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [{
                id: 'R_1',
                nameWithOwner: 'org/api',
                isPrivate: false,
                updatedAt: new Date(nowMs).toISOString()
              }]
            }
          }
        }
      })
    }))
    return requests
  }

  it('does not scan account repositories automatically while quota is critical or the account is paused', async () => {
    addAccount('alice', 'token-alice')
    db.setSetting('apiQuotaCache', JSON.stringify({
      alice: { limit: 5000, remaining: 300, resetAt: nowMs + 3_600_000 }
    }))
    const critical = new RailSyncEngine(db)
    const criticalRequests = stubCatalogFetch()
    await critical.scanConfiguredAccounts()
    await critical.initAccounts()
    expect(criticalRequests).toEqual([])

    await critical.refreshAccountRepos('alice')
    expect(criticalRequests).toHaveLength(1)
    critical.stopBackgroundSync()

    db.setSetting('apiQuotaCache', JSON.stringify({}))
    db.setAccountPausedUntil('alice', nowMs + 3_600_000)
    const paused = new RailSyncEngine(db)
    const pausedRequests = stubCatalogFetch()
    await paused.scanConfiguredAccounts()
    expect(pausedRequests).toEqual([])
    paused.stopBackgroundSync()
  })

  it('honors catalog cooldown for automatic scans while manual refresh still forces', async () => {
    addAccount('alice', 'token-alice')
    db.setAccountSyncState(
      'alice',
      new Date(nowMs - CATALOG_FOCUS_MIN_AGE_MS + 1_000).toISOString(),
      null
    )
    const fresh = new RailSyncEngine(db)
    const requests = stubCatalogFetch()
    await fresh.scanConfiguredAccounts()
    expect(requests).toEqual([])

    await fresh.refreshAccountRepos('alice')
    expect(requests).toHaveLength(1)
    await fresh.scanConfiguredAccounts()
    expect(requests).toHaveLength(1)

    nowMs += CATALOG_FOCUS_MIN_AGE_MS + 1_000
    await fresh.scanConfiguredAccounts()
    expect(requests).toHaveLength(2)
    fresh.stopBackgroundSync()

    db.setSetting('apiQuotaCache', JSON.stringify({
      alice: { limit: 5000, remaining: 2000, resetAt: nowMs + 3_600_000 }
    }))
    const saving = new RailSyncEngine(db)
    const savingRequests = stubCatalogFetch()
    await saving.scanConfiguredAccounts()
    expect(savingRequests).toEqual([])

    nowMs += 10 * 60_000
    await saving.scanConfiguredAccounts()
    expect(savingRequests).toEqual([])

    nowMs += CATALOG_SAVING_MIN_AGE_MS
    await saving.scanConfiguredAccounts()
    expect(savingRequests).toHaveLength(1)
    saving.stopBackgroundSync()
  })
})
