import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchGraphQLQuota,
  graphqlOperationName,
  withApiUsage,
  withRateLimitSelection,
  type GraphQLUsage
} from '../src/main/api-usage'
import { RailDatabase } from '../src/main/db'
import { readBoard, type BoardSource } from '../src/main/board-read'
import { fetchViewer } from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'

const HOUR = 60 * 60_000

afterEach(() => vi.unstubAllGlobals())

describe('GraphQL metering', () => {
  it('asks reads for their cost without touching writes or queries that already ask', () => {
    const read = withRateLimitSelection('query RailX { viewer { login } }')
    expect(read).toMatch(/viewer \{ login \}\s+rateLimit \{ cost limit remaining resetAt \}\s+\}$/)
    expect(withRateLimitSelection(read)).toBe(read)
    expect(graphqlOperationName('\n  query RailBoard($id: ID!) { x }')).toBe('RailBoard')
    expect(graphqlOperationName('{ viewer { login } }')).toBe('anonymous')
  })

  it('reports cost and quota under the trigger that caused the request', async () => {
    const seen: Array<[string, string, GraphQLUsage]> = []
    vi.stubGlobal('fetch', async () =>
      Response.json({
        data: {
          viewer: { id: 'U', login: 'alice', avatarUrl: '' },
          rateLimit: { cost: 4, limit: 5000, remaining: 4990, resetAt: '2027-01-01T00:00:00Z' }
        }
      })
    )
    const record = (login: string, source: string, usage: GraphQLUsage): void => {
      seen.push([login, source, usage])
    }
    await withApiUsage({ source: 'manual' }, () =>
      withApiUsage({ login: 'alice', record }, () => fetchViewer('test-token'))
    )
    expect(seen).toEqual([
      [
        'alice',
        'manual',
        { operation: 'RailViewer', cost: 4, limit: 5000, remaining: 4990, resetAt: Date.parse('2027-01-01T00:00:00Z') }
      ]
    ])
  })

  it('reads the free quota endpoint and gives up quietly on an unexpected answer', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return Response.json({ resources: { graphql: { limit: 5000, remaining: 3800, reset: 1_800_000_000 } } })
    })
    expect(await fetchGraphQLQuota('test-token')).toEqual({ limit: 5000, used: 1200, remaining: 3800, resetAt: 1_800_000_000_000 })
    expect(urls).toEqual(['https://api.github.com/rate_limit'])
    vi.stubGlobal('fetch', async () => Response.json({ message: 'nope' }, { status: 403 }))
    expect(await fetchGraphQLQuota('test-token')).toBeNull()
  })
})

