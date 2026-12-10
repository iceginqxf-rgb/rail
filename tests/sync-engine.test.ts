import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { fetchProjectItems } from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'
import { MANUAL_REFRESH_COOLDOWN_MS, RECENT_PROJECT_MS, REFRESH_FRESHNESS_MS } from '../src/shared/sync-policy'
import type { LocalCompletionHint } from '../src/main/local-completion-hints'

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

describe('Rail desktop refresh entry points', () => {
  let root: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let clock: number
  let online: boolean
  let visible: boolean
  let changes: Array<{ id: string; updatedAt: string }>
  let hints: LocalCompletionHint[]
  let calls: string[]
  let boardResponse: ((id: string) => Promise<Response | undefined>) | null
  let prFailure: string | null

  const time = (hour: number, minute = 0, day = 10) =>
    new Date(2026, 11, day, hour, minute).getTime()
  const iso = (value: number) => new Date(value).toISOString()

  function newEngine() {
    return new RailSyncEngine(db, () => 'light', {
      now: () => clock,
      isOnline: () => online,
      isOverviewVisible: () => visible,
      readHints: () => hints.splice(0)
    })
  }

  function seed(ids: string[], updatedAt = iso(clock - RECENT_PROJECT_MS - 60_000), login = 'alice') {
    db.upsertAccount({ login, nodeId: `USER_${login}`, source: 'pat', patToken: `test-${login}`, enabled: true })
    db.replaceAccountProjects(login, ids.map((id, index) => ({
      id, number: index + 1, title: id, shortDescription: '', closed: false,
      url: `https://github.com/users/${login}/projects/${index + 1}`,
      statusFieldId: null, priorityFieldId: null, updatedAt, fields: []
    })))
    for (const id of ids) db.setProjectDefaultRepo(id, `REPO_${id}`, `${login}/${id.toLowerCase()}`)
  }

  function detailCalls() {
    return calls.filter((call) => call.startsWith('board:'))
  }

  function enter(id: string) {
    engine.setActiveContext({ activeNav: 'project', projectId: id })
    return engine.syncSelectedProject(id)
  }

  function boardError(): Response {
    return Response.json({ message: 'Board unavailable' }, { status: 400 })
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'rail-refresh-'))
    db = new RailDatabase(join(root, 'rail.db'))
    await db.init()
    clock = time(8)
    online = true
    visible = true
    changes = []
    hints = []
    calls = []
    boardResponse = null
    prFailure = null
    engine = newEngine()

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as {
        query: string; variables: { projectId?: string; owner?: string; name?: string }
      }
      const login = new Headers(init.headers).get('authorization')?.replace('bearer test-', '')
      if (query.includes('nodes { id updatedAt }')) {
        calls.push(`probe:${login}`)
        return Response.json({ data: { viewer: { projectsV2: { nodes: changes } } } })
      }
      if (query.includes('projectsV2(first: 50')) {
        calls.push(`catalog:${login}`)
        return Response.json({ data: { viewer: { projectsV2: { nodes: [] } } } })
      }
      if (query.includes('node(id: $projectId)')) {
        const id = variables.projectId!
        calls.push(`board:${id}`)
        const error = await boardResponse?.(id)
        if (error) return error
        const item = makeRemoteItem(id, 1, 'Cached issue')
        item.content.repository.nameWithOwner = `${login}/${id.toLowerCase()}`
        return Response.json({ data: { node: { items: {
          pageInfo: { hasNextPage: false }, nodes: [item]
        } } } })
      }
      if (query.includes('pullRequests(first: 30')) {
        const repo = `${variables.owner}/${variables.name}`
        calls.push(`pr:${repo}`)
        if (repo === prFailure) return Response.json({ message: 'PR unavailable' }, { status: 400 })
        return Response.json({ data: { repository: { pullRequests: { nodes: [] } } } })
      }
      if (query.includes('repositories(first: 100')) {
        calls.push(`repos:${login}`)
        return Response.json({ data: { viewer: { repositories: { nodes: [] } } } })
      }
      throw new Error('Unexpected request in refresh fixture')
    }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    db.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('joins the entry and manual callers with the same failure and applies the exact cooldown', async () => {
    seed(['A'])
    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    boardResponse = async () => { await waiting; return boardError() }
    const first = enter('A')
    const second = engine.syncSelectedProject('A')
    expect(first).toBe(second)
    release()
    const result = await first
    expect(await second).toBe(result)
    expect(result).toMatchObject({ board: 'failed', pullRequests: 'updated' })
    expect(calls).toEqual(['board:A', 'pr:alice/a'])

    clock += MANUAL_REFRESH_COOLDOWN_MS - 1
    expect(await engine.syncSelectedProject('A')).toBe(result)
    expect(calls).toHaveLength(2)

    clock++
    boardResponse = null
    expect(await engine.syncSelectedProject('A')).toMatchObject({ board: 'updated', pullRequests: 'cached' })
    expect(calls).toEqual(['board:A', 'pr:alice/a', 'board:A'])
  })

  it('reports PR failure separately and retries just the failed repository', async () => {
    seed(['A'])
    db.setProjectDefaultRepo('A', 'SECONDARY', 'alice/secondary')
    prFailure = 'alice/a'
    expect(await enter('A')).toMatchObject({ board: 'updated', pullRequests: 'failed' })
    expect(calls).toContain('pr:alice/secondary')
    expect(db.listIssueRepoLinks()).toHaveLength(1)
    calls.length = 0
    clock += MANUAL_REFRESH_COOLDOWN_MS
    prFailure = null
    expect(await engine.syncSelectedProject('A')).toMatchObject({ board: 'cached', pullRequests: 'updated' })
    expect(calls).toEqual(['pr:alice/a'])
  })

  it('loads once on entry and keeps the global PR view and background ticks cache-only', async () => {
    seed(['A', 'B'])
    await engine.syncStartup()
    expect(calls).toEqual([])
    expect(await enter('A')).toMatchObject({ board: 'updated', pullRequests: 'updated' })
    calls.length = 0
    for (let i = 0; i < 3; i++) {
      clock += REFRESH_FRESHNESS_MS
      engine.setActiveContext({ activeNav: 'project', projectId: 'A' })
      await engine.syncScheduled()
    }
    expect(await engine.syncSelectedProject('B')).toBeNull()
    engine.setActiveContext({ activeNav: 'pull_requests', projectId: 'A' })
    await engine.syncScheduled()
    expect(calls).toEqual([])
    expect(db.listIssues()).toHaveLength(1)
  })

  it('uses a bounded overview, retains failure and overflow, and prioritizes changes over stale successes', async () => {
    seed(['A', 'B', 'C', 'D', 'E', 'F'])
    changes = ['C', 'E', 'B', 'D'].map((id, index) => ({ id, updatedAt: iso(clock - index - 1) }))
    boardResponse = async (id) => id === 'C' ? boardError() : undefined
    engine.setActiveContext({ activeNav: 'all_active', projectId: 'A' })
    await engine.syncScheduled()
    expect(detailCalls()).toEqual(['board:C', 'board:E', 'board:B'])
    expect(calls[0]).toBe('probe:alice')
    expect(calls.some((call) => call.startsWith('repos:'))).toBe(false)

    clock += REFRESH_FRESHNESS_MS - 1
    calls.length = 0
    await engine.syncScheduled()
    expect(calls).toEqual([])

    clock++
    boardResponse = null
    await engine.syncScheduled()
    expect(detailCalls().slice(0, 2)).toEqual(['board:C', 'board:D'])
    expect(detailCalls()).toHaveLength(3)
    expect(calls.filter((call) => call === 'probe:alice')).toHaveLength(1)
  })

  it('skips young successful details unless the visible overview detects a newer change', async () => {
    seed(['A', 'B'], iso(clock - 100))
    await enter('A')
    await enter('B')
    calls.length = 0
    changes = [{ id: 'B', updatedAt: iso(clock + 1) }]
    clock++
    visible = false
    engine.setActiveContext({ activeNav: 'in_progress', projectId: 'B' })
    await engine.syncScheduled()
    expect(calls).toEqual([])
    visible = true
    await engine.syncScheduled()
    expect(calls).toEqual(['probe:alice', 'board:B', 'pr:alice/b'])
  })

  it('runs history only in the two live windows and rotates past repeatedly failed work', async () => {
    clock = time(8, 59)
    engine = newEngine()
    seed(['A', 'B', 'C', 'D', 'E'])
    boardResponse = async (id) => id === 'A' ? boardError() : undefined
    await engine.syncScheduled()
    expect(calls).toEqual([])
    clock = time(9)
    await engine.syncScheduled()
    expect(detailCalls()).toEqual(['board:A', 'board:B'])
    clock = time(9, 4)
    await engine.syncScheduled()
    expect(detailCalls()).toHaveLength(2)
    clock = time(18)
    await engine.syncScheduled()
    expect(detailCalls()).toEqual(['board:A', 'board:B', 'board:C', 'board:D'])
    clock = time(9, 0, 11)
    await engine.syncScheduled()
    expect(detailCalls()[4]).toBe('board:E')
    const afterNextDay = detailCalls()
    clock = time(9, 1, 10)
    await engine.syncScheduled()
    expect(detailCalls()).toEqual(afterNextDay)
  })

  it('stops starting history jobs once its local window ends', async () => {
    clock = time(8, 59)
    engine = newEngine()
    seed(['A', 'B'])
    boardResponse = async () => { clock = time(9, 6); return undefined }
    clock = time(9)
    await engine.syncScheduled()
    expect(detailCalls()).toEqual(['board:A'])
  })

  it('does not replay an offline or closed history window', async () => {
    clock = time(8, 58)
    engine = newEngine()
    seed(['A', 'B'])
    clock = time(9, 1)
    online = false
    await engine.syncScheduled()
    clock = time(9, 2)
    online = true
    await engine.syncScheduled()
    expect(calls).toEqual([])
    clock = time(18, 2)
    engine = newEngine()
    await engine.syncScheduled()
    clock = time(18, 8)
    await engine.syncScheduled()
    expect(calls).toEqual([])
  })

  it.each(['retry-after', 'quota'] as const)('honors a 40 minute %s for all refresh triggers', async (reason) => {
    clock = time(8, 30)
    engine = newEngine()
    seed(['A', 'B'])
    const deadline = clock + 40 * 60_000
    const headers: Record<string, string> = reason === 'quota'
      ? { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(deadline / 1000) }
      : { 'retry-after': '2400', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': String((deadline + 1000) / 1000) }
    boardResponse = async () => Response.json({ message: 'rate limit exceeded' }, { status: 403, headers })
    expect(await enter('A')).toMatchObject({ board: 'deferred', pullRequests: 'deferred', retryAt: deadline })
    calls.length = 0
    clock = time(9)
    await engine.syncScheduled() // History slot begins while the account is still waiting.
    engine.setActiveContext({ activeNav: 'all_active', projectId: 'A' })
    await engine.syncScheduled()
    expect(await enter('A')).toMatchObject({ retryAt: deadline })
    hints.push({ kind: 'pr-merge', repo: 'alice/a', number: 1 })
    await engine.syncScheduled()
    clock = deadline - 1
    await engine.syncScheduled()
    expect(calls).toEqual([])

    clock = deadline
    boardResponse = null
    await engine.syncScheduled()
    expect(calls).toEqual(['board:A', 'pr:alice/a'])
  })

  it('sets the account gate before another project request can start', async () => {
    seed(['A', 'B'])
    seed(['C'], undefined, 'other')
    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    boardResponse = async (id) => {
      if (id !== 'A') return undefined
      await waiting
      return Response.json({ message: 'Slow down' }, { status: 429, headers: { 'retry-after': '2400' } })
    }
    const slow = engine.syncProject('A')
    const sameAccount = engine.syncProject('B')
    const otherAccount = engine.syncProject('C')
    expect(await otherAccount).toMatchObject({ board: 'updated', pullRequests: 'updated' })
    release()
    expect(await slow).toMatchObject({ waitReason: 'throttled' })
    expect(await sameAccount).toMatchObject({ board: 'deferred', pullRequests: 'deferred' })
    expect(calls).toEqual(expect.arrayContaining(['board:A', 'board:C', 'pr:other/c']))
    expect(calls).not.toContain('board:B')
  })

  it('retains one follow-up for a burst during fetch and limits refresh to the affected repository', async () => {
    seed(['A', 'B'])
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const startedFetching = new Promise<void>((resolve) => { started = resolve })
    boardResponse = async () => { started(); await waiting; return undefined }
    const first = enter('A')
    await startedFetching

    hints.push(
      { kind: 'pr-merge', repo: 'alice/a', number: 2 },
      { kind: 'pr-merge', repo: 'alice/a', number: 3 },
      { kind: 'pr', repo: 'someone/other', number: 1 }
    )
    await engine.syncScheduled()
    hints.push({ kind: 'pr-merge', repo: 'alice/a', number: 4 })
    await engine.syncScheduled()
    expect(calls).toEqual(['board:A'])
    release()
    await first
    calls.length = 0
    await engine.syncScheduled()
    // The first board fetch could not acknowledge the newer hint. The PR
    // request started afterwards and already satisfied its invalidation.
    expect(calls).toEqual(['board:A'])
    await engine.syncScheduled()
    expect(calls).toEqual(['board:A'])

    calls.length = 0
    online = false
    hints.push({ kind: 'pr', repo: 'alice/a', number: 5 }, { kind: 'pr', repo: 'alice/b', number: 7 })
    await engine.syncScheduled()
    expect(calls).toEqual([])
    online = true
    await engine.syncScheduled()
    expect(calls).toEqual(['pr:alice/a'])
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
