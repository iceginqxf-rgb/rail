import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { fetchProjectItems } from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'
import {
  FOCUS_SYNC_COOLDOWN_MS,
  METADATA_PROBE_INTERVAL_MS,
  PROJECT_SELECT_COOLDOWN_MS
} from '../src/shared/sync-policy'

interface GraphQLCall {
  kind: 'viewer' | 'projects' | 'repos' | 'items' | 'other'
  projectId?: string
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
          options: [{ id: `OPT_TODO_${id}`, name: 'Todo', color: 'GRAY', description: '' }]
        }
      ]
    }
  }
}

function makeRemoteItem(projectId: string, issueNumber: number, title: string) {
  return {
    id: `PVTI_${projectId}_${issueNumber}`,
    updatedAt: '2026-12-08T01:00:00Z',
    fieldValues: { nodes: [] },
    content: {
      __typename: 'Issue',
      id: `I_${projectId}_${issueNumber}`,
      number: issueNumber,
      title,
      body: '',
      url: `https://github.com/alice/demo/issues/${issueNumber}`,
      state: 'OPEN',
      stateReason: null,
      updatedAt: '2026-12-08T01:00:00Z',
      author: { login: 'alice' },
      repository: { id: 'R_1', nameWithOwner: 'alice/demo' },
      parent: null,
      subIssuesSummary: { total: 0, completed: 0 },
      comments: { totalCount: 0, nodes: [] },
      closedByPullRequestsReferences: { nodes: [] },
      labels: { nodes: [] },
      assignees: { nodes: [] }
    }
  }
}

describe('RailSyncEngine two-tier adaptive sync', () => {
  let tmpDir: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let nowMs: number
  let calls: GraphQLCall[]
  let remoteProjects: ReturnType<typeof makeRemoteProject>[]
  let remoteItemsByProject: Record<string, ReturnType<typeof makeRemoteItem>[]>
  let nextItemsErrorByProject: Record<string, { status: number; body: string; headers?: Record<string, string> } | null>
  let nextProbeRateLimit: { resetSec: number } | null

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
    remoteItemsByProject = {
      PVT_A: [makeRemoteItem('PVT_A', 1, 'Alpha task')],
      PVT_B: [makeRemoteItem('PVT_B', 1, 'Beta task')],
      PVT_C: [makeRemoteItem('PVT_C', 1, 'Gamma task')]
    }
    nextItemsErrorByProject = {}
    nextProbeRateLimit = null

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
          if (nextProbeRateLimit) {
            const reset = String(nextProbeRateLimit.resetSec)
            nextProbeRateLimit = null
            return new Response(
              JSON.stringify({
                errors: [{ type: 'RATE_LIMIT', message: 'API rate limit already exceeded' }]
              }),
              {
                status: 403,
                headers: { 'content-type': 'application/json', 'x-ratelimit-reset': reset }
              }
            )
          }
          return new Response(
            JSON.stringify({ data: { viewer: { projectsV2: { nodes: remoteProjects } } } }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        if (query.includes('repositories(first: 100')) {
          calls.push({ kind: 'repos' })
          return new Response(
            JSON.stringify({ data: { viewer: { repositories: { nodes: [] } } } }),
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

  it('Tier 1: timer sync polls only the active project and respects window focus cooldown', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    calls = []
    nowMs += 25_000
    await engine.syncScheduled({ reason: 'timer' })

    expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])

    // Immediate window focus within 10s cooldown triggers zero requests
    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS - 1_000
    await engine.syncScheduled({ reason: 'focus' })
    expect(calls).toEqual([])

    // Focus after cooldown polls only active project PVT_A
    nowMs += 1_000
    await engine.syncScheduled({ reason: 'focus' })
    expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
  })

  it('Tier 2: clicking an inactive project triggers immediate on-demand refresh with duplicate-click cooldown', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    // Update remote PVT_B before user clicks it
    remoteItemsByProject.PVT_B = [makeRemoteItem('PVT_B', 2, 'Fresh inactive item')]
    calls = []
    nowMs += PROJECT_SELECT_COOLDOWN_MS + 500

    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_B' }, { triggerImmediateSync: true })

    await vi.waitFor(() => {
      expect(db.listIssues().some((i) => i.title === 'Fresh inactive item')).toBe(true)
    })
    expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_B' }])

    // Switching away and right back within 3s cooldown does not re-fetch PVT_B
    calls = []
    nowMs += 500
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_B' }, { triggerImmediateSync: true })
    await Promise.resolve()
    expect(calls).toEqual([])
  })

  it('Tier 1 lightweight probe detects external updatedAt changes without touching unchanged projects', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    // External update to PVT_B only; PVT_C stays unchanged
    remoteProjects = [
      makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
      makeRemoteProject('PVT_B', 2, '2026-12-08T02:00:00Z'),
      makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
    ]
    remoteItemsByProject.PVT_B = [makeRemoteItem('PVT_B', 9, 'Changed externally')]

    calls = []
    nowMs += METADATA_PROBE_INTERVAL_MS
    await engine.syncScheduled({ reason: 'timer' })

    expect(calls).toEqual([
      { kind: 'items', projectId: 'PVT_A' },
      { kind: 'projects' },
      { kind: 'items', projectId: 'PVT_B' }
    ])
    expect(db.listIssues().some((i) => i.title === 'Changed externally')).toBe(true)
  })

  it('backs off until x-ratelimit-reset on GraphQL rate-limit errors and allows manual syncAll override', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    const resetEpochSec = Math.floor(nowMs / 1000) + 60
    nextItemsErrorByProject.PVT_A = {
      status: 403,
      body: 'API rate limit already exceeded',
      headers: { 'x-ratelimit-reset': String(resetEpochSec) }
    }

    await engine.syncScheduled({ reason: 'timer' })
    expect(db.listAccounts()[0].syncError).toContain('rate limit')

    // Subsequent timer ticks while backed off make zero GraphQL calls
    calls = []
    nowMs += 30_000
    await engine.syncScheduled({ reason: 'timer' })
    expect(calls).toEqual([])

    // Explicit manual syncAll clears backoff and succeeds
    calls = []
    await engine.syncAll()
    expect(calls.some((c) => c.kind === 'projects')).toBe(true)
    expect(db.listAccounts()[0].syncError).toBeNull()
  })

  it('retries failed background project syncs on the next probe via dirtyProjectIds', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()

    // PVT_B changes updatedAt, but its items fetch transiently fails (non-rate-limit 500)
    remoteProjects = [
      makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
      makeRemoteProject('PVT_B', 2, '2026-12-08T03:00:00Z'),
      makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
    ]
    nextItemsErrorByProject.PVT_B = { status: 500, body: 'Temporary server error' }
    remoteItemsByProject.PVT_B = [makeRemoteItem('PVT_B', 11, 'Recovered after retry')]

    nowMs += METADATA_PROBE_INTERVAL_MS
    await engine.syncScheduled({ reason: 'timer' })
    expect(db.listIssues().some((i) => i.title === 'Recovered after retry')).toBe(false)

    // Next probe: updatedAt did not change again, yet PVT_B is retried because it was marked dirty
    calls = []
    nowMs += METADATA_PROBE_INTERVAL_MS
    await engine.syncScheduled({ reason: 'timer' })

    expect(calls).toEqual([
      { kind: 'items', projectId: 'PVT_A' },
      { kind: 'projects' },
      { kind: 'items', projectId: 'PVT_B' }
    ])
    expect(db.listIssues().some((i) => i.title === 'Recovered after retry')).toBe(true)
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
