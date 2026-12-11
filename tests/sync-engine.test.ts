import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import initSqlJs from 'sql.js'
import { RailDatabase } from '../src/main/db'
import { fetchIssueDetails, fetchProjectItems } from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'
import { GitHubRequestDeferred, GitHubRequestGate } from '../src/main/github-request-gate'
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
  let changes: Array<{ id: string; updatedAt: string; closed?: boolean; login?: string }>
  let hints: LocalCompletionHint[]
  let calls: string[]
  let boardResponse: ((id: string) => Promise<Response | undefined>) | null
  let prFailure: string | null
  let prResponse: ((repo: string) => Response | undefined) | null
  let mutations: string[]
  let mutationVariables: Array<Record<string, unknown>>
  let writeResponse: ((query: string, variables: Record<string, unknown>) => Response | Promise<Response>) | null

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

  function seed(
    ids: string[], updatedAt = iso(clock - RECENT_PROJECT_MS - 60_000), login = 'alice',
    closedIds: string[] = []
  ) {
    db.upsertAccount({ login, nodeId: `USER_${login}`, source: 'pat', patToken: `test-${login}`, enabled: true })
    db.replaceAccountProjects(login, ids.map((id, index) => ({
      id, number: index + 1, title: id, shortDescription: '', closed: closedIds.includes(id),
      url: `https://github.com/users/${login}/projects/${index + 1}`,
      statusFieldId: 'FIELD_STATUS', priorityFieldId: 'FIELD_PRIORITY', updatedAt, fields: []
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
    prResponse = null
    mutations = []
    mutationVariables = []
    writeResponse = null
    engine = newEngine()

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body)) as {
        query: string; variables: Record<string, unknown> & { projectId?: string; owner?: string; name?: string }
      }
      const login = new Headers(init.headers).get('authorization')?.replace('bearer test-', '')
      if (query.trimStart().startsWith('mutation')) {
        const operation = query.match(/(createIssue|addComment|addProjectV2ItemById|updateIssue|updateProjectV2ItemFieldValue|closeIssue)\(input:/)?.[1] ?? 'other'
        mutations.push(operation)
        mutationVariables.push(variables)
        if (writeResponse) return await writeResponse(query, variables)
        if (operation === 'addComment') return commentResponse(String(variables.body), String(variables.subjectId))
        return Response.json({ data: { updateIssue: { issue: { id: 'I_A_1' } } } })
      }
      if (query.includes('nodes { id updatedAt closed }')) {
        calls.push(`probe:${login}`)
        const nodes = changes.filter((change) => !change.login || change.login === login)
          .map(({ id, updatedAt, closed = false }) => ({ id, updatedAt, closed }))
        return Response.json({ data: { viewer: { projectsV2: { nodes } } } })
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
        const response = prResponse?.(repo)
        if (response) return response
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

  function commentResponse(body: string, issueId: string): Response {
    return Response.json({ data: { addComment: { commentEdge: { node: {
      id: issueId === 'I_A_1' ? 'COMMENT_REMOTE' : `COMMENT_${issueId}`, body, url: 'https://github.com/alice/a/issues/1#issuecomment-1',
      createdAt: iso(clock), updatedAt: iso(clock), author: { login: 'alice', avatarUrl: '' }
    } } } } })
  }

  it.each(['project', 'all_active'] as const)('delivers an offline edit when connectivity returns in %s', async (view) => {
    seed(['A'])
    await enter('A')
    calls.length = 0
    online = false
    if (view === 'all_active') engine.setActiveContext({ activeNav: view, projectId: 'A' })
    engine.updateIssueContent({ projectItemId: 'PVTI_A_1', issueId: 'I_A_1', title: 'Offline edit' })
    await engine.syncScheduled()
    expect(mutations).toEqual([])
    expect(db.listOutbox()).toMatchObject([{ deliveryState: 'queued', attempts: 0 }])
    expect(db.listIssues()[0].title).toBe('Offline edit')

    online = true
    clock += 5_000
    await Promise.all([engine.syncScheduled(), engine.syncScheduled(), engine.flushOutbox('alice')])
    expect(mutations).toEqual(['updateIssue'])
    expect(db.countOutbox()).toBe(0)
    expect(detailCalls()).toEqual([])
    clock += 5_000
    await engine.syncScheduled()
    expect(mutations).toEqual(['updateIssue'])
  })

  it('recovers an unrelated comment after migrating and reopening a blocked offline queue', async () => {
    seed(['A'])
    await enter('A')
    online = false
    const local = engine.createIssue({
      accountLogin: 'alice', projectId: 'A', repoId: 'R_1', repoNameWithOwner: 'alice/a', title: 'Offline issue A'
    })
    const dependent = engine.addComment('alice', local.issueId, 'Preserve comment B exactly')
    engine.addComment('alice', 'I_A_1', 'Unrelated comment C')
    const [a, b] = db.listOutbox()
    db.close()

    const path = join(root, 'rail.db')
    const SQL = await initSqlJs()
    const legacy = new SQL.Database(readFileSync(path))
    legacy.run('ALTER TABLE outbox DROP COLUMN retry_at')
    legacy.run('ALTER TABLE outbox DROP COLUMN delivery_state')
    legacy.run('UPDATE outbox SET attempts = 1 WHERE id = ?', [a.id])
    writeFileSync(path, Buffer.from(legacy.export()))
    legacy.close()
    db = new RailDatabase(path)
    await db.init()
    engine = newEngine()
    expect(db.listOutbox()[0]).toMatchObject({ id: a.id, deliveryState: 'needs_review' })
    await engine.syncScheduled()
    expect(mutations).toEqual([])

    online = true
    const start = clock
    for (const elapsed of [0, 60_000, 180_000, 420_000]) {
      clock = start + elapsed
      await engine.syncScheduled()
    }

    expect(mutations).toEqual(['addComment'])
    expect(mutationVariables).toEqual([{ subjectId: 'I_A_1', body: 'Unrelated comment C' }])
    expect(db.listIssueComments('I_A_1')).toMatchObject([{ id: 'COMMENT_REMOTE' }])
    expect(db.listIssueComments(local.issueId)).toMatchObject([{ id: dependent.id, body: 'Preserve comment B exactly' }])
    expect(db.listOutbox()).toMatchObject([
      { id: a.id, payloadJson: a.payloadJson, deliveryState: 'needs_review' },
      { id: b.id, payloadJson: b.payloadJson, deliveryState: 'waiting_dependency', attempts: 0 }
    ])
    expect(engine.getSnapshot().syncStatus.outboxAttention).toMatchObject([
      { id: a.id, accountLogin: 'alice', opType: 'create_issue', state: 'needs_review', issueTitle: 'Offline issue A' },
      { id: b.id, accountLogin: 'alice', opType: 'add_comment', state: 'waiting_dependency', issueTitle: 'Offline issue A' }
    ])
  })

  it('rebinds dependencies only after a confirmed create and preserves the pending comment through a cache refresh', async () => {
    seed(['A'])
    await enter('A')
    online = false
    const input = { accountLogin: 'alice', projectId: 'A', repoId: 'R_1', repoNameWithOwner: 'alice/a' }
    const local = engine.createIssue({ ...input, title: 'Parent' })
    const body = `Keep this literal text: ${local.issueId}`
    const comment = engine.addComment('alice', local.issueId, body)
    engine.updateIssueContent({ projectItemId: local.projectItemId, issueId: local.issueId, title: 'Edited parent' })
    engine.updateIssueAssignees({
      projectId: 'A', projectItemId: local.projectItemId, issueId: local.issueId, assignees: [{ login: 'alice', avatarUrl: '' }]
    })
    engine.updateIssuePriority({
      projectId: 'A', projectItemId: local.projectItemId, issueId: local.issueId, priorityOptionId: 'P1', priorityName: 'High'
    })
    engine.updateIssueStatus({
      projectId: 'A', projectItemId: local.projectItemId, issueId: local.issueId,
      statusOptionId: 'DONE', statusName: 'Done'
    })
    engine.createIssue({ ...input, title: 'Child', parentIssueId: local.issueId })
    const [a] = db.listOutbox()
    const due = clock + 60_000
    db.setOutboxDelivery(a.id, 'queued', { retryAt: due })
    online = true
    await engine.syncScheduled()
    expect(mutations).toEqual([])
    expect(db.listOutbox().slice(1).map((op) => op.deliveryState)).toEqual(Array(6).fill('waiting_dependency'))

    let throttle = true
    writeResponse = (query, variables) => {
      if (query.includes('createIssue(input:')) {
        const id = variables.title === 'Parent' ? 'PARENT' : 'CHILD'
        return Response.json({ data: { createIssue: { issue: {
          id: `I_${id}`, number: id === 'PARENT' ? 2 : 3,
          url: `https://github.com/alice/a/issues/${id === 'PARENT' ? 2 : 3}`,
          projectItems: { nodes: [{ id: `ITEM_${id}`, project: { id: 'A' } }] }
        } } } })
      }
      if (query.includes('addComment(input:')) return throttle
        ? Response.json({ message: 'Too many requests' }, { status: 429, headers: { 'retry-after': '2400' } })
        : commentResponse(String(variables.body), String(variables.subjectId))
      return Response.json({ data: {} })
    }
    clock = due
    await engine.syncScheduled()
    expect(mutations).toEqual(['createIssue', 'addComment'])
    expect(db.listIssues()).toEqual(expect.arrayContaining([
      expect.objectContaining({ issueId: 'I_PARENT', projectItemId: 'ITEM_PARENT', title: 'Edited parent', pendingSync: true }),
      expect.objectContaining({ title: 'Child', parentIssueId: 'I_PARENT' })
    ]))
    db.replaceIssueComments('I_PARENT', [])
    expect(db.listIssueComments('I_PARENT')).toMatchObject([{ id: comment.id, body }])
    expect(db.listIssueComments(local.issueId)).toEqual([])
    expect(db.listOutbox().every((op) => op.deliveryState === 'queued')).toBe(true)
    throttle = false
    clock = due + 40 * 60_000 - 1
    await engine.syncScheduled()
    expect(mutations).toEqual(['createIssue', 'addComment'])
    clock += 1
    await engine.syncScheduled()
    expect(mutations).toEqual([
      'createIssue', 'addComment', 'addComment', 'updateIssue', 'updateIssue',
      'updateProjectV2ItemFieldValue', 'updateProjectV2ItemFieldValue', 'closeIssue', 'createIssue'
    ])
    expect(mutationVariables).toMatchObject([
      { title: 'Parent', parentIssueId: null },
      { subjectId: 'I_PARENT', body },
      { subjectId: 'I_PARENT', body },
      { id: 'I_PARENT', title: 'Edited parent' },
      { id: 'I_PARENT', assigneeIds: ['USER_alice'] },
      { itemId: 'ITEM_PARENT', fieldId: 'FIELD_PRIORITY' },
      { itemId: 'ITEM_PARENT', fieldId: 'FIELD_STATUS' },
      { issueId: 'I_PARENT' },
      { title: 'Child', parentIssueId: 'I_PARENT' }
    ])
    expect(db.listIssueComments('I_PARENT')).toMatchObject([{ id: 'COMMENT_I_PARENT', body }])
    expect(db.countOutbox()).toBe(0)
  })

  it('lets another issue proceed while a legacy project-item edit preserves issue order', async () => {
    seed(['A', 'B'])
    await enter('A')
    await enter('B')
    online = false
    const edit = db.enqueueOutbox('alice', 'update_priority', {
      projectId: 'A', projectItemId: 'PVTI_A_1', priorityFieldId: 'FIELD_PRIORITY', priorityOptionId: 'P1'
    })
    const due = clock + 60_000
    db.setOutboxDelivery(edit, 'queued', { retryAt: due })
    engine.addComment('alice', 'I_A_1', 'Follows the priority edit')
    engine.addComment('alice', 'I_B_1', 'Independent issue')
    online = true
    await engine.syncScheduled()
    expect(mutationVariables).toEqual([{ subjectId: 'I_B_1', body: 'Independent issue' }])
    clock = due
    await engine.syncScheduled()
    expect(mutations).toEqual(['addComment', 'updateProjectV2ItemFieldValue', 'addComment'])
    expect(mutationVariables[2]).toMatchObject({ subjectId: 'I_A_1' })
    expect(db.countOutbox()).toBe(0)
  })

  it('delivers an explicitly rejected comment once the full rate limit ends without navigation', async () => {
    seed(['A', 'B'])
    await enter('A')
    await enter('B')
    const deadline = clock + 40 * 60_000
    writeResponse = async () => Response.json({ message: 'Too many requests' }, {
      status: 429, headers: { 'retry-after': '2400' }
    })
    engine.addComment('alice', 'I_A_1', 'Queued reply')
    await engine.syncScheduled()
    expect(mutations).toEqual(['addComment'])
    expect(db.listOutbox()).toMatchObject([{ deliveryState: 'queued', attempts: 0 }])

    engine.addComment('alice', 'I_B_1', 'Independent during account wait')
    writeResponse = null
    for (const now of [clock + 5_000, deadline - 1]) {
      clock = now
      await engine.syncScheduled()
    }
    expect(mutations).toEqual(['addComment'])
    clock = deadline
    await Promise.all([engine.syncScheduled(), engine.flushOutbox()])
    expect(mutations).toEqual(['addComment', 'addComment', 'addComment'])
    expect(mutationVariables.map((variables) => variables.subjectId)).toEqual(['I_A_1', 'I_A_1', 'I_B_1'])
    expect(db.countOutbox()).toBe(0)
    expect(db.listIssueComments('I_A_1')).toMatchObject([{ id: 'COMMENT_REMOTE' }])
  })

  it('backs off a transient edit without retrying every scheduler tick', async () => {
    seed(['A'])
    await enter('A')
    const initial = clock
    writeResponse = async () => new Response(null, { status: 503 })
    engine.updateIssueContent({ projectItemId: 'PVTI_A_1', issueId: 'I_A_1', title: 'Retry edit' })
    await engine.syncScheduled()
    expect(mutations).toEqual(['updateIssue'])
    expect(db.listOutbox()).toMatchObject([{ attempts: 1, deliveryState: 'queued', retryAt: initial + 60_000 }])

    writeResponse = null
    for (const elapsed of [5_000, 10_000, 55_000, 59_999]) {
      clock = initial + elapsed
      await engine.syncScheduled()
    }
    expect(mutations).toHaveLength(1)
    clock = initial + 60_000
    await engine.syncScheduled()
    expect(mutations).toEqual(['updateIssue', 'updateIssue'])
    expect(db.countOutbox()).toBe(0)
  })

  it('keeps a comment whose acknowledgement was lost for review and does not relay it', async () => {
    seed(['A'])
    await enter('A')
    writeResponse = async () => { throw new TypeError('Simulated lost response') }
    const comment = engine.addComment('alice', 'I_A_1', 'Queued reply')
    await engine.syncScheduled()
    expect(mutations).toEqual(['addComment'])
    expect(db.listOutbox()).toMatchObject([{ deliveryState: 'needs_review' }])
    expect(engine.getSnapshot().syncStatus).toMatchObject({ pendingOutbox: 1, outboxNeedsReview: 1 })
    clock += 3 * 60 * 60_000
    await engine.syncScheduled()
    expect(mutations).toEqual(['addComment'])
    expect(db.listIssueComments('I_A_1')).toMatchObject([{ id: comment.id, body: 'Queued reply' }])
  })

  it('does not recreate an issue when its subsequent project mutation is throttled', async () => {
    seed(['A'])
    await enter('A')
    writeResponse = async (query) => query.includes('createIssue(input:')
      ? Response.json({ data: { createIssue: { issue: {
          id: 'ISSUE_REMOTE', number: 2, url: 'https://github.com/alice/a/issues/2', projectItems: { nodes: [] }
        } } } })
      : Response.json({ message: 'Too many requests' }, { status: 429, headers: { 'retry-after': '2400' } })
    const local = engine.createIssue({
      accountLogin: 'alice', projectId: 'A', repoId: 'R_1', repoNameWithOwner: 'alice/a', title: 'Queued issue'
    })
    await engine.syncScheduled()
    expect(mutations).toEqual(['createIssue', 'addProjectV2ItemById'])
    expect(db.listOutbox()).toMatchObject([{ deliveryState: 'needs_review', opType: 'create_issue' }])
    clock += 40 * 60_000
    await engine.syncScheduled()
    expect(mutations).toEqual(['createIssue', 'addProjectV2ItemById'])
    expect(db.listIssues().find((issue) => issue.issueId === local.issueId)?.pendingSync).toBe(true)
  })

  it.each(['secondary', 'quota'] as const)('stops the same project after repo A reports %s', async (kind) => {
    seed(['B'])
    db.setProjectDefaultRepo('B', 'REPO_A', 'alice/a')
    const deadline = clock + 40 * 60_000
    prResponse = (repo) => {
      if (repo !== 'alice/a') return undefined
      return kind === 'secondary'
        ? Response.json({ message: 'Too many requests' }, { status: 429, headers: { 'retry-after': '2400' } })
        : Response.json({ data: { repository: { pullRequests: { nodes: [] } } } }, {
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(deadline / 1000) }
        })
    }
    expect(await enter('B')).toMatchObject({
      board: 'updated', pullRequests: 'deferred', retryAt: deadline,
      waitReason: kind === 'secondary' ? 'throttled' : 'quota'
    })
    expect(calls).toEqual(['board:B', 'pr:alice/a'])
    prResponse = null
    clock = deadline - MANUAL_REFRESH_COOLDOWN_MS
    expect(await engine.syncSelectedProject('B')).toMatchObject({ pullRequests: 'deferred' })
    expect(calls).toEqual(['board:B', 'pr:alice/a'])
    clock = deadline
    expect(await engine.syncSelectedProject('B')).toMatchObject({ board: 'cached', pullRequests: 'updated' })
    expect(calls).toEqual(['board:B', 'pr:alice/a', ...(kind === 'secondary' ? ['pr:alice/a'] : []), 'pr:alice/b'])
  })

  it('does not attempt an activity compatibility query after the account gate defers a response', async () => {
    const gate = new GitHubRequestGate(db, () => clock)
    const admitted = vi.spyOn(gate, 'assertAvailable')
    const fetchStub = vi.fn(async () => Response.json({
      errors: [{ message: "Field 'mergeStateStatus' doesn't exist on type 'PullRequest'" }]
    }, { headers: { 'retry-after': '2400' } }))
    vi.stubGlobal('fetch', fetchStub)
    await expect(gate.forAccount('alice', () => fetchIssueDetails('test-token', 'I_A_1')))
      .rejects.toBeInstanceOf(GitHubRequestDeferred)
    expect(admitted).toHaveBeenCalledTimes(1)
    expect(fetchStub).toHaveBeenCalledTimes(1)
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
    expect(detailCalls().slice(0, 2)).toEqual(['board:D', 'board:C'])
    expect(detailCalls()).toHaveLength(3)
    expect(calls.filter((call) => call === 'probe:alice')).toHaveLength(1)
  })

  it.each(['board', 'pr'] as const)('gives unattempted overview changes a turn before retrying %s failures', async (part) => {
    seed(['A', 'B', 'C', 'D'])
    changes = ['A', 'B', 'C', 'D'].map((id, index) => ({ id, updatedAt: iso(clock - index - 1) }))
    const partCalls = () => calls.filter((call) => call.startsWith(part + ':'))
    const request = (id: string) => part === 'board' ? `board:${id}` : `pr:alice/${id.toLowerCase()}`
    if (part === 'board') boardResponse = async (id) => id === 'D' ? undefined : boardError()
    else prResponse = (repo) => repo === 'alice/d' ? undefined : boardError()

    engine.setActiveContext({ activeNav: 'all_active', projectId: 'A' })
    await engine.syncScheduled()
    expect(partCalls()).toEqual(['A', 'B', 'C'].map(request))

    clock += REFRESH_FRESHNESS_MS
    calls.length = 0
    await engine.syncScheduled()
    expect(partCalls()).toEqual(['D', 'A', 'B'].map(request))
    expect(calls.filter((call) => call === 'board:D')).toHaveLength(1)
    expect(calls.filter((call) => call === 'pr:alice/d')).toHaveLength(1)
    expect(db.listIssues().some((issue) => issue.projectId === 'D')).toBe(true)

    clock += REFRESH_FRESHNESS_MS
    calls.length = 0
    await engine.syncScheduled()
    expect(partCalls()).toEqual(['C', 'A', 'B'].map(request))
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

  it('uses both history slots for open old projects when older closed projects are cached', async () => {
    seed(['A', 'B', 'C', 'D'], undefined, 'alice', ['A', 'B'])
    clock = time(9, 1)
    await engine.syncScheduled()
    expect(calls).toEqual(['board:C', 'pr:alice/c', 'board:D', 'pr:alice/d'])
    expect(db.listProjects().filter((project) => project.closed).map(({ id }) => id)).toEqual(['A', 'B'])
  })

  it('publishes same-timestamp project reopening and closure from the lightweight probe', async () => {
    const updatedAt = iso(clock - RECENT_PROJECT_MS - 60_000)
    seed(['A'], updatedAt, 'alice', ['A'])
    await enter('A')
    expect(engine.getSnapshot().projects[0].closed).toBe(true)
    const observed: boolean[] = []
    const unsubscribe = engine.onSnapshot(({ projects }) => observed.push(projects[0].closed))
    engine.setActiveContext({ activeNav: 'all_active', projectId: 'A' })

    calls.length = 0
    changes = [{ id: 'A', updatedAt, closed: false }]
    await engine.syncScheduled()
    expect(calls).toEqual(['probe:alice', 'board:A', 'pr:alice/a'])
    expect(observed.at(-1)).toBe(false)
    const cached = engine.getSnapshot().issues
    expect(cached).toHaveLength(1)

    clock += REFRESH_FRESHNESS_MS
    calls.length = 0
    observed.length = 0
    changes = [{ id: 'A', updatedAt, closed: true }]
    await engine.syncScheduled()
    expect(calls).toEqual(['probe:alice'])
    expect(observed.at(-1)).toBe(true)
    expect(engine.getSnapshot()).toMatchObject({
      projects: [{ id: 'A', closed: true, updatedAt, defaultRepoId: 'REPO_A', statusFieldId: 'FIELD_STATUS' }],
      issues: cached
    })
    unsubscribe()
  })

  it('keeps visibility hints scoped to the account that caches the project', async () => {
    const updatedAt = iso(clock - RECENT_PROJECT_MS - 60_000)
    seed(['A'], updatedAt)
    seed(['B'], updatedAt, 'bob')
    changes = [{ id: 'A', updatedAt, closed: true, login: 'bob' }]
    engine.setActiveContext({ activeNav: 'all_active', projectId: 'A' })
    await engine.syncScheduled()
    expect(calls.sort()).toEqual(['probe:alice', 'probe:bob'])
    expect(engine.getSnapshot().projects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'A', accountLogin: 'alice', closed: false })
    ]))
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
      return Response.json({ errors: [{ message: "Field 'closedByPullRequestsReferences' doesn't exist on type 'Issue'" }] })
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


it('does not fall back from activity on an HTTP throttle without an account scope', async () => {
  const fetchStub = vi.fn(async () => Response.json({ message: 'Rate limit exceeded' }, { status: 429 }))
  vi.stubGlobal('fetch', fetchStub)
  try {
    await expect(fetchIssueDetails('test-token', 'I_A_1')).rejects.toMatchObject({ status: 429 })
    expect(fetchStub).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('retains activity compatibility queries for genuine missing schema fields', async () => {
  const queries: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { query } = JSON.parse(String(init.body)) as { query: string }
    queries.push(query)
    if (query.includes('mergeStateStatus')) {
      return Response.json({ errors: [{ message: "Field 'mergeStateStatus' doesn't exist on type 'PullRequest'" }] })
    }
    if (query.includes('timelineItems')) {
      return Response.json({ errors: [{ message: "Field 'timelineItems' doesn't exist on type 'Issue'" }] })
    }
    return Response.json({ data: { node: { comments: { nodes: [] } } } })
  }))
  try {
    expect(await fetchIssueDetails('test-token', 'I_A_1')).toMatchObject({ comments: [], linkedPrs: [] })
    expect(queries).toHaveLength(3)
    expect(queries[1]).not.toContain('mergeStateStatus')
    expect(queries[2]).not.toContain('timelineItems')
  } finally {
    vi.unstubAllGlobals()
  }
})
