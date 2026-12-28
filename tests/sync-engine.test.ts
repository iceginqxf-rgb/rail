import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { fetchProjectItems } from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'
import {
  FOCUS_SYNC_COOLDOWN_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  OVERVIEW_SYNC_COOLDOWN_MS,
  PROJECT_SELECT_COOLDOWN_MS
} from '../src/shared/sync-policy'
import type { RailPullRequest } from '../src/shared/types'

interface GraphQLCall {
  kind: 'viewer' | 'projects' | 'repos' | 'items' | 'prs' | 'other'
  projectId?: string
  repoName?: string
}

function makeRemoteProject(id: string, number: number, updatedAt: string, closed = false) {
  return {
    id,
    number,
    title: `Project ${id}`,
    shortDescription: '',
    url: `https://github.com/users/alice/projects/${number}`,
    closed,
    updatedAt,
    fields: {
      nodes: [
        {
          id: `FLD_STATUS_${id}`,
          name: 'Status',
          dataType: 'SINGLE_SELECT',
          options: [
            { id: `OPT_TODO_${id}`, name: 'Todo', color: 'GRAY', description: '' },
            { id: `OPT_PROG_${id}`, name: 'In Progress', color: 'YELLOW', description: '' }
          ]
        }
      ]
    }
  }
}

function makeRemoteItem(
  projectId: string,
  issueNumber: number,
  title: string,
  opts?: { repo?: string; statusName?: string }
) {
  const repo = opts?.repo ?? 'alice/demo'
  return {
    id: `PVTI_${projectId}_${issueNumber}`,
    updatedAt: '2026-12-08T01:00:00Z',
    status: opts?.statusName
      ? { optionId: `OPT_${opts.statusName}`, name: opts.statusName }
      : null,
    priority: null as { optionId: string; name: string } | null,
    content: {
      __typename: 'Issue',
      id: `I_${projectId}_${issueNumber}`,
      number: issueNumber,
      title,
      body: '',
      url: `https://github.com/${repo}/issues/${issueNumber}`,
      state: 'OPEN',
      stateReason: null,
      updatedAt: '2026-12-08T01:00:00Z',
      author: { login: 'alice' },
      repository: { id: `R_${repo}`, nameWithOwner: repo },
      parent: null,
      subIssuesSummary: { total: 0, completed: 0 },
      comments: { totalCount: 0, nodes: [] },
      closedByPullRequestsReferences: { nodes: [] },
      labels: { nodes: [] },
      assignees: { nodes: [] }
    }
  }
}

function makePullRequest(): RailPullRequest {
  return {
    id: 'PR_1', number: 9, title: 'Fix', body: '', url: '', state: 'OPEN', isDraft: false,
    mergeable: 'MERGEABLE', mergeStateStatus: null, headRefName: 'fix', headRefOid: null, baseRefName: 'main',
    additions: 0, deletions: 0, changedFiles: 0, reviewDecision: null, checksState: null,
    authorLogin: 'alice', authorAvatarUrl: '', mergedAt: null, accountLogin: 'alice',
    repoNameWithOwner: 'alice/demo', createdAt: '', updatedAt: '', closingIssues: [], agentSessions: []
  }
}

