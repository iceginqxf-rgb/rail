import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import {
  addIssueComment,
  createIssueInProject,
  graphqlRequest,
  isGraphQLMutation
} from '../src/main/github-graphql'
import { RailSyncEngine } from '../src/main/sync-engine'
import {
  classifyGitHubError,
  isRetryableUserError,
  isUncertainWriteError
} from '../src/shared/error-messages'

describe('GraphQL write safety & read-back confirmation', () => {
  it('classifies GraphQL operations by document AST intent, never HTTP POST', () => {
    expect(isGraphQLMutation('query { viewer { login } }')).toBe(false)
    expect(isGraphQLMutation('{ viewer { login } }')).toBe(false)
    expect(isGraphQLMutation('# mutation comment\nquery($id: ID!) { node(id: $id) { id } }')).toBe(
      false
    )
    expect(isGraphQLMutation('query { search(query: "mutation foo") { issueCount } }')).toBe(false)

    expect(isGraphQLMutation('mutation($id: ID!) { updateIssue(input: { id: $id }) { issue { id } } }')).toBe(
      true
    )
    expect(isGraphQLMutation('# leading comment\nmutation { createIssue { issue { id } } }')).toBe(
      true
    )
    expect(isGraphQLMutation('subscription { events { id } }')).toBe(true)
    expect(isGraphQLMutation('query A { viewer { id } } mutation B { createIssue { issue { id } } }')).toBe(
      true
    )
    expect(isGraphQLMutation('')).toBe(true)
    expect(isGraphQLMutation('malformed document')).toBe(true)
  })

  it('retries read-only GraphQL queries on transient fetch failed / 502 errors', async () => {
    let attempts = 0
    const fetchImpl = (async () => {
      attempts += 1
      if (attempts === 1) throw new TypeError('fetch failed')
      if (attempts === 2) return new Response('Bad Gateway', { status: 502 })
      return new Response(JSON.stringify({ data: { viewer: { login: 'alice' } } }), { status: 200 })
    }) as typeof fetch

    const res = await graphqlRequest<{ viewer: { login: string } }>(
      'tok',
      'query { viewer { login } }',
      {},
      3,
      { fetchImpl, retryDelaysMs: [0, 0], timeoutMs: 2000 }
    )
    expect(attempts).toBe(3)
    expect(res.viewer.login).toBe('alice')
  })

  it('createIssueInProject sends exactly one mutation on dropped receipt and confirms via read-back', async () => {
    const serverIssues: Array<{
      id: string
      number: number
      url: string
      title: string
      body: string
      createdAt: string
      author: { login: string }
      parent: { id: string } | null
      projectItems: { nodes: Array<{ id: string; project: { id: string } }> }
    }> = []
    let createMutations = 0
    let readBacks = 0
    const startedIso = new Date().toISOString()

    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('createIssue')) {
        createMutations += 1
        serverIssues.push({
          id: 'I_saved_1',
          number: 77,
          url: 'https://github.com/alice/demo/issues/77',
          title: 'Write once',
          body: 'Unique body',
          createdAt: new Date().toISOString(),
          author: { login: 'alice' },
          parent: null,
          projectItems: { nodes: [{ id: 'PVTI_saved_1', project: { id: 'PVT_1' } }] }
        })
        throw new TypeError('fetch failed')
      }
      if (payload.query.includes('issues(first: 10')) {
        readBacks += 1
        return new Response(
          JSON.stringify({ data: { node: { issues: { nodes: serverIssues } } } }),
          { status: 200 }
        )
      }
      return new Response(JSON.stringify({ data: {} }), { status: 200 })
    }) as typeof fetch

    const result = await createIssueInProject(
      'tok',
      {
        repositoryId: 'R_1',
        projectId: 'PVT_1',
        title: 'Write once',
        body: 'Unique body',
        expectedAuthorLogin: 'alice',
        createdAfterIso: startedIso
      },
      { fetchImpl, retryDelaysMs: [0, 0], timeoutMs: 2000 }
    )

    expect(createMutations).toBe(1)
    expect(readBacks).toBe(1)
    expect(serverIssues).toHaveLength(1)
    expect(result).toEqual({
      issueId: 'I_saved_1',
      projectItemId: 'PVTI_saved_1',
      number: 77,
      url: 'https://github.com/alice/demo/issues/77'
    })
  })

  it('createIssueInProject throws UncertainGitHubWriteError when read-back cannot uniquely confirm', async () => {
    let createMutations = 0
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('createIssue')) {
        createMutations += 1
        throw new Error('AbortError: timeout')
      }
      if (payload.query.includes('issues(first: 10')) {
        return new Response(
          JSON.stringify({
            data: {
              node: {
                issues: {
                  nodes: [
                    {
                      id: 'I_1',
                      number: 1,
                      url: 'https://github.com/alice/demo/issues/1',
                      title: 'Dup',
                      body: '',
                      createdAt: new Date().toISOString(),
                      author: { login: 'alice' },
                      parent: null,
                      projectItems: { nodes: [] }
                    },
                    {
                      id: 'I_2',
                      number: 2,
                      url: 'https://github.com/alice/demo/issues/2',
                      title: 'Dup',
                      body: '',
                      createdAt: new Date().toISOString(),
                      author: { login: 'alice' },
                      parent: null,
                      projectItems: { nodes: [] }
                    }
                  ]
                }
              }
            }
          }),
          { status: 200 }
        )
      }
      throw new Error('unexpected query')
    }) as typeof fetch

    let caught: unknown = null
    try {
      await createIssueInProject(
        'tok',
        { repositoryId: 'R_1', projectId: 'PVT_1', title: 'Dup', expectedAuthorLogin: 'alice' },
        { fetchImpl, retryDelaysMs: [0, 0], timeoutMs: 2000 }
      )
    } catch (err) {
      caught = err
    }

    expect(createMutations).toBe(1)
    expect(isUncertainWriteError(caught)).toBe(true)
    expect(classifyGitHubError(caught instanceof Error ? caught.message : String(caught))).toBe(
      'uncertain_write'
    )
    expect(isRetryableUserError(caught instanceof Error ? caught.message : String(caught))).toBe(
      false
    )
  })

  it('addIssueComment sends one mutation and confirms via read-back or fails uncertain', async () => {
    let commentMutations = 0
    const startedIso = new Date().toISOString()

    const confirmFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('addComment')) {
        commentMutations += 1
        return new Response('Bad Gateway', { status: 502 })
      }
      if (payload.query.includes('comments(last: 10)')) {
        return new Response(
          JSON.stringify({
            data: {
              node: {
                comments: {
                  nodes: [
                    {
                      id: 'C_9',
                      body: 'Hello once',
                      url: 'https://github.com/alice/demo/issues/1#issuecomment-9',
                      createdAt: new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                      author: { login: 'alice', avatarUrl: '' }
                    }
                  ]
                }
              }
            }
          }),
          { status: 200 }
        )
      }
      throw new Error('unexpected query')
    }) as typeof fetch

    const confirmed = await addIssueComment('tok', 'I_1', 'Hello once', {
      expectedAuthorLogin: 'alice',
      createdAfterIso: startedIso,
      deps: { fetchImpl: confirmFetch, retryDelaysMs: [0, 0], timeoutMs: 2000 }
    })
    expect(commentMutations).toBe(1)
    expect(confirmed.id).toBe('C_9')
    expect(confirmed.url).toBe('https://github.com/alice/demo/issues/1#issuecomment-9')

    let failedMutations = 0
    const unconfirmedFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('addComment')) {
        failedMutations += 1
        throw new TypeError('fetch failed')
      }
      throw new TypeError('read-back failed')
    }) as typeof fetch

    await expect(
      addIssueComment('tok', 'I_1', 'Lost', {
        expectedAuthorLogin: 'alice',
        createdAfterIso: startedIso,
        deps: { fetchImpl: unconfirmedFetch, retryDelaysMs: [0, 0], timeoutMs: 2000 }
      })
    ).rejects.toMatchObject({ uncertainWrite: true })
    expect(failedMutations).toBe(1)
  })
})

