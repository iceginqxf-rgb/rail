import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { RailSyncEngine } from '../src/main/sync-engine'
import { FOCUS_SYNC_COOLDOWN_MS, MANUAL_REFRESH_COOLDOWN_MS, SAVING_REFRESH_INTERVAL_MS } from '../src/shared/sync-policy'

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
})