describe('RailSyncEngine unified on-demand sync', () => {
  let tmpDir: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let nowMs: number
  let calls: GraphQLCall[]
  let remoteProjects: ReturnType<typeof makeRemoteProject>[]
  let remoteRepos: Array<{ id: string; nameWithOwner: string; isPrivate: boolean; updatedAt: string }>
  let remoteItemsByProject: Record<string, ReturnType<typeof makeRemoteItem>[]>
  let remotePrsByRepo: Record<string, unknown[]>
  let nextItemsErrorByProject: Record<string, { status: number; body: string; headers?: Record<string, string> } | null>

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'rail-sync-engine-'))
    db = new RailDatabase(join(tmpDir, 'rail.db'))
    await db.init()

    db.upsertAccount({
      login: 'alice',
      nodeId: 'U_alice',
      avatarUrl: 'https://example.com/a.png',
      source: 'pat',
      patToken: 'pat_test_token',
      enabled: true
    })

    nowMs = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs)

    calls = []
    remoteProjects = [
      makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
      makeRemoteProject('PVT_B', 2, '2026-12-08T00:00:00Z'),
      makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
    ]
    remoteRepos = [
      { id: 'R_1', nameWithOwner: 'alice/demo', isPrivate: false, updatedAt: '2026-12-08T00:00:00Z' },
      { id: 'R_2', nameWithOwner: 'alice/dormant', isPrivate: false, updatedAt: '2026-11-01T00:00:00Z' }
    ]
    remoteItemsByProject = {
      PVT_A: [makeRemoteItem('PVT_A', 1, 'Alpha task', { repo: 'alice/demo', statusName: 'In Progress' })],
      PVT_B: [makeRemoteItem('PVT_B', 1, 'Beta task', { repo: 'alice/demo' })],
      PVT_C: [makeRemoteItem('PVT_C', 1, 'Gamma task', { repo: 'alice/dormant' })]
    }
    remotePrsByRepo = {
      'alice/demo': [],
      'alice/dormant': []
    }
    nextItemsErrorByProject = {}

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          query?: string
          variables?: Record<string, unknown>
        }
        const query = parsed.query ?? ''

        if (query.includes('projectsV2(first: 50')) {
          calls.push({ kind: 'projects' })
          return new Response(
            JSON.stringify({ data: { viewer: { projectsV2: { nodes: remoteProjects } } } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        if (query.includes('repositories(first: 100')) {
          calls.push({ kind: 'repos' })
          return new Response(
            JSON.stringify({ data: { viewer: { repositories: { nodes: remoteRepos } } } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        if (query.includes('pullRequests(first: 30')) {
          const repoName = `${String(parsed.variables?.owner ?? '')}/${String(parsed.variables?.name ?? '')}`
          calls.push({ kind: 'prs', repoName })
          return new Response(
            JSON.stringify({
              data: { repository: { pullRequests: { nodes: remotePrsByRepo[repoName.toLowerCase()] ?? [] } } }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        if (query.includes('node(id: $projectId)')) {
          const projectId = String(parsed.variables?.projectId ?? '')
          calls.push({ kind: 'items', projectId })
          const errSpec = nextItemsErrorByProject[projectId]
          if (errSpec) {
            nextItemsErrorByProject[projectId] = null
            return new Response(errSpec.body, {
              status: errSpec.status,
              headers: { 'content-type': 'application/json', ...(errSpec.headers ?? {}) }
            })
          }
          const nodes = remoteItemsByProject[projectId] ?? []
          return new Response(
            JSON.stringify({
              data: {
                node: {
                  items: {
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes
                  }
                }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        calls.push({ kind: 'other' })
        return new Response(JSON.stringify({ data: {} }), { status: 200 })
      })
    )

    engine = new RailSyncEngine(db, () => 'dark')
  })

  afterEach(() => {
    engine.stopBackgroundSync()
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('single project: deduplicates concurrent refreshes, enforces 10s manual cooldown, and respects focus cooldown', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    // Immediate manual refresh within 10s foolproof cooldown makes zero requests
    calls = []
    const blocked = await engine.refreshCurrentView('manual')
    expect(blocked.status).toBe('cooldown')
    expect(blocked.cooldownRemainingSec).toBe(10)
    expect(calls).toEqual([])

    // Advance past 10s cooldown: concurrent manual calls share one single-flight request
    nowMs += MANUAL_REFRESH_COOLDOWN_MS
    const [r1, r2] = await Promise.all([
      engine.refreshCurrentView('manual'),
      engine.refreshCurrentView('manual')
    ])
    expect(r1).toEqual({ status: 'refreshed' })
    expect(r2).toEqual({ status: 'refreshed' })
    expect(calls.filter((c) => c.kind === 'items')).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
    expect(calls.filter((c) => c.kind === 'prs')).toEqual([{ kind: 'prs', repoName: 'alice/demo' }])

    // Window focus within 30s makes zero requests; after 30s refreshes only PVT_A
    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS - 1_000
    expect(await engine.refreshCurrentView('focus')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])

    nowMs += 1_000
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
  })

  it('allows immediate manual retry when the previous refresh failed (does not set cooldown on error)', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    nowMs += MANUAL_REFRESH_COOLDOWN_MS
    nextItemsErrorByProject.PVT_A = { status: 500, body: 'Server hiccup' }
    const failed = await engine.refreshCurrentView('manual')
    expect(failed.status).toBe('error')

    // Immediate retry within 100ms is allowed because error did not record success cooldown
    nowMs += 100
    calls = []
    const retried = await engine.refreshCurrentView('manual')
    expect(retried.status).toBe('refreshed')
    expect(calls.some((c) => c.kind === 'items' && c.projectId === 'PVT_A')).toBe(true)
  })

  it('project switch triggers on-demand refresh with per-project cooldown', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    remoteItemsByProject.PVT_B = [makeRemoteItem('PVT_B', 2, 'Fresh inactive item')]
    calls = []
    nowMs += PROJECT_SELECT_COOLDOWN_MS + 500

    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_B' }, { triggerImmediateSync: true })
    await vi.waitFor(() => {
      expect(db.listIssues().some((i) => i.title === 'Fresh inactive item')).toBe(true)
    })
    expect(calls.filter((c) => c.kind === 'items')).toEqual([{ kind: 'items', projectId: 'PVT_B' }])

    // Rapid switch back to PVT_B within cooldown makes zero requests
    calls = []
    nowMs += 500
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_B' }, { triggerImmediateSync: true })
    await Promise.resolve()
    expect(calls).toEqual([])
  })

  it('overview probe fetches only changed projects on nav switch, and includes in-progress + repos on manual refresh', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    // Only PVT_B changed updatedAt remotely; PVT_A is In Progress (unchanged updatedAt); PVT_C is unchanged
    remoteProjects = [
      makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
      makeRemoteProject('PVT_B', 2, '2026-12-08T02:00:00Z'),
      makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
    ]
    remoteItemsByProject.PVT_B = [makeRemoteItem('PVT_B', 9, 'Changed externally')]

    calls = []
    nowMs += OVERVIEW_SYNC_COOLDOWN_MS
    engine.setActiveContext({ activeNav: 'all_active', projectId: 'PVT_A' }, { triggerImmediateSync: true })
    await vi.waitFor(() => {
      expect(db.listIssues().some((i) => i.title === 'Changed externally')).toBe(true)
    })
    expect(calls).toEqual([
      { kind: 'projects' },
      { kind: 'items', projectId: 'PVT_B' }
    ])

    // Manual refresh after 10s cooldown also refreshes repos & In Progress PVT_A, while still skipping dormant PVT_C
    calls = []
    nowMs += MANUAL_REFRESH_COOLDOWN_MS
    expect(await engine.refreshCurrentView('manual')).toEqual({ status: 'refreshed' })
    expect(calls).toEqual([
      { kind: 'projects' },
      { kind: 'repos' },
      { kind: 'items', projectId: 'PVT_A' }
    ])
  })

  it('pull_requests view runs 1 repo probe and refreshes only changed, unsynced, or open-PR repos', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()
    // Seed cached PR state for both repos so neither is "never synced"
    db.replaceRepoPullRequests('alice', 'alice/demo', [])
    db.replaceRepoPullRequests('alice', 'alice/dormant', [])

    // Only alice/demo updatedAt changed; alice/dormant is unchanged with 0 open PRs
    remoteRepos = [
      { id: 'R_1', nameWithOwner: 'alice/demo', isPrivate: false, updatedAt: '2026-12-09T05:00:00Z' },
      { id: 'R_2', nameWithOwner: 'alice/dormant', isPrivate: false, updatedAt: '2026-11-01T00:00:00Z' }
    ]

    calls = []
    nowMs += OVERVIEW_SYNC_COOLDOWN_MS
    engine.setActiveContext({ activeNav: 'pull_requests', projectId: 'PVT_A' }, { triggerImmediateSync: true })
    await vi.waitFor(() => {
      expect(calls).toEqual([
        { kind: 'repos' },
        { kind: 'prs', repoName: 'alice/demo' }
      ])
    })

    // Foolproof 10s cooldown blocks rapid manual refresh in PR view
    calls = []
    expect(await engine.refreshCurrentView('manual')).toMatchObject({ status: 'cooldown' })
    expect(calls).toEqual([])
  })

  it('honors GitHub Retry-After / x-ratelimit-reset (>15m) across triggers and manual refresh', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    const resetEpochSec = Math.floor(nowMs / 1000) + 2400 // 40 minutes
    nextItemsErrorByProject.PVT_A = {
      status: 403,
      body: 'API rate limit already exceeded',
      headers: { 'x-ratelimit-reset': String(resetEpochSec), 'retry-after': '1800' }
    }

    nowMs += MANUAL_REFRESH_COOLDOWN_MS
    const res = await engine.refreshCurrentView('manual')
    expect(res.status).toBe('rate_limited')
    expect(res.retryAt).toBe(resetEpochSec * 1000 + 2_000)
    expect(db.listAccounts()[0].syncError).toContain('rate limit')

    // Even manual refresh within the 40-minute wait MUST NOT clear or bypass the deadline
    calls = []
    nowMs += 20 * 60_000
    const blocked = await engine.refreshCurrentView('manual')
    expect(blocked).toEqual({ status: 'rate_limited', retryAt: resetEpochSec * 1000 + 2_000 })
    expect(calls).toEqual([])

    // Once past deadline, manual refresh succeeds
    nowMs = resetEpochSec * 1000 + 3_000
    const recovered = await engine.refreshCurrentView('manual')
    expect(recovered).toEqual({ status: 'refreshed' })
    expect(db.listAccounts()[0].syncError).toBeNull()
  })

  it('reads linked PRs once per board, keeps the agents it found, and learns new ones from the PR list', async () => {
    const itemQueries: string[] = []
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init?.body ?? '{}')) as { query?: string }
      if (query?.includes('node(id: $projectId)')) itemQueries.push(query)
      return await inner(url, init)
    })
    const providers = (): string[] => {
      const issue = db.listIssues().find((i) => i.projectId === 'PVT_A')!
      return (JSON.parse(issue.agentSessionsJson ?? '[]') as Array<{ provider: string }>).map((s) => s.provider)
    }
    const item = remoteItemsByProject.PVT_A[0]
    item.content.closedByPullRequestsReferences = {
      nodes: [{ body: '', author: { login: 'claude[bot]' }, commits: { nodes: [] } }]
    } as never

    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()
    // Three boards, each read in full exactly once.
    expect(itemQueries.filter((q) => q.includes('closedByPullRequestsReferences'))).toHaveLength(3)
    expect(providers()).toEqual(['claude'])

    itemQueries.length = 0
    item.content.updatedAt = '2026-12-08T02:00:00Z'
    db.replaceRepoPullRequests('alice', 'alice/demo', [
      { ...makePullRequest(), closingIssues: [{ id: item.content.id, number: 1, title: '', state: 'OPEN', url: '', repoNameWithOwner: 'alice/demo' }], agentSessions: [{ provider: 'codex', label: 'Codex', url: null, source: 'bot' }] }
    ])
    nowMs += FOCUS_SYNC_COOLDOWN_MS
    expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
    expect(itemQueries).toHaveLength(1)
    expect(itemQueries[0]).not.toContain('closedByPullRequestsReferences')
    expect(providers().sort()).toEqual(['claude', 'codex'])
  })

  it('attributes what it spends to the trigger behind it', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()
    nowMs += MANUAL_REFRESH_COOLDOWN_MS
    await engine.refreshCurrentView('manual')
    engine.updateIssuePriority({ projectId: 'PVT_A', projectItemId: 'PVTI_PVT_A_1', issueId: 'I_PVT_A_1', priorityOptionId: null, priorityName: null })
    await engine.flushOutbox()
    engine.updateIssueContent({ projectItemId: 'PVTI_PVT_A_1', issueId: 'I_PVT_A_1', title: 'New', body: '' })
    await engine.flushOutbox()
    const bySource = Object.fromEntries(db.summarizeApiUsage('alice', 0).map((r) => [r.source, r.requests]))
    // Board + PR list for the refresh; one write for the title.
    expect(bySource).toMatchObject({ manual: 2, write: 1 })
    expect(bySource.startup).toBeGreaterThan(2)
    expect(bySource.other).toBeUndefined()
  })

  describe('rate-limit notice state', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())

    async function hitLimit(headers: Record<string, string> = {}): Promise<void> {
      nextItemsErrorByProject.PVT_A = { status: 403, body: 'API rate limit already exceeded', headers }
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
      await engine.refreshCurrentView('manual')
    }

    beforeEach(async () => {
      engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await engine.syncStartup()
      expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([])
    })

    it('publishes the recovery time, then clears it and catches up once without any user action', async () => {
      const resetEpochSec = Math.floor(nowMs / 1000) + 2400
      await hitLimit({ 'x-ratelimit-reset': String(resetEpochSec) })
      const retryAt = resetEpochSec * 1000 + 2_000
      expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([{ login: 'alice', retryAt }])

      calls = []
      nowMs = retryAt - 1_000
      await vi.advanceTimersByTimeAsync(30_000)
      expect(calls).toEqual([])
      expect(engine.getSnapshot().syncStatus.rateLimits).toHaveLength(1)

      nowMs = retryAt
      // Reading a snapshot right at the deadline must not swallow the catch-up.
      expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(calls.filter((c) => c.kind === 'items')).toEqual([{ kind: 'items', projectId: 'PVT_A' }])

      calls = []
      nowMs += 10 * 60_000
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(calls).toEqual([])
    })

    it('hides the notice for a disabled account', async () => {
      await hitLimit()
      expect(engine.getSnapshot().syncStatus.rateLimits).toHaveLength(1)
      db.setAccountEnabled('alice', false)
      expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([])
    })

    it('holds queued edits while paused and pushes them on recovery', async () => {
      await hitLimit()
      const { retryAt } = engine.getSnapshot().syncStatus.rateLimits[0]
      calls = []
      const issue = db.listIssues().find((i) => i.projectId === 'PVT_A')!
      engine.updateIssueContent({ projectItemId: issue.projectItemId, issueId: issue.issueId, title: 'Edited offline', body: '' })
      await engine.flushOutbox()
      expect(calls).toEqual([])
      expect(engine.getSnapshot().syncStatus.pendingOutbox).toBe(1)

      nowMs = retryAt
      await vi.advanceTimersByTimeAsync(30_000)
      expect(calls.some((c) => c.kind === 'other')).toBe(true)
    })

    it('widens the guess when GitHub gives no deadline and the limit returns', async () => {
      await hitLimit()
      const first = engine.getSnapshot().syncStatus.rateLimits[0].retryAt
      expect(first - nowMs).toBe(120_000)

      nextItemsErrorByProject.PVT_A = { status: 403, body: 'secondary rate limit' }
      nowMs = first
      await vi.advanceTimersByTimeAsync(30_000)
      expect(engine.getSnapshot().syncStatus.rateLimits[0].retryAt - nowMs).toBe(240_000)
    })
  })
})