describe('RailSyncEngine outbox uncertain-write protection', () => {
  let tmpDir: string
  let db: RailDatabase
  let engine: RailSyncEngine

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), 'rail-write-safety-'))
    db = new RailDatabase(join(tmpDir, 'rail.db'))
    await db.init()
    db.upsertAccount({
      login: 'alice',
      nodeId: 'U_alice',
      avatarUrl: '',
      source: 'pat',
      patToken: 'pat_test',
      enabled: true
    })
    db.replaceAccountProjects('alice', [
      {
        id: 'PVT_1',
        number: 1,
        title: 'Demo',
        shortDescription: '',
        url: 'https://github.com/users/alice/projects/1',
        closed: false,
        statusFieldId: null,
        priorityFieldId: null,
        updatedAt: '2026-12-20T00:00:00Z',
        fields: []
      }
    ])
    engine = new RailSyncEngine(db)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('finalizes original issue when server saved, receipt dropped, and read-back confirms', async () => {
    let createMutations = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('createIssue')) {
        createMutations += 1
        throw new TypeError('fetch failed')
      }
      if (payload.query.includes('issues(first: 10')) {
        return new Response(
          JSON.stringify({
            data: {
              node: {
                issues: {
                  nodes: [
                    {
                      id: 'I_orig_1',
                      number: 101,
                      url: 'https://github.com/alice/demo/issues/101',
                      title: 'One shot',
                      body: 'Body',
                      createdAt: new Date().toISOString(),
                      author: { login: 'alice' },
                      parent: null,
                      projectItems: { nodes: [{ id: 'PVTI_orig_1', project: { id: 'PVT_1' } }] }
                    }
                  ]
                }
              }
            }
          }),
          { status: 200 }
        )
      }
      throw new Error(`Unexpected query: ${payload.query}`)
    })

    engine.createIssue({
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'alice/demo',
      title: 'One shot',
      body: 'Body'
    })
    await engine.flushOutbox()

    expect(createMutations).toBe(1)
    expect(db.listOutbox()).toHaveLength(0)
    const snap = engine.getSnapshot()
    expect(snap.syncStatus.uncertainOutbox).toBe(0)
    expect(snap.syncStatus.pendingOutbox).toBe(0)
    expect(snap.issues).toHaveLength(1)
    expect(snap.issues[0].url).toBe('https://github.com/alice/demo/issues/101')
    expect(snap.issues[0].syncOutcome).toBe('synced')
  })

  it('marks unconfirmed create_issue uncertain and never replays it on subsequent flushOutbox()', async () => {
    let createMutations = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { query: string }
      if (payload.query.includes('createIssue')) {
        createMutations += 1
        throw new TypeError('fetch failed')
      }
      if (payload.query.includes('issues(first: 10')) {
        return new Response(
          JSON.stringify({ data: { node: { issues: { nodes: [] } } } }),
          { status: 200 }
        )
      }
      throw new Error(`Unexpected query: ${payload.query}`)
    })

    engine.createIssue({
      projectId: 'PVT_1',
      accountLogin: 'alice',
      repoId: 'R_1',
      repoNameWithOwner: 'alice/demo',
      title: 'Ghost write',
      body: 'Body'
    })
    await engine.flushOutbox()
    await engine.flushOutbox()
    await engine.flushOutbox()

    expect(createMutations).toBe(1)
    const outbox = db.listOutbox()
    expect(outbox).toHaveLength(1)
    expect(outbox[0].state).toBe('uncertain')
    expect(db.listPendingOutbox()).toHaveLength(0)

    const snap = engine.getSnapshot()
    expect(snap.syncStatus.pendingOutbox).toBe(0)
    expect(snap.syncStatus.uncertainOutbox).toBe(1)
    expect(snap.issues[0].syncOutcome).toBe('uncertain')
  })
})
