import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { readBoard } from '../src/main/board-read'
import { RailSyncEngine } from '../src/main/sync-engine'
import {
  CATALOG_FOCUS_MIN_AGE_MS,
  CATALOG_MANUAL_COOLDOWN_MS,
  CATALOG_POLL_MIN_AGE_MS,
  CATALOG_SAVING_MIN_AGE_MS,
  FOCUS_SYNC_COOLDOWN_MS,
  FULL_BOARD_READ_INTERVAL_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  OVERVIEW_SYNC_COOLDOWN_MS,
  POLL_INTERVAL_MS,
  PROJECT_SELECT_COOLDOWN_MS,
  SAVING_REFRESH_INTERVAL_MS
} from '../src/shared/sync-policy'
import type { RailIssue, RailPullRequest } from '../src/shared/types'

interface GraphQLCall {
  kind: 'viewer' | 'projects' | 'repos' | 'items' | 'content' | 'prs' | 'other'
  projectId?: string
  repoName?: string
  ids?: string[]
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

function makeStoredIssue(): RailIssue {
  return {
    projectItemId: 'PVTI_1', issueId: 'I_1', projectId: 'PVT_A', accountLogin: 'alice', repoId: 'R_1',
    repoNameWithOwner: 'alice/demo', number: 1, title: 'Task', body: '', url: '', state: 'OPEN', stateReason: null,
    statusOptionId: null, statusName: 'Todo', priorityOptionId: null, priorityName: null, parentIssueId: null,
    subIssuesTotal: 0, subIssuesCompleted: 0, commentsCount: 0, labelsJson: '[]', assigneesJson: '[]',
    updatedAt: '2026-12-08T01:00:00Z', pendingSync: false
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

/** What a board index returns for an issue: no body and none of the nested lists. */
function summaryOf(content: ReturnType<typeof makeRemoteItem>['content']) {
  const { __typename, id, number, title, url, state, stateReason, updatedAt, repository, parent, subIssuesSummary } = content
  return { __typename, id, number, title, url, state, stateReason, updatedAt, repository, parent, subIssuesSummary }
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
          const board = remoteItemsByProject[projectId] ?? []
          const nodes = query.includes('query RailBoardIndex')
            ? board.map((i) => ({ ...i, content: summaryOf(i.content) }))
            : structuredClone(board)
          return new Response(
            JSON.stringify({
              data: {
                node: {
                  updatedAt: remoteProjects.find((p) => p.id === projectId)?.updatedAt,
                  items: {
                    totalCount: nodes.length,
                    pageInfo: { hasNextPage: false, endCursor: null },
                    nodes
                  }
                }
              }
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }

        if (query.includes('query RailIssueContents')) {
          const ids = parsed.variables?.ids as string[]
          calls.push({ kind: 'content', ids })
          const contents = Object.values(remoteItemsByProject).flat().map((i) => i.content)
          return Response.json({ data: { nodes: ids.map((id) => contents.find((c) => c.id === id) ?? null) } })
        }

        if (query.includes('query RailViewer')) {
          calls.push({ kind: 'viewer' })
          return Response.json({ data: { viewer: { id: 'U_alice', login: 'alice', avatarUrl: '' } } })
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
      { kind: 'items', projectId: 'PVT_B' },
      { kind: 'content', ids: ['I_PVT_B_9'] }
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

  describe('reading only what changed', () => {
    const CONTENT_FIELDS = { body: 'Details', labels: { nodes: [{ name: 'bug', color: 'f00' }] } }
    const stored = (id: string) => db.listIssues().find((i) => i.projectItemId === id)!
    async function openBoard(): Promise<void> {
      engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await engine.syncStartup()
      calls = []
    }
    async function refresh(): Promise<GraphQLCall[]> {
      calls = []
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      await engine.refreshCurrentView('focus')
      return calls.filter((c) => c.kind === 'items' || c.kind === 'content')
    }
    /** Holds the next board read open until `release` is called, with the data as it was then. */
    function holdNextBoardRead(): { started: Promise<void>; release: () => void } {
      const inner = globalThis.fetch
      let release = (): void => {}
      let markStarted = (): void => {}
      const started = new Promise<void>((r) => (markStarted = r))
      const gate = new Promise<void>((r) => (release = r))
      let held = false
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const res = await inner(url, init)
        if (!held && String(init?.body).includes('node(id: $projectId)')) {
          held = true
          markStarted()
          await gate
        }
        return res
      })
      return { started, release }
    }

    beforeEach(() => {
      Object.assign(remoteItemsByProject.PVT_A[0].content, structuredClone(CONTENT_FIELDS))
      remoteItemsByProject.PVT_A.push(makeRemoteItem('PVT_A', 2, 'Second', { statusName: 'Todo' }))
    })

    it('spends one request on a board where nothing changed', async () => {
      await openBoard()
      expect(await refresh()).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
      expect(stored('PVTI_PVT_A_1')).toMatchObject({ body: 'Details', title: 'Alpha task' })
    })

    it('takes status and priority from the index and reads content only for the issue that changed', async () => {
      await openBoard()
      const [first, second] = remoteItemsByProject.PVT_A
      first.status = { optionId: 'OPT_Done', name: 'Done' }
      first.priority = { optionId: 'OPT_High', name: 'High' }
      Object.assign(second.content, { title: 'Second, renamed', body: 'New text', updatedAt: '2026-12-08T05:00:00Z' })
      expect(await refresh()).toEqual([
        { kind: 'items', projectId: 'PVT_A' },
        { kind: 'content', ids: ['I_PVT_A_2'] }
      ])
      expect(stored('PVTI_PVT_A_1')).toMatchObject({ statusName: 'Done', priorityName: 'High', body: 'Details' })
      expect(stored('PVTI_PVT_A_2')).toMatchObject({ title: 'Second, renamed', body: 'New text' })
    })

    it('ends with the same cards as a full read', async () => {
      await openBoard()
      const items = remoteItemsByProject.PVT_A
      items.splice(1, 1)
      Object.assign(items[0].content, { body: 'Edited', state: 'CLOSED', stateReason: 'COMPLETED', updatedAt: '2026-12-08T06:00:00Z' })
      const added = makeRemoteItem('PVT_A', 3, 'Third')
      Object.assign(added.content, structuredClone(CONTENT_FIELDS))
      items.push(added)
      await refresh()
      const incremental = db.listIssues().filter((i) => i.projectId === 'PVT_A')

      nowMs += FULL_BOARD_READ_INTERVAL_MS
      expect(await refresh()).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
      expect(incremental.map((i) => i.number).sort()).toEqual([1, 3])
      expect(db.listIssues().filter((i) => i.projectId === 'PVT_A')).toEqual(incremental)
    })

    it.each(['still queued', 'already saved'])('never lets a read that began earlier undo an edit (%s)', async (when) => {
      await openBoard()
      const { started, release } = holdNextBoardRead()
      const reading = refresh()
      await started
      if (when === 'still queued') vi.spyOn(engine, 'flushOutbox').mockResolvedValue()
      engine.updateIssuePriority({
        projectId: 'PVT_A',
        projectItemId: 'PVTI_PVT_A_1',
        issueId: 'I_PVT_A_1',
        priorityOptionId: 'OPT_Urgent',
        priorityName: 'Urgent'
      })
      if (when === 'already saved') await vi.waitFor(() => expect(stored('PVTI_PVT_A_1').pendingSync).toBe(false))
      release()
      await reading
      expect(stored('PVTI_PVT_A_1').priorityName).toBe('Urgent')
    })

    it('keeps a card protected until every edit of it is saved', async () => {
      await openBoard()
      const inner = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (String(init?.body).includes('OPT_Urgent')) return new Response('Server hiccup', { status: 500 })
        return await inner(url, init)
      })
      db.setProjectDefaultRepo('PVT_A', 'R_1', 'alice/demo')
      vi.spyOn(db, 'listProjects').mockImplementation(() =>
        RailDatabase.prototype.listProjects.call(db).map((p) => ({ ...p, priorityFieldId: 'FLD_PRIORITY' }))
      )
      const target = { projectId: 'PVT_A', projectItemId: 'PVTI_PVT_A_1', issueId: 'I_PVT_A_1' }
      engine.updateIssueStatus({ ...target, statusOptionId: 'OPT_Todo', statusName: 'Todo' })
      engine.updateIssuePriority({ ...target, priorityOptionId: 'OPT_Urgent', priorityName: 'Urgent' })
      await engine.flushOutbox()
      expect(engine.getSnapshot().syncStatus.pendingOutbox).toBe(1)
      await refresh()
      expect(stored('PVTI_PVT_A_1')).toMatchObject({ pendingSync: true, priorityName: 'Urgent' })
    })

    it('tries a changed board again when reading its cards was cut short', async () => {
      await openBoard()
      engine.setActiveContext({ activeNav: 'all_active', projectId: null }, { triggerImmediateSync: false })
      remoteProjects = [
        makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
        makeRemoteProject('PVT_B', 2, '2026-12-08T02:00:00Z'),
        makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
      ]
      remoteItemsByProject.PVT_B[0].status = { optionId: 'OPT_Done', name: 'Done' }
      nextItemsErrorByProject.PVT_B = { status: 403, body: 'API rate limit already exceeded' }
      await refresh()
      expect(stored('PVTI_PVT_B_1').statusName).not.toBe('Done')
      nowMs += 10 * 60_000
      expect(await refresh()).toEqual([{ kind: 'items', projectId: 'PVT_B' }])
      expect(stored('PVTI_PVT_B_1').statusName).toBe('Done')
      expect(await refresh()).toEqual([])
    })

    it('follows blockers: from the index on this board, by reading again when they are elsewhere', async () => {
      const [first, second] = remoteItemsByProject.PVT_A
      const blockedBy = (id: string) => ({
        blockedBy: { pageInfo: { hasNextPage: false }, nodes: [{ id, number: 2, title: 'Blocker', state: 'OPEN' }] }
      })
      Object.assign(first.content, blockedBy(second.content.id))
      await openBoard()
      second.content.state = 'CLOSED'
      expect(await refresh()).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
      expect(JSON.parse(stored('PVTI_PVT_A_1').blockedByJson!)).toMatchObject([{ state: 'CLOSED' }])

      Object.assign(first.content, blockedBy('I_ELSEWHERE'), { updatedAt: '2026-12-08T07:00:00Z' })
      await refresh()
      expect((await refresh()).at(-1)).toEqual({ kind: 'content', ids: ['I_PVT_A_1'] })
    })

    it('does not drop cards when the pages of an index do not add up', () => {
      db.replaceProjectIssues('PVT_A', [{ ...makeStoredIssue(), projectItemId: 'KEEP' }])
      db.applyProjectIndex('PVT_A', [], { since: db.getLocalRevision(), complete: false })
      expect(db.listIssues().map((i) => i.projectItemId)).toContain('KEEP')
      db.applyProjectIndex('PVT_A', [], { since: db.getLocalRevision(), complete: true })
      expect(db.listIssues().map((i) => i.projectItemId)).not.toContain('KEEP')
    })
  })

  describe('when to refresh', () => {
    const onProject = (projectId: string): void =>
      engine.setActiveContext({ activeNav: 'project', projectId }, { triggerImmediateSync: false })
    const boards = (): string[] => calls.filter((c) => c.kind === 'items').map((c) => c.projectId!)
    /** Every response from now on reports this much of the hourly quota as left. */
    function setRemaining(remaining: number): void {
      const inner = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const res = await inner(url, init)
        const headers = new Headers(res.headers)
        headers.set('x-ratelimit-limit', '5000')
        headers.set('x-ratelimit-remaining', String(remaining))
        headers.set('x-ratelimit-reset', String(Math.floor(nowMs / 1000) + 3000))
        return new Response(res.body, { status: res.status, headers })
      })
    }

    it('reads the board on screen once at launch, however many triggers fire meanwhile', async () => {
      onProject('PVT_A')
      await engine.start()
      calls = []
      const relaunched = new RailSyncEngine(db, () => 'dark')
      const launch = relaunched.start()
      // The window gets focus before the renderer has said which project it shows.
      const focused = relaunched.refreshCurrentView('focus')
      relaunched.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await Promise.all([launch, focused, relaunched.refreshCurrentView('focus')])
      // The last one looks for boards made while Rail was closed.
      expect(calls.map((c) => c.kind)).toEqual(['viewer', 'items', 'prs', 'projects'])
      relaunched.stopBackgroundSync()
    })

    it('reads a new account\'s board once, not once for the catalog and once for the view', async () => {
      onProject('PVT_A')
      await engine.start()
      expect(boards().sort()).toEqual(['PVT_A', 'PVT_B', 'PVT_C'])
    })

    it('joins a read already under way, but reads again after a change that needs fresh data', async () => {
      onProject('PVT_A')
      await engine.start()
      calls = []
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      const catalog = engine.syncAccountCatalog('alice')
      await vi.waitFor(() => expect(boards()).toEqual(['PVT_A']))
      await Promise.all([catalog, engine.refreshCurrentView('focus')])
      expect(boards()).toEqual(['PVT_A'])

      calls = []
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      const focus = engine.refreshCurrentView('focus')
      await vi.waitFor(() => expect(boards()).toEqual(['PVT_A']))
      // What a merge does once GitHub confirmed it.
      await Promise.all([focus, engine.syncProject('PVT_A', { force: true, bypassCooldown: true })])
      expect(boards()).toEqual(['PVT_A', 'PVT_A'])
    })

    it('polls only while the window can be seen, and catches up when it reappears', async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
      try {
        onProject('PVT_A')
        await engine.start()
        engine.startBackgroundSync()
        const syncing: boolean[] = []
        const off = engine.onSnapshot((snap) => syncing.push(snap.syncStatus.syncing))
        const pass = async (): Promise<void> => {
          calls = []
          nowMs += POLL_INTERVAL_MS
          vi.advanceTimersByTime(POLL_INTERVAL_MS)
          await new Promise((r) => setTimeout(r, 20))
        }
        await pass()
        expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
        // Quiet: the Sync button does not spin for a background check.
        expect(syncing).not.toContain(true)
        off()

        engine.setWindowVisible(false)
        await pass()
        expect(calls).toEqual([])

        engine.setWindowVisible(true)
        await vi.waitFor(() => expect(boards()).toEqual(['PVT_A']))
        expect(db.summarizeApiUsage('alice', 0).map((r) => r.source)).toContain('poll')
      } finally {
        engine.stopBackgroundSync()
        vi.useRealTimers()
      }
    })

    it('slows down below half of the quota', async () => {
      setRemaining(2000)
      onProject('PVT_A')
      await engine.start()
      expect(engine.getSnapshot().syncStatus.budgetTier).toBe('saving')
      calls = []
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      expect(await engine.refreshCurrentView('focus')).toMatchObject({ status: 'cooldown' })
      expect(await engine.refreshCurrentView('poll')).toMatchObject({ status: 'cooldown' })
      nowMs += SAVING_REFRESH_INTERVAL_MS
      expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
      expect(boards()).toEqual(['PVT_A'])
    })

    it('below a fifth, lets through only edits, manual refreshes and boards never opened', async () => {
      setRemaining(500)
      onProject('PVT_A')
      await engine.start()
      db.replaceProjectIssues('PVT_B', [])
      vi.spyOn(db, 'listProjects').mockImplementation(() =>
        RailDatabase.prototype.listProjects.call(db).map((p) => (p.id === 'PVT_B' ? { ...p, syncedAt: null } : p))
      )
      calls = []
      nowMs += 10 * 60_000
      for (const trigger of ['focus', 'nav_switch', 'poll'] as const) {
        expect(await engine.refreshCurrentView(trigger)).toEqual({ status: 'cooldown' })
      }
      engine.setActiveContext({ activeNav: 'all_active', projectId: null }, { triggerImmediateSync: false })
      expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'cooldown' })
      expect(calls).toEqual([])

      onProject('PVT_B')
      expect(await engine.refreshCurrentView('nav_switch')).toEqual({ status: 'refreshed' })
      onProject('PVT_A')
      engine.updateIssueContent({ projectItemId: 'PVTI_PVT_A_1', issueId: 'I_PVT_A_1', title: 'Edit', body: '' })
      await engine.flushOutbox()
      expect(calls.some((c) => c.kind === 'other')).toBe(true)
      expect(await engine.refreshCurrentView('manual')).toEqual({ status: 'refreshed' })
      expect(boards()).toEqual(['PVT_B', 'PVT_A'])

      // The quota window is over: back to normal without having to ask GitHub first.
      nowMs += 60 * 60_000
      expect(engine.getSnapshot().syncStatus.budgetTier).toBe('normal')
    })

    it('waits out a burst limit for as long as GitHub says, not until the hourly reset', async () => {
      onProject('PVT_A')
      await engine.start()
      nextItemsErrorByProject.PVT_A = {
        status: 403,
        body: 'You have exceeded a secondary rate limit',
        headers: { 'retry-after': '60', 'x-ratelimit-remaining': '4200', 'x-ratelimit-reset': String(nowMs / 1000 + 3000) }
      }
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
      expect(await engine.refreshCurrentView('manual')).toEqual({ status: 'rate_limited', retryAt: nowMs + 60_000 })
    })

    it('keeps waiting after a restart, then resumes', async () => {
      onProject('PVT_A')
      await engine.start()
      const resetEpochSec = Math.floor(nowMs / 1000) + 2400
      nextItemsErrorByProject.PVT_A = {
        status: 403,
        body: 'API rate limit already exceeded',
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(resetEpochSec) }
      }
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
      await engine.refreshCurrentView('manual')
      engine.stopBackgroundSync()

      calls = []
      const relaunched = new RailSyncEngine(db, () => 'dark')
      relaunched.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await relaunched.start()
      await relaunched.refreshCurrentView('manual')
      expect(calls).toEqual([])
      expect(relaunched.getSnapshot().syncStatus.rateLimits).toEqual([{ login: 'alice', retryAt: resetEpochSec * 1000 + 2_000 }])

      nowMs = resetEpochSec * 1000 + 3_000
      expect(await relaunched.refreshCurrentView('manual')).toEqual({ status: 'refreshed' })
      expect(db.listPausedAccounts()).toEqual([])
      relaunched.stopBackgroundSync()
    })

    it('ignores a stored pause that only a changed clock can explain', async () => {
      db.setAccountPausedUntil('alice', nowMs + 5 * 60 * 60_000)
      const relaunched = new RailSyncEngine(db, () => 'dark')
      expect(relaunched.getSnapshot().syncStatus.rateLimits).toEqual([])
      relaunched.stopBackgroundSync()
    })

    it('publishes when each board was last read', async () => {
      onProject('PVT_A')
      await engine.start()
      const readAt = new Date(nowMs).toISOString()
      expect(engine.getSnapshot().projects.find((p) => p.id === 'PVT_A')?.syncedAt).toBe(readAt)
      nextItemsErrorByProject.PVT_A = { status: 500, body: 'Server hiccup' }
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      await engine.refreshCurrentView('focus')
      expect(engine.getSnapshot().projects.find((p) => p.id === 'PVT_A')?.syncedAt).toBe(readAt)
    })
  })

  describe('the boards of one account', () => {
    const kinds = (): string[] => calls.map((c) => c.kind)
    const boards = (): string[] => calls.filter((c) => c.kind === 'items').map((c) => c.projectId!)
    const accountState = (login = 'alice') =>
      engine.getSnapshot().syncStatus.accountSync.find((a) => a.login === login)
    const titles = (): string[] => db.listProjects().map((p) => p.id).sort()

    function setRemaining(remaining: number): void {
      const inner = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const res = await inner(url, init)
        const headers = new Headers(res.headers)
        headers.set('x-ratelimit-limit', '5000')
        headers.set('x-ratelimit-remaining', String(remaining))
        headers.set('x-ratelimit-reset', String(Math.floor(nowMs / 1000) + 3000))
        return new Response(res.body, { status: res.status, headers })
      })
    }

    function addBoardOnGitHub(id: string): void {
      remoteProjects = [makeRemoteProject(id, 9, '2026-12-09T00:00:00Z'), ...remoteProjects]
      remoteItemsByProject[id] = [makeRemoteItem(id, 1, `${id} task`)]
    }

    beforeEach(async () => {
      engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await engine.start()
      calls = []
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
    })

    describe('synced by hand', () => {
      it('reads the list and the board on screen when nothing changed', async () => {
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed' })
        expect(calls).toEqual([{ kind: 'projects' }, { kind: 'items', projectId: 'PVT_A' }])
      })

      it('loads new boards and boards that changed, and leaves the others and closed ones alone', async () => {
        addBoardOnGitHub('PVT_NEW')
        remoteProjects = remoteProjects.map((p) => (p.id === 'PVT_B' ? { ...p, updatedAt: '2026-12-09T00:00:00Z' } : p))
        remoteProjects.push(makeRemoteProject('PVT_OLD', 8, '2026-12-09T00:00:00Z', true))
        await engine.syncAccount('alice')
        expect(boards()).toEqual(['PVT_A', 'PVT_NEW', 'PVT_B'])
        expect(db.listIssues().some((i) => i.title === 'PVT_NEW task')).toBe(true)
        expect(calls.filter((c) => c.kind === 'repos')).toEqual([])
      })

      it('shares one run between repeated presses, then waits before the next', async () => {
        const seen: boolean[] = []
        const header: boolean[] = []
        const off = engine.onSnapshot((s) => {
          seen.push(s.syncStatus.accountSync[0].syncing)
          header.push(s.syncStatus.syncing)
        })
        await Promise.all([engine.syncAccount('alice'), engine.syncAccount('alice'), engine.syncAccount('alice')])
        off()
        expect(kinds().filter((k) => k === 'projects')).toHaveLength(1)
        expect(seen[0]).toBe(true)
        expect(seen.at(-1)).toBe(false)
        expect(header).not.toContain(true)
        expect(accountState()).toMatchObject({ syncing: false, readyAt: nowMs + CATALOG_MANUAL_COOLDOWN_MS })

        calls = []
        nowMs += CATALOG_MANUAL_COOLDOWN_MS - 1_000
        expect(await engine.syncAccount('alice')).toEqual({ status: 'cooldown', cooldownRemainingSec: 1 })
        expect(calls).toEqual([])
        nowMs += 1_000
        expect(accountState()?.readyAt).toBeNull()
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed' })
      })

      it('builds on a background check instead of reading the list twice', async () => {
        nowMs += CATALOG_POLL_MIN_AGE_MS
        remoteProjects = remoteProjects.map((p) => (p.id === 'PVT_B' ? { ...p, updatedAt: '2026-12-09T00:00:00Z' } : p))
        const poll = engine.refreshCurrentView('poll')
        await vi.waitFor(() => expect(kinds()).toContain('projects'))
        await Promise.all([poll, engine.syncAccount('alice')])
        expect(kinds().filter((k) => k === 'projects')).toHaveLength(1)
        // The background check leaves a known board alone; the press still brings it up to date.
        expect(boards()).toContain('PVT_B')
      })

      it('builds on an overview refresh already under way', async () => {
        engine.setActiveContext({ activeNav: 'all_active', projectId: null }, { triggerImmediateSync: false })
        nowMs += OVERVIEW_SYNC_COOLDOWN_MS
        addBoardOnGitHub('PVT_NEW')
        const overview = engine.refreshCurrentView('focus')
        await vi.waitFor(() => expect(kinds()).toContain('projects'))
        await Promise.all([overview, engine.syncAccount('alice')])
        expect(calls.filter((c) => c.kind === 'projects' || c.kind === 'items')).toEqual([
          { kind: 'projects' },
          { kind: 'items', projectId: 'PVT_NEW' }
        ])
      })

      it('reads only the list when little quota is left, and says what it skipped', async () => {
        setRemaining(500)
        addBoardOnGitHub('PVT_NEW')
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed', boardsSkipped: 1 })
        expect(calls).toEqual([{ kind: 'projects' }])
        expect(titles()).toContain('PVT_NEW')
        expect(accountState()?.budgetTier).toBe('critical')

        // Opening the board still loads it.
        engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_NEW' }, { triggerImmediateSync: true })
        await vi.waitFor(() => expect(boards()).toEqual(['PVT_NEW']))
      })

      it('stops reading boards once the first ones used up what was left', async () => {
        addBoardOnGitHub('PVT_N1')
        addBoardOnGitHub('PVT_N2')
        const inner = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
          const res = await inner(url, init)
          if (boards().includes('PVT_N2')) {
            const headers = new Headers(res.headers)
            headers.set('x-ratelimit-limit', '5000')
            headers.set('x-ratelimit-remaining', '900')
            headers.set('x-ratelimit-reset', String(Math.floor(nowMs / 1000) + 3000))
            return new Response(res.body, { status: res.status, headers })
          }
          return res
        })
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed', boardsSkipped: 1 })
        expect(boards()).toEqual(['PVT_A', 'PVT_N2'])
      })

      it('makes no request while rate limited, and gives the recovery time', async () => {
        nextItemsErrorByProject.PVT_A = { status: 429, body: 'rate limit', headers: { 'retry-after': '600' } }
        const retryAt = nowMs + 600_000
        expect(await engine.syncAccount('alice')).toEqual({ status: 'rate_limited', retryAt })
        calls = []
        nowMs += CATALOG_MANUAL_COOLDOWN_MS
        expect(await engine.syncAccount('alice')).toEqual({ status: 'rate_limited', retryAt })
        expect(calls).toEqual([])
      })

      it('can be tried again at once after a failure, and carries on with the other boards', async () => {
        nextItemsErrorByProject.PVT_A = { status: 500, body: 'Server hiccup' }
        addBoardOnGitHub('PVT_NEW')
        expect(await engine.syncAccount('alice')).toEqual({ status: 'error' })
        expect(boards()).toEqual(['PVT_A', 'PVT_NEW'])
        expect(accountState()).toMatchObject({ syncing: false, readyAt: null })
        calls = []
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed' })
        // The list is seconds old, so it is not read again.
        expect(kinds()).not.toContain('projects')
      })

      it('reports a lost connection or an expired sign-in on that account', async () => {
        const online = globalThis.fetch
        vi.stubGlobal('fetch', async () => new Response('Bad credentials', { status: 401 }))
        expect(await engine.syncAccount('alice')).toEqual({ status: 'error' })
        expect(engine.getSnapshot().syncStatus.accountErrors.alice).toContain('401')
        vi.stubGlobal('fetch', online)
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed' })
        expect(engine.getSnapshot().syncStatus.accountErrors).toEqual({})
      })

      it('keeps an edit that is still waiting to be sent', async () => {
        const inner = globalThis.fetch
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
          String(init.body).includes('mutation') ? new Response('', { status: 503 }) : await inner(url, init)
        )
        engine.updateIssueContent({ projectItemId: 'PVTI_PVT_A_1', issueId: 'I_PVT_A_1', title: 'My edit', body: '' })
        await engine.syncAccount('alice')
        expect(db.listIssues().find((i) => i.projectItemId === 'PVTI_PVT_A_1')?.title).toBe('My edit')
        expect(boards()).toEqual(['PVT_A'])
        expect(engine.getSnapshot().syncStatus.pendingOutbox).toBe(1)
      })

      it('treats two accounts apart: own list, own progress, own wait', async () => {
        db.upsertAccount({ login: 'bob', nodeId: 'U_bob', avatarUrl: '', source: 'pat', patToken: 'pat_bob', enabled: true })
        const inner = globalThis.fetch
        const lists: string[] = []
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
          const { query } = JSON.parse(String(init.body)) as { query: string }
          if (!query.includes('projectsV2(first: 50')) return await inner(url, init)
          const isBob = String((init.headers as Record<string, string>).Authorization).includes('pat_bob')
          lists.push(isBob ? 'bob' : 'alice')
          return isBob
            ? Response.json({ data: { viewer: { projectsV2: { nodes: [makeRemoteProject('PVT_BOB', 1, '2026-12-09T00:00:00Z')] } } } })
            : await inner(url, init)
        })
        const both = Promise.all([engine.syncAccount('alice'), engine.syncAccount('bob')])
        expect([accountState('alice')?.syncing, accountState('bob')?.syncing]).toEqual([true, true])
        expect(await both).toEqual([{ status: 'refreshed' }, { status: 'refreshed' }])
        expect(lists.sort()).toEqual(['alice', 'bob'])
        expect(db.listProjects().find((p) => p.id === 'PVT_BOB')?.accountLogin).toBe('bob')
        expect(titles()).toContain('PVT_A')
      })

      it('counts what it spends as account sync', async () => {
        await engine.syncAccount('alice')
        expect(db.summarizeApiUsage('alice', 0).map((r) => r.source)).toContain('account')
      })
    })

    describe('found while a project is on screen', () => {
      it('looks for new boards on the timer, but not on every round', async () => {
        addBoardOnGitHub('PVT_NEW')
        remoteProjects = remoteProjects.map((p) => (p.id === 'PVT_B' ? { ...p, updatedAt: '2026-12-09T00:00:00Z' } : p))
        nowMs += POLL_INTERVAL_MS
        await engine.refreshCurrentView('poll')
        expect(kinds()).not.toContain('projects')

        nowMs += CATALOG_POLL_MIN_AGE_MS
        calls = []
        await engine.refreshCurrentView('poll')
        // The new board is loaded; the known one that changed waits until it is opened.
        expect(calls.filter((c) => c.kind !== 'prs')).toEqual([
          { kind: 'items', projectId: 'PVT_A' },
          { kind: 'projects' },
          { kind: 'items', projectId: 'PVT_NEW' }
        ])
        calls = []
        nowMs += POLL_INTERVAL_MS
        await engine.refreshCurrentView('poll')
        expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
      })

      it('looks sooner when the window gets focus, also from the pull requests', async () => {
        addBoardOnGitHub('PVT_NEW')
        engine.setActiveContext({ activeNav: 'pull_requests', projectId: null }, { triggerImmediateSync: false })
        nowMs += CATALOG_FOCUS_MIN_AGE_MS
        await engine.refreshCurrentView('focus')
        expect(titles()).toContain('PVT_NEW')
      })

      it('looks less often below half of the quota, for the list alone, and not at all below a fifth', async () => {
        setRemaining(2000)
        await engine.refreshCurrentView('manual')
        addBoardOnGitHub('PVT_NEW')
        nowMs += CATALOG_SAVING_MIN_AGE_MS - MANUAL_REFRESH_COOLDOWN_MS - 1_000
        calls = []
        await engine.refreshCurrentView('focus')
        expect(kinds()).not.toContain('projects')
        nowMs += 1_000
        await engine.refreshCurrentView('focus')
        expect(kinds()).toContain('projects')
        expect(boards()).not.toContain('PVT_NEW')
        expect(titles()).toContain('PVT_NEW')

        setRemaining(500)
        nowMs += MANUAL_REFRESH_COOLDOWN_MS
        await engine.refreshCurrentView('manual')
        calls = []
        nowMs += 40 * 60_000
        await engine.refreshCurrentView('poll')
        expect(calls).toEqual([])
      })
    })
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
    const { issues } = await readBoard(
      'test-token',
      { id: 'PVT_A', accountLogin: 'alice', statusFieldId: null, priorityFieldId: null },
      'full'
    )
    expect(fetchStub).toHaveBeenCalledTimes(2)
    expect(JSON.parse(issues[0].blockedByJson ?? 'null')).toMatchObject([{ id: 'I_BLOCKER', state: 'OPEN' }])
    expect(issues.slice(1).map((issue) => issue.blockedByJson)).toEqual(['null', 'null'])
  } finally {
    vi.unstubAllGlobals()
  }
})