it('retains dependency evidence when PR attribution falls back and treats incomplete evidence as unknown', async () => {
  const withDependency = (number: number, hasNextPage: boolean) => {
    const item = makeRemoteItem('PVT_A', number, 'Task')
    return {
      ...item,
      content: {
        ...item.content,
        blockedBy: {
          pageInfo: { hasNextPage },
          nodes: [{ id: 'I_BLOCKER', number: 50, title: 'Blocker', state: 'OPEN' }]
        }
      }
    }
  }
  const fetchStub = vi.fn(async (_url: string, init: RequestInit) => {
    const { query } = JSON.parse(String(init.body)) as { query: string }
    if (query.includes('closedByPullRequestsReferences')) {
      return Response.json({ errors: [{ message: 'PR attribution field is unavailable' }] })
    }
    expect(query).toContain('blockedBy(first: 100)')
    return Response.json({
      data: { node: { items: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [withDependency(1, false), withDependency(2, true), makeRemoteItem('PVT_A', 3, 'Unknown')]
      } } }
    })
  })
  vi.stubGlobal('fetch', fetchStub)
  try {
    const issues = await fetchProjectItems('test-token', 'alice', 'PVT_A', null, null)
    expect(fetchStub).toHaveBeenCalledTimes(2)
    expect(JSON.parse(issues[0].blockedByJson ?? 'null')).toMatchObject([{ id: 'I_BLOCKER', state: 'OPEN' }])
    expect(issues.slice(1).map((issue) => issue.blockedByJson)).toEqual(['null', 'null'])
  } finally {
    vi.unstubAllGlobals()
  }
})