describe('usage history', () => {
  let dir: string
  let db: RailDatabase

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rail-usage-'))
    db = new RailDatabase(join(dir, 'rail.db'))
    await db.init()
  })
  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('adds up points per trigger, keeps a day, and forgets a removed account', () => {
    const now = 1_800_000_000_000
    const add = (source: 'manual' | 'focus', points: number, atMs: number, login = 'alice'): void =>
      db.recordApiUsage({ login, source, operation: 'RailBoard', points, atMs })
    add('focus', 50, now - 25 * HOUR)
    add('focus', 2, now - 2 * HOUR)
    add('manual', 4, now)
    add('manual', 4, now)
    add('focus', 1, now)
    add('focus', 9, now, 'bob')
    expect(db.summarizeApiUsage('alice', now - HOUR)).toEqual([
      { source: 'manual', requests: 2, points: 8 },
      { source: 'focus', requests: 1, points: 1 }
    ])
    // The 25-hour-old row is gone; the 2-hour-old one is still there.
    expect(db.summarizeApiUsage('alice', 0).reduce((n, r) => n + r.points, 0)).toBe(11)
    db.removeAccount('alice')
    expect(db.summarizeApiUsage('alice', 0)).toEqual([])
    expect(db.summarizeApiUsage('bob', 0)).toHaveLength(1)
  })

  it('shares quota reads across settings visits and skips paused accounts', async () => {
    for (const login of ['available', 'paused']) {
      db.upsertAccount({ login, nodeId: login, source: 'pat', patToken: 'test-token', enabled: true })
    }
    db.setAccountPausedUntil('paused', Date.now() + 60_000)
    const engine = new RailSyncEngine(db)
    const read = vi.fn(async () => Response.json({
      resources: { graphql: { limit: 5000, remaining: 3900, reset: (Date.now() + HOUR) / 1000 } }
    }))
    vi.stubGlobal('fetch', read)
    try {
      await Promise.all([engine.getApiUsage(), engine.getApiUsage()])
      const rows = await engine.getApiUsage()
      expect(read).toHaveBeenCalledTimes(1)
      expect(rows.find(row => row.login === 'available')?.quota?.used).toBe(1100)
      expect(rows.find(row => row.login === 'paused')?.quota).toBeNull()
    } finally {
      engine.stopBackgroundSync()
    }
  })

  it('separates what Rail spent from what the whole account spent in this window', async () => {
    db.upsertAccount({ login: 'alice', nodeId: 'U_alice', source: 'pat', patToken: 'test-token', enabled: true })
    db.upsertAccount({ login: 'off', nodeId: 'U_off', source: 'pat', patToken: 'test-token', enabled: false })
    const resetAt = Date.now() + 20 * 60_000
    db.recordApiUsage({ login: 'alice', source: 'focus', operation: 'RailBoard', points: 7, atMs: resetAt - HOUR - 5 * 60_000 })
    db.recordApiUsage({ login: 'alice', source: 'manual', operation: 'RailBoard', points: 12 })
    vi.stubGlobal('fetch', async () =>
      Response.json({ resources: { graphql: { limit: 5000, remaining: 4000, reset: resetAt / 1000 } } })
    )
    const engine = new RailSyncEngine(db)
    expect(await engine.getApiUsage()).toMatchObject([
      { login: 'alice', quota: { used: 1000, limit: 5000 }, railPoints: 12, railRequests: 1, bySource: [{ source: 'manual', points: 12 }] }
    ])
    // Offline: the last known quota still applies until its window ends.
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed')
    })
    expect((await engine.getApiUsage())[0].quota?.used).toBe(1000)
  })
})

describe('lean board reads', () => {
  const board: BoardSource = { id: 'PVT_1', accountLogin: 'alice', statusFieldId: 'F0', priorityFieldId: null }
  const page = (fieldNames: string[], status: string | null, cursor: string | null = null) => ({
    data: {
      node: {
        fields: { nodes: [{}, ...fieldNames.map((name, i) => ({ id: `F${i}`, name }))] },
        items: {
          pageInfo: { hasNextPage: cursor !== null, endCursor: cursor },
          nodes: [
            {
              id: 'PVTI_1',
              updatedAt: '2026-12-08T01:00:00Z',
              status: status ? { name: status, optionId: 'OPT' } : null,
              priority: null,
              content: { __typename: 'Issue', id: 'I_1', number: 1, title: 'Task', state: 'OPEN', updatedAt: '2026-12-08T01:00:00Z' }
            }
          ]
        }
      }
    }
  })

  it('reads the two fields by name and leaves linked PRs out when asked to', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      queries.push((JSON.parse(String(init.body)) as { query: string }).query)
      return Response.json(page(['Status'], 'In Progress', queries.length === 1 ? 'c1' : null))
    })
    const { issues } = await readBoard('test-token', board, 'lean')
    expect(issues[0]).toMatchObject({ statusName: 'In Progress', statusOptionId: 'OPT', priorityName: null })
    expect(queries).toHaveLength(2)
    for (const q of queries) expect(q).not.toMatch(/closedByPullRequestsReferences|fieldValues\(/)
    expect(queries[0]).toContain('fields(first: 50)')
    expect(queries[1]).not.toContain('fields(first: 50)')
  })

  it('follows a Status field that was renamed on GitHub instead of reading every card as empty', async () => {
    const asked: unknown[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { variables } = JSON.parse(String(init.body)) as { variables: { statusField: string } }
      asked.push(variables.statusField)
      return Response.json(page(['Stage'], variables.statusField === 'Stage' ? 'In Review' : null))
    })
    const { issues } = await readBoard('test-token', { ...board, statusFieldName: 'Status' }, 'index')
    expect(asked).toEqual(['Status', 'Stage'])
    expect(issues.map((i) => i.statusName)).toEqual(['In Review'])
  })
})
