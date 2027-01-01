import { execFileSync } from 'node:child_process'
import { GitHubProjectSync } from '@rail/core/github/github-sync'
import { listKnownProjects, WorkstreamStore } from '@rail/core/storage'
import { STANDARD_STATUSES, STATUS_TO_GITHUB } from '@rail/core/task-status'
import { publishBoardTasks } from '../src/main/workstream-board'
import { WorkstreamBridge } from '../src/main/workstream-bridge'
import { hostEntry, sidebarProjects, workspaceForBoard } from '../src/shared/project-navigation'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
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
  FULL_BOARD_READ_INTERVAL_MS,
  ISSUE_OPEN_PR_REUSE_MS,
  ISSUE_UNCHANGED_REUSE_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  FOCUS_SYNC_COOLDOWN_MS,
  POLL_INTERVAL_MS,
  PROJECT_SELECT_COOLDOWN_MS,
  SAVING_REFRESH_INTERVAL_MS
} from '../src/shared/sync-policy'
import type { RailIssue, RailPullRequest } from '../src/shared/types'

// Never discover the developer's real accounts or invoke gh in this suite.
vi.mock('../src/main/gh-auth', () => ({
  discoverGhAccounts: async () => [],
  getGhTokenForUser: async () => null
}))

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
    tmpDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'rail-sync-engine-')))
    vi.stubEnv('WORKSTREAM_DATA_DIR', join(tmpDir, 'registry'))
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

        if (query.includes('mutation RailLinkRepository')) {
          return Response.json({ data: { linkProjectV2ToRepository: { repository: { id: parsed.variables?.repositoryId } } } })
        }

        if (query.includes('query RailProjects(')) {
          calls.push({ kind: 'projects' })
          return new Response(
            JSON.stringify({ data: { nodes: remoteProjects.filter(p =>
              (parsed.variables?.ids as string[]).includes(p.id)) } }),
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

    for (const project of remoteProjects) bindLocal(project)
    engine = new RailSyncEngine(db, () => 'dark')
  })

  function bindLocal(p: ReturnType<typeof makeRemoteProject>, login = 'alice') {
    const repo = login + '/' + (p.id === 'PVT_A' ? 'demo' : p.id.toLowerCase())
    const root = join(tmpDir, p.id)
    mkdirSync(join(root, '.workstream'), { recursive: true })
    writeFileSync(join(root, '.workstream', 'state.json'), JSON.stringify({
      taskSource: 'github_project', githubProject: {
        enabled: true, owner: login, repo: repo.split('/')[1], projectNumber: p.number, projectId: p.id
      }
    }))
    db.replaceAccountProjects(login, [{ ...p, url: p.url.replace('/alice/', '/' + login + '/'), fields: [], statusFieldId: null, priorityFieldId: null }], 'upsert')
    db.setProjectDefaultRepo(p.id, 'R_1', repo)
    db.setRepoLocalPath(repo, root)
  }

  afterEach(() => {
    engine.stopBackgroundSync()
    db.close()
    rmSync(tmpDir, { recursive: true, force: true })
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it.each(['disabled', 'paused'])('prevents %s desktop accounts from refreshing via an organization host alias', async mode => {
    const root = join(tmpDir, 'PVT_A')
    const project = db.listProjects().find(p => p.id === 'PVT_A')!
    db.replaceAccountProjects('alice', [{ ...project, url: 'https://github.com/orgs/team/projects/1', fields: [] }], 'upsert')
    const store = new WorkstreamStore({ workspaceRoot: root })
    store.saveState({ githubProject: { ...store.getState().githubProject, projectOwner: 'team' } })
    const bridge = new WorkstreamBridge(db, () => {}, () => [])
    const run = vi.spyOn(GitHubProjectSync.prototype, 'pullFromProject').mockResolvedValue([])
    try {
      const entries = bridge.listLocalProjects()
      const key = hostEntry(entries.find(w => w.workspaceRoot === root)!.hostBoard!)
      if (mode === 'disabled') db.setAccountEnabled('alice', false)
      else db.setAccountPausedUntil('alice', nowMs + 60_000)
      const groups = sidebarProjects(entries, db.listProjects(), db.listRepoLocalPaths(),
        mode === 'disabled' ? [] : ['alice'], mode === 'disabled' ? ['alice'] : [])
      expect(groups.hosts.size).toBe(0)
      expect(groups.boards.some(p => p.id === 'PVT_A')).toBe(mode !== 'disabled')
      expect((await engine.syncProject('PVT_A', { force: true })).status)
        .toBe(mode === 'disabled' ? 'error' : 'rate_limited')
      expect((await engine.syncAccount('alice')).status).toBe(mode === 'disabled' ? 'error' : 'rate_limited')
      await engine.syncAccountCatalog('alice')
      expect((await bridge.callTool(root, 'app_refresh_github_tasks', {}, key)).isError).toBe(true)
      expect(run).not.toHaveBeenCalled()
      expect(globalThis.fetch).not.toHaveBeenCalled()
    } finally { bridge.dispose() }
  })

  it('limits startup, poll, focus and explicit refresh to locally bound IDs', async () => {
    db.setProjectDefaultRepo('PVT_C', 'R_1', 'alice/demo')
    remoteProjects.push(makeRemoteProject('REMOTE_ONLY', 10, '2026-12-09T00:00:00Z'))
    db.upsertAccount({ login: 'other', source: 'pat', patToken: 'other' })
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' })
    await engine.start()
    for (const trigger of ['focus', 'poll'] as const) {
      nowMs += 60 * 60_000
      await engine.refreshCurrentView(trigger)
    }
    await engine.syncAccount('alice')
    await engine.syncProject('PVT_C')
    expect(calls.some(c => c.projectId === 'PVT_C')).toBe(false)
    const requests = vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(requests.every(r => !r.query.includes('projectsV2('))).toBe(true)
    const reads = requests.filter(r => r.query.includes('query RailProjects('))
    expect(reads.length).toBeGreaterThan(0)
    for (const read of reads) expect(read.variables.ids.sort()).toEqual(['PVT_A', 'PVT_B'])
    expect(db.listProjects().map(p => p.id).sort()).toEqual(['PVT_A', 'PVT_B', 'PVT_C'])
  })

  it.each([true, false])('scans one repository and saves the selected or newly created board (existing=%s)', async existing => {
    const inner = globalThis.fetch
    const queries: string[] = []
    const board = makeRemoteProject('PVT_NEW', 4, '2026-12-09T00:00:00Z')
    const card = makeRemoteItem(board.id, 17, 'Existing issue', { repo: 'alice/new', statusName: 'Todo' })
    card.status!.optionId = 'OPT_TODO_PVT_NEW'
    if (existing) remoteItemsByProject[board.id] = [card]
    remoteProjects.push(board)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body))
      queries.push(query)
      if (query.includes('query RailRepositoryProjects')) {
        expect(variables).toEqual({ owner: 'alice', name: 'new' })
        return Response.json({ data: { repository: {
          nameWithOwner: 'alice/new', id: 'R_new', isPrivate: true,
          owner: { id: 'U_alice', login: 'alice', __typename: 'User' },
          projectsV2: { nodes: [existing ? board : null, { ...board, closed: true }] }
        } } })
      }
      if (query.includes('mutation RailCreateProject')) {
        return Response.json({ data: { createProjectV2: { projectV2: { ...board, field: { id: 'STATUS' } } } } })
      }
      return inner(url, init)
    })
    const options = await engine.projectOptions('alice', 'alice/new')
    expect(options.boards.length).toBe(existing ? 1 : 0)
    const workflow = vi.spyOn(engine, 'setupProjectWorkflowSync').mockRejectedValue(new Error('Workflow unavailable'))
    const create = () => engine.createProjectReverse({
      workspaceRoot: tmpDir, repo: 'alice/new', accountLogin: 'alice', title: 'Board',
      boardId: options.boards[0]?.id, installSyncWorkflow: !existing, useTemplate: false
    })
    const result = await Promise.all([create(), create()])
    expect(result[0].projectId).toBe('PVT_NEW')
    expect(workflow).toHaveBeenCalledTimes(existing ? 0 : 1)
    if (!existing) {
      expect(workflow).toHaveBeenCalledWith({ projectId: 'PVT_NEW' })
      expect(result[0].workflowFailed).toBe(true)
    }
    expect(queries.filter(q => q.includes('query RailRepositoryProjects'))).toHaveLength(1)
    expect(queries.filter(q => q.includes('mutation RailCreateProject'))).toHaveLength(existing ? 0 : 1)
    expect(queries.filter(q => q.includes('mutation RailLinkRepository'))).toHaveLength(existing ? 0 : 1)
    const setup = queries.filter(q => q.includes('mutation RailConfigureBoard'))
    expect(setup).toHaveLength(existing ? 0 : 1)
    if (!existing) {
      const names = [...setup[0].split('createProjectV2Field')[0].matchAll(/name: "([^"]+)"/g)].map(m => m[1])
      expect(names).toEqual(STANDARD_STATUSES.map(key => STATUS_TO_GITHUB[key]))
    }
    const state = new WorkstreamStore({ workspaceRoot: tmpDir, createIfMissing: false }).getState()
    expect(state).toMatchObject({ initialized: true, taskSource: 'github_project', githubProject: {
      enabled: true, owner: 'alice', repo: 'new', projectNumber: 4, projectId: board.id, projectTitle: board.title,
      statusFieldId: 'FLD_STATUS_PVT_NEW', statusOptions: { Todo: 'OPT_TODO_PVT_NEW' }
    } })
    expect(listKnownProjects(join(tmpDir, 'registry')).map(p => p.workspaceRoot)).toContain(tmpDir)
    const bridge = new WorkstreamBridge(db, () => {}, () => [join(tmpDir, 'registry')])
    try {
      const cached = db.listProjects().find(p => p.id === board.id)!
      expect(workspaceForBoard(cached, db.listRepoLocalPaths(), bridge.listLocalProjects())?.workspaceRoot).toBe(tmpDir)
      expect(bridge.getProjectBrief(tmpDir, board.id).state.taskSource).toBe('github_project')
      const assertVisible = async (titles: string[]) => {
        const snapshot = await bridge.callTool(tmpDir, 'app_get_snapshot', {}, board.id)
        expect(snapshot.isError).toBeFalsy()
        const tasks = snapshot.structuredContent?.tasks as Array<{ title: string; taskSource: string }>
        expect(tasks.map(t => t.title).sort()).toEqual([...titles].sort())
        expect(tasks.every(t => t.taskSource === 'github_project')).toBe(true)
        const brief = bridge.getProjectBrief(tmpDir, board.id)
        expect(brief.board.totalTasks).toBe(titles.length)
        expect(brief.activeTasks.map(t => t.title).sort()).toEqual([...titles].sort())
        expect(db.listProjects().find(p => p.id === board.id)?.itemCount).toBe(titles.length)
      }
      await assertVisible(existing ? ['Existing issue'] : [])
      engine.setActiveContext({ activeNav: 'project', projectId: board.id }, { triggerImmediateSync: false })
      card.content.title = 'Updated issue'
      card.content.updatedAt = '2026-12-10T00:00:00Z'
      remoteItemsByProject[board.id] = [card, makeRemoteItem(board.id, 18, 'Another issue', { repo: 'alice/new' })]
      nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1
      expect((await engine.refreshCurrentView('manual')).status).toBe('refreshed')
      await assertVisible(['Updated issue', 'Another issue'])
      expect(calls.filter(c => c.kind === 'items' && c.projectId === board.id)).toHaveLength(2)
      expect((await bridge.callTool(tmpDir, 'app_get_snapshot', {})).structuredContent?.tasks).toEqual([])
    } finally { bridge.dispose() }
    expect(db.getRepoLocalPath('alice/new')).toBe(tmpDir)
    expect(db.listProjects().find(p => p.id === board.id)).toMatchObject({
      defaultRepoNameWithOwner: 'alice/new', statusFieldId: 'FLD_STATUS_PVT_NEW'
    })
    expect(db.listProjects()).toHaveLength(4)
  })

  it('keeps the host auto-sync preference when linking the same board again', async () => {
    const workspaceRoot = join(tmpDir, 'PVT_A')
    const store = new WorkstreamStore({ workspaceRoot })
    store.saveState({ githubProject: { ...store.getState().githubProject, autoSyncOnTaskUpdate: false } })
    vi.spyOn(engine, 'projectOptions').mockResolvedValue({
      repo: { ...remoteRepos[0], accountLogin: 'alice' }, boards: [remoteProjects[0]], projectOwnerId: 'U_alice'
    })
    await engine.createProjectReverse({ workspaceRoot, repo: 'alice/demo', accountLogin: 'alice', title: 'Demo',
      boardId: 'PVT_A', installSyncWorkflow: false, useTemplate: false })
    expect(store.getState().githubProject).toMatchObject({
      projectId: 'PVT_A', enabled: true, autoSyncOnTaskUpdate: false, statusFieldId: 'FLD_STATUS_PVT_A'
    })
  })

  it.each(['link', 'create', 'repository'])('refuses malformed state before any GitHub request (%s)', async action => {
    const file = join(tmpDir, '.workstream/state.json')
    mkdirSync(join(tmpDir, '.workstream'), { recursive: true })
    writeFileSync(file, '{"initialized":true,')
    await expect(engine.createProjectReverse({
      workspaceRoot: tmpDir, repo: 'alice/new', accountLogin: 'alice', title: 'Board',
      newRepoName: action === 'repository' ? 'new' : undefined,
      boardId: action === 'link' ? 'P1' : undefined, useTemplate: false, installSyncWorkflow: true
    })).rejects.toThrow('Unreadable Workstream state')
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(readFileSync(file, 'utf8')).toBe('{"initialized":true,')
    expect(db.getRepoLocalPath('alice/new')).toBeFalsy()
  })

  it('does not import a queued card or restore its removed option into the new catalog', async () => {
    const root = join(tmpDir, 'PVT_A')
    const store = new WorkstreamStore({ workspaceRoot: root })
    expect((await engine.syncProject('PVT_A')).status).toBe('refreshed')
    const project = db.listProjects().find(p => p.id === 'PVT_A')!
    const before = store.listTasks().tasks
    expect(before).toHaveLength(1)
    db.optimisticUpdateIssueStatus('PVTI_PVT_A_1', 'removed', 'Done', 'CLOSED', 'COMPLETED')
    publishBoardTasks(db, project, { id: 'S', name: 'Status', projectId: project.id, dataType: 'SINGLE_SELECT',
      options: [{ id: 'new', name: 'Done' }] })
    expect(store.getState().githubProject.statusOptions).toEqual({ Done: 'new' })
    expect(store.listTasks().tasks).toEqual(before)
    expect(db.listIssues().find(i => i.projectId === project.id)).toMatchObject({
      pendingSync: true, statusOptionId: 'removed'
    })
  })

  it.each(['rename', 'recreate'])('replaces the full status catalog on manual refresh (%s)', async change => {
    const root = join(tmpDir, 'PVT_A')
    const store = new WorkstreamStore({ workspaceRoot: root })
    const field = remoteProjects[0].fields.nodes[0]
    const card = remoteItemsByProject.PVT_A[0]
    const old = { ...field.options[0], id: 'old', name: change === 'rename' ? 'Review' : 'Done' }
    field.options = [old, { ...old, id: 'deleted', name: 'Unused' }]
    card.status = { optionId: old.id, name: old.name }
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const response = await inner(url, init)
      const { query } = JSON.parse(String(init.body))
      if (!query.includes('node(id: $projectId)')) return response
      expect(query).toContain('options { id name')
      const payload = await response.json()
      payload.data.node.fields = { nodes: [field] }
      return Response.json(payload)
    })
    expect((await engine.syncProject('PVT_A')).status).toBe('refreshed')
    expect(store.getState().githubProject.statusOptions).toEqual({ [old.name]: 'old', Unused: 'deleted' })
    const done = { ...old, name: 'Done', id: change === 'rename' ? 'old' : 'new' }
    field.options = [done, { ...old, id: 'empty', name: 'Staging' }]
    card.status = { optionId: done.id, name: 'Done' }
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    nowMs += MANUAL_REFRESH_COOLDOWN_MS + 1
    expect((await engine.refreshCurrentView('manual')).status).toBe('refreshed')
    expect(store.getState().githubProject.statusOptions).toEqual({ Done: done.id, Staging: 'empty' })
    expect(store.getState().githubProject.statusColumns).toEqual([{ id: done.id, name: 'Done' }, { id: 'empty', name: 'Staging' }])
    expect(store.listTasks().tasks).toMatchObject([{ status: 'done', githubStatusOptionId: done.id }])
    const bridge = new WorkstreamBridge(db, () => {})
    try {
      expect(bridge.getProjectBrief(root, 'PVT_A').board).toMatchObject({ doneTasksTotal: 1, activeTasksTotal: 0 })
    } finally { bridge.dispose() }
  })

  it.each(['success', 'denied', 'forbidden', 'error', 'null', 'wrong repository'])(
    'creates under the organization and publishes only after a confirmed repository link (%s)', async outcome => {
      const inner = globalThis.fetch
      const board = { ...makeRemoteProject('ORG_BOARD', 5, '2026-12-09T00:00:00Z'),
        url: 'https://github.com/orgs/team/projects/5' }
      remoteProjects.push(board)
      const requests: string[] = []
      const store = new WorkstreamStore({ workspaceRoot: tmpDir })
      store.initializeProject('Before')
      const before = store.getState()
      const workflow = vi.spyOn(engine, 'setupProjectWorkflowSync').mockRejectedValue(new Error('Unavailable'))
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const { query, variables } = JSON.parse(String(init.body))
        requests.push(query)
        if (query.includes('query RailRepositoryProjects')) {
          expect(query).toContain('viewerIsAMember')
          expect(variables).toEqual({ owner: 'team', name: 'demo' })
          return Response.json({ data: { repository: {
            id: 'R_team', nameWithOwner: 'team/demo', isPrivate: false, projectsV2: { nodes: [] },
            owner: { id: 'ORG_ID', login: 'team', __typename: 'Organization', viewerIsAMember: outcome !== 'denied' }
          } } })
        }
        if (query.includes('mutation RailCreateProject')) {
          expect(variables.ownerId).toBe('ORG_ID')
          if (outcome === 'forbidden') return Response.json({ errors: [{ message: 'Creation forbidden' }] })
          return Response.json({ data: { createProjectV2: { projectV2: { ...board, field: { id: 'S' } } } } })
        }
        if (query.includes('mutation RailLinkRepository')) {
          expect(variables).toEqual({ projectId: board.id, repositoryId: 'R_team' })
          if (outcome === 'error') return Response.json({ errors: [{ message: 'Link failed' }] })
          if (outcome === 'null') return Response.json({ data: { linkProjectV2ToRepository: null } })
          if (outcome === 'wrong repository') {
            return Response.json({ data: { linkProjectV2ToRepository: { repository: { id: 'OTHER' } } } })
          }
        }
        return inner(url, init)
      })
      const create = engine.createProjectReverse({ workspaceRoot: tmpDir, repo: 'team/demo', accountLogin: 'alice',
        title: 'Board', useTemplate: false, installSyncWorkflow: true })
      if (outcome === 'success') {
        expect((await create).projectId).toBe(board.id)
        expect(store.getState().githubProject).toMatchObject({ projectId: board.id, owner: 'team', projectOwner: 'team' })
        expect(workflow).toHaveBeenCalledWith({ projectId: board.id })
        expect(db.getRepoLocalPath('team/demo')).toBe(tmpDir)
      } else {
        await expect(create).rejects.toThrow(outcome === 'denied' ? 'Project creation not permitted'
          : outcome === 'forbidden' ? 'Creation forbidden' : 'Repository link not confirmed')
        expect(requests.some(q => /RailConfigureBoard|RailProjects\(/.test(q))).toBe(false)
        expect(workflow).not.toHaveBeenCalled()
        expect(store.getState()).toEqual(before)
        expect(db.listProjects().some(p => p.id === board.id)).toBe(false)
        expect(db.getRepoLocalPath('team/demo')).toBeFalsy()
      }
      expect(requests.filter(q => q.includes('mutation RailCreateProject'))).toHaveLength(outcome === 'denied' ? 0 : 1)
      expect(requests.filter(q => q.includes('mutation RailLinkRepository')))
        .toHaveLength(['denied', 'forbidden'].includes(outcome) ? 0 : 1)
    })

  it('keeps the newer workspace task and columns when reconnecting a moved checkout', async () => {
    const path = join(tmpDir, 'PVT_A')
    const moved = join(tmpDir, 'moved')
    const store = new WorkstreamStore({ workspaceRoot: path })
    const bridge = new WorkstreamBridge(db, () => {}, () => [])
    try {
      expect((await engine.syncProject('PVT_A')).status).toBe('refreshed')
      bridge.listLocalProjects()
      const task = store.listTasks().tasks[0]
      const columns = [{ id: 'latest', name: 'Done' }, { id: 'unused', name: 'Waiting' }]
      store.saveState({ githubProject: { ...store.getState().githubProject, statusColumns: columns } })
      new GitHubProjectSync(store).applyRemoteItems([{ itemId: 'PVTI_PVT_A_1', repo: 'alice/demo',
        number: 1, title: 'Host finished', statusName: 'Done', statusOptionId: 'latest' }])
      expect(store.readTask(task.id)).toMatchObject({ title: 'Host finished', status: 'done' })
      const before = readFileSync(store.taskJsonPath(task.id), 'utf8')
      renameSync(path, moved)
      await bridge.repair(path, moved, 'alice/demo')
      const restored = new WorkstreamStore({ workspaceRoot: moved })
      expect(readFileSync(restored.taskJsonPath(task.id), 'utf8')).toBe(before)
      expect(restored.getState().githubProject.statusColumns).toEqual(columns)
      expect(bridge.getProjectBrief(moved, 'PVT_A').board.doneTasksTotal).toBe(1)
    } finally { bridge.dispose() }
  })

  it('imports P0 through P3 consistently from the desktop cache', () => {
    const project = db.listProjects().find(p => p.id === 'PVT_A')!
    db.replaceProjectIssues(project.id, [0, 1, 2, 3].map(n => ({
      ...makeStoredIssue(), issueId: 'I' + n, projectItemId: 'ITEM' + n, priorityName: 'P' + n,
      number: n + 1, url: 'https://github.com/alice/demo/issues/' + (n + 1)
    })))
    publishBoardTasks(db, project)
    const store = new WorkstreamStore({ workspaceRoot: join(tmpDir, project.id) })
    const tasks = store.listTasks().tasks.sort((a, b) => a.githubIssue!.number - b.githubIssue!.number)
    expect(tasks.map(t => t.priority)).toEqual(['Urgent', 'High', 'Medium', 'Low'])
  })

  it('opens cached cards from a matching fresh clone without another GitHub request', async () => {
    const path = join(tmpDir, 'PVT_A')
    const clone = join(tmpDir, 'clone')
    const registry = join(tmpDir, 'registry')
    const store = new WorkstreamStore({ workspaceRoot: path, pluginDataDir: registry })
    store.initializeProject('Lost checkout')
    const bridge = new WorkstreamBridge(db, () => {}, () => [registry])
    try {
      bridge.listLocalProjects()
      expect((await engine.syncProject('PVT_A')).status).toBe('refreshed')
      rmSync(path, { recursive: true })
      execFileSync('git', ['init', '-q', '-b', 'main', clone])
      execFileSync('git', ['-C', clone, 'remote', 'add', 'origin', 'git@github.com:alice/demo.git'])
      calls = []
      await bridge.repair(path, clone, 'alice/demo')
      const board = db.listProjects().find(p => p.id === 'PVT_A')!
      expect(workspaceForBoard(board, db.listRepoLocalPaths(), bridge.listLocalProjects())?.workspaceRoot).toBe(clone)
      expect(bridge.getProjectBrief(clone, board.id).activeTasks.map(t => t.title)).toEqual(['Alpha task'])
      expect((await bridge.callTool(clone, 'app_get_snapshot', {}, board.id)).structuredContent)
        .toMatchObject({ tasks: [{ title: 'Alpha task', taskSource: 'github_project' }] })
      expect(await bridge.recoveries()).toEqual([])
      expect(calls).toEqual([])
    } finally { bridge.dispose() }
  })

  it('creates a private GitHub repository for an unlinked directory and publishes the binding to hosts', async () => {
    const inner = globalThis.fetch
    const board = makeRemoteProject('PVT_FRESH', 7, '2026-12-09T00:00:00Z')
    remoteProjects.push(board)
    const writes: string[] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { query, variables } = JSON.parse(String(init.body))
      if (query.includes('mutation RailCreateRepository')) {
        writes.push(variables.name)
        return Response.json({ data: { createRepository: { repository: {
          id: 'R_new', nameWithOwner: 'alice/fresh', isPrivate: true
        } } } })
      }
      if (query.includes('mutation RailCreateProject')) {
        writes.push(variables.title)
        return Response.json({ data: { createProjectV2: { projectV2: { ...board, field: { id: 'S' } } } } })
      }
      return inner(url, init)
    })
    expect((await engine.projectRepositories('alice')).map(r => r.nameWithOwner)).toEqual(['alice/demo', 'alice/dormant'])
    const store = new WorkstreamStore({ workspaceRoot: tmpDir })
    store.initializeProject('Existing title')
    const privateTask = store.createTask({ title: 'Still private' })
    const create = () => engine.createProjectReverse({
      workspaceRoot: tmpDir, repo: 'alice/fresh', newRepoName: 'fresh', accountLogin: 'alice',
      title: 'New board', useTemplate: false, installSyncWorkflow: false
    })
    await Promise.all([create(), create()])
    expect(writes).toEqual(['fresh', 'New board'])
    expect(store.getState()).toMatchObject({
      title: 'Existing title', taskSource: 'github_project',
      githubProject: { enabled: true, owner: 'alice', repo: 'fresh', projectId: board.id }
    })
    expect(store.listTasks().tasks).toEqual([])
    expect(store.readTask(privateTask.id)?.taskSource).toBe('native')
    expect(db.getRepoLocalPath('alice/fresh')).toBe(tmpDir)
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

  it.each(['inbox', 'local', 'pull_requests', 'project'] as const)(
    'never probes GitHub on startup or view refresh of %s without a selected board',
    async activeNav => {
      engine.setActiveContext({ activeNav, projectId: null }, { triggerImmediateSync: true })
      await engine.start()
      for (const trigger of ['nav_switch', 'focus', 'poll', 'manual'] as const) {
        nowMs += 60 * 60_000
        await engine.refreshCurrentView(trigger)
      }
      expect(calls).toEqual([])
    }
  )

  it('pull_requests view runs 1 repo probe and refreshes only changed, unsynced, or open-PR repos', async () => {
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
    await engine.syncStartup()
    db.setProjectDefaultRepo('PVT_B', null, null)
    db.setProjectDefaultRepo('PVT_C', null, null)
    // Seed cached PR state for both repos so neither is "never synced"
    db.replaceRepoPullRequests('alice', 'alice/demo', [])
    db.replaceRepoPullRequests('alice', 'alice/dormant', [])

    // Only alice/demo updatedAt changed; alice/dormant is unchanged with 0 open PRs
    remoteRepos = [
      { id: 'R_1', nameWithOwner: 'alice/demo', isPrivate: false, updatedAt: '2026-12-09T05:00:00Z' },
      { id: 'R_2', nameWithOwner: 'alice/dormant', isPrivate: false, updatedAt: '2026-11-01T00:00:00Z' }
    ]

    calls = []
    nowMs += FOCUS_SYNC_COOLDOWN_MS
    engine.setActiveContext({ activeNav: 'pull_requests', projectId: null }, { triggerImmediateSync: true })
    await engine.syncPullRequests()
    await vi.waitFor(() => {
      expect(calls).toEqual([
        { kind: 'repos' },
        { kind: 'prs', repoName: 'alice/demo' }
      ])
    })

    // Foolproof 10s cooldown blocks rapid manual refresh in PR view
    calls = []
    expect(await engine.syncPullRequests()).toMatchObject({ status: 'cooldown' })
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
    // Only the selected board is read.
    expect(itemQueries.filter((q) => q.includes('closedByPullRequestsReferences'))).toHaveLength(1)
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
      await engine.syncProject('PVT_B')
      engine.setActiveContext({ activeNav: 'inbox', projectId: null })
      remoteProjects = [
        makeRemoteProject('PVT_A', 1, '2026-12-08T00:00:00Z'),
        makeRemoteProject('PVT_B', 2, '2026-12-08T02:00:00Z'),
        makeRemoteProject('PVT_C', 3, '2026-12-08T00:00:00Z')
      ]
      remoteItemsByProject.PVT_B[0].status = { optionId: 'OPT_Done', name: 'Done' }
      nextItemsErrorByProject.PVT_B = { status: 403, body: 'API rate limit already exceeded' }
      nowMs += 60_000
      await engine.syncAccount('alice')
      expect(stored('PVTI_PVT_B_1').statusName).not.toBe('Done')
      nowMs += 10 * 60_000
      calls = []
      await engine.syncAccount('alice')
      expect(calls.filter(c => c.kind === 'items')).toEqual([{ kind: 'items', projectId: 'PVT_B' }])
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
      // The last read updates metadata for locally bound boards.
      expect(calls.map((c) => c.kind)).toEqual(['viewer', 'items', 'prs', 'projects'])
      relaunched.stopBackgroundSync()
    })

    it('reads a new account\'s board once, not once for the catalog and once for the view', async () => {
      onProject('PVT_A')
      await engine.start()
      expect(boards()).toEqual(['PVT_A'])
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
      engine.setActiveContext({ activeNav: 'inbox', projectId: null })
      expect(await engine.refreshCurrentView('focus')).toEqual({ status: 'refreshed' })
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

    function addBoundBoard(id: string): void {
      remoteProjects = [makeRemoteProject(id, 9, '2026-12-09T00:00:00Z'), ...remoteProjects]
      bindLocal(remoteProjects[0])
      remoteItemsByProject[id] = [makeRemoteItem(id, 1, `${id} task`)]
    }

    beforeEach(async () => {
      engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await engine.start()
      // These account tests start with all three boards already cached.
      await engine.syncProject('PVT_B')
      await engine.syncProject('PVT_C')
      calls = []
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
    })

    describe('synced by hand', () => {
      it('reads the list and the board on screen when nothing changed', async () => {
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed' })
        expect(calls).toEqual([{ kind: 'projects' }, { kind: 'items', projectId: 'PVT_A' }])
      })

      it('loads new boards and boards that changed, and leaves the others and closed ones alone', async () => {
        addBoundBoard('PVT_NEW')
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

      it('keeps the inbox offline until the account is explicitly synced', async () => {
        engine.setActiveContext({ activeNav: 'inbox', projectId: null })
        addBoundBoard('PVT_NEW')
        await engine.refreshCurrentView('focus')
        expect(calls).toEqual([])
        await engine.syncAccount('alice')
        expect(boards()).toEqual(['PVT_NEW'])
      })

      it('reads only the list when little quota is left, and says what it skipped', async () => {
        setRemaining(500)
        addBoundBoard('PVT_NEW')
        expect(await engine.syncAccount('alice')).toEqual({ status: 'refreshed', boardsSkipped: 1 })
        expect(calls).toEqual([{ kind: 'projects' }])
        expect(titles()).toContain('PVT_NEW')
        expect(accountState()?.budgetTier).toBe('critical')

        // Opening the board still loads it.
        engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_NEW' }, { triggerImmediateSync: true })
        await vi.waitFor(() => expect(boards()).toEqual(['PVT_NEW']))
      })

      it('stops reading boards once the first ones used up what was left', async () => {
        addBoundBoard('PVT_N1')
        addBoundBoard('PVT_N2')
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
        addBoundBoard('PVT_NEW')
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
        bindLocal(makeRemoteProject('PVT_BOB', 1, '2026-12-09T00:00:00Z'), 'bob')
        const inner = globalThis.fetch
        const lists: string[] = []
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
          const { query } = JSON.parse(String(init.body)) as { query: string }
          const isBob = String((init.headers as Record<string, string>).Authorization).includes('pat_bob')
          if (isBob && query.includes('repositories(first: 100')) {
            return Response.json({ data: { viewer: { repositories: { nodes: [] } } } })
          }
          if (!query.includes('query RailProjects(')) return await inner(url, init)
          lists.push(isBob ? 'bob' : 'alice')
          return isBob
            ? Response.json({ data: { nodes: [makeRemoteProject('PVT_BOB', 1, '2026-12-09T00:00:00Z')] } })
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
      it('updates local board metadata on the timer without importing unrelated remote projects', async () => {
        addBoundBoard('PVT_NEW')
        remoteProjects = remoteProjects.map((p) => (p.id === 'PVT_B' ? { ...p, updatedAt: '2026-12-09T00:00:00Z' } : p))
        nowMs += POLL_INTERVAL_MS
        await engine.refreshCurrentView('poll')
        expect(kinds()).not.toContain('projects')

        nowMs += CATALOG_POLL_MIN_AGE_MS
        calls = []
        await engine.refreshCurrentView('poll')
        // Metadata only. Cards wait until the newly bound board is opened.
        expect(calls.filter((c) => c.kind !== 'prs')).toEqual([
          { kind: 'items', projectId: 'PVT_A' },
          { kind: 'projects' }
        ])
        calls = []
        nowMs += POLL_INTERVAL_MS
        await engine.refreshCurrentView('poll')
        expect(calls).toEqual([{ kind: 'items', projectId: 'PVT_A' }])
      })

      it('does not discover boards from the global PR page', async () => {
        remoteProjects.push(makeRemoteProject('PVT_NEW', 9, '2026-12-09T00:00:00Z'))
        engine.setActiveContext({ activeNav: 'pull_requests', projectId: null }, { triggerImmediateSync: false })
        nowMs += CATALOG_FOCUS_MIN_AGE_MS
        await engine.refreshCurrentView('focus')
        expect(titles()).not.toContain('PVT_NEW')
      })

      it('looks less often below half of the quota, for the list alone, and not at all below a fifth', async () => {
        setRemaining(2000)
        await engine.refreshCurrentView('manual')
        addBoundBoard('PVT_NEW')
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

  describe('one set of rules for every request', () => {
    const DEMO = { login: 'alice', issueId: 'I_PVT_A_1' }
    /** How GitHub answers the next requests of one kind; `undefined` answers as usual. */
    let answer: (query: string) => Response | Error | undefined
    let queries: string[]
    let openPullRequest: boolean
    const count = (name: string): number => queries.filter((q) => q.includes(name)).length
    const open = (issueId = DEMO.issueId) => engine.loadIssueComments(DEMO.login, issueId)
    const refreshIssue = () => engine.loadIssueComments(DEMO.login, DEMO.issueId, 'manual')
    const limited = (): Response =>
      new Response('API rate limit already exceeded', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(nowMs / 1000 + 1800) }
      })

    beforeEach(async () => {
      queries = []
      openPullRequest = false
      answer = () => undefined
      const inner = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const { query = '', variables } = JSON.parse(String(init?.body ?? '{}')) as {
          query?: string
          variables?: { issueId?: string }
        }
        queries.push(query || url)
        const special = answer(query || url)
        if (special instanceof Error) throw special
        if (special) return special
        if (query.includes('query RailIssueActivity')) {
          const source = {
            __typename: 'PullRequest', id: 'PR_1', number: 9, title: 'Fix', state: 'OPEN', url: ''
          }
          return Response.json({
            data: {
              node: {
                createdAt: '2026-12-08T00:00:00Z',
                author: { login: 'alice', avatarUrl: '' },
                comments: { totalCount: 1, nodes: [{ id: `C_${variables?.issueId}`, body: 'Hello', url: '', createdAt: '', updatedAt: '' }] },
                timelineItems: {
                  nodes: openPullRequest
                    ? [{ __typename: 'CrossReferencedEvent', id: 'E_1', createdAt: '2026-12-08T00:00:00Z', source }]
                    : []
                }
              }
            }
          })
        }
        return await inner(url, init)
      })
      engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      await engine.start()
      nowMs += 60_000
      queries = []
    })

    describe('opening an issue', () => {
      it('reads once however often it is opened, and not again until there is a reason', async () => {
        const [first] = await Promise.all([open(), refreshIssue()])
        expect(first).toMatchObject({ result: { status: 'refreshed' }, readAt: nowMs })
        expect(first.comments).toHaveLength(1)
        expect(count('RailIssueActivity')).toBe(1)

        nowMs += ISSUE_UNCHANGED_REUSE_MS - 1
        expect(await open()).toMatchObject({ result: { status: 'cooldown' }, comments: first.comments, events: first.events })
        expect(count('RailIssueActivity')).toBe(1)
        nowMs += 1
        await open()
        expect(count('RailIssueActivity')).toBe(2)
      })

      it('reads again when the board says there is news', async () => {
        await open()
        remoteItemsByProject.PVT_A[0].content.updatedAt = '2026-12-08T09:00:00Z'
        nowMs += FOCUS_SYNC_COOLDOWN_MS
        await engine.refreshCurrentView('focus')
        await open()
        await open()
        expect(count('RailIssueActivity')).toBe(2)
      })

      it('looks at an open pull request more often, because its checks change without a trace', async () => {
        openPullRequest = true
        await open()
        nowMs += ISSUE_OPEN_PR_REUSE_MS
        await open()
        expect(count('RailIssueActivity')).toBe(2)
      })

      it('reads an issue that was just edited here again, also when the edit went out meanwhile', async () => {
        await open()
        engine.updateIssueContent({ projectItemId: 'PVTI_PVT_A_1', issueId: DEMO.issueId, title: 'New', body: '' })
        await engine.flushOutbox()
        await open()
        expect(count('RailIssueActivity')).toBe(2)
      })

      it('refreshes by hand after ten seconds, whatever the budget', async () => {
        await open()
        nowMs += 4_000
        expect(await refreshIssue()).toMatchObject({ result: { status: 'cooldown', cooldownRemainingSec: 6 } })
        nowMs += 6_000
        expect((await refreshIssue()).result).toEqual({ status: 'refreshed' })
        expect(count('RailIssueActivity')).toBe(2)
      })

      it('below a fifth of the quota, opens new issues but leaves known ones alone', async () => {
        answer = (query) =>
          query.includes('RailIssueActivity')
            ? Response.json(
                { data: { node: { comments: { nodes: [] } } } },
                { headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '400', 'x-ratelimit-reset': String(nowMs / 1000 + 3000) } }
              )
            : undefined
        await open()
        nowMs += 20 * 60_000
        expect((await open()).result.status).toBe('cooldown')
        expect(count('RailIssueActivity')).toBe(1)
        expect((await open('I_PVT_B_1')).result.status).toBe('refreshed')
        expect((await refreshIssue()).result.status).toBe('refreshed')
        expect(count('RailIssueActivity')).toBe(3)
      })

      it('asks nothing while rate limited and keeps showing what it has', async () => {
        openPullRequest = true
        const before = await open()
        answer = (query) => (query.includes('RailIssueActivity') ? limited() : undefined)
        nowMs += ISSUE_OPEN_PR_REUSE_MS
        const during = await open()
        expect(during).toMatchObject({ result: { status: 'rate_limited' }, comments: before.comments, events: before.events, linkedPrs: before.linkedPrs })
        // One refusal is enough: no second try with a smaller query.
        expect(count('RailIssue')).toBe(2)

        queries = []
        await open('I_PVT_B_1')
        await refreshIssue()
        expect(queries).toEqual([])
      })

      it('offline: tries once per opening, not three times over, and does not clear the activity', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        try {
          const before = await open()
          answer = () => new TypeError('fetch failed')
          nowMs += ISSUE_UNCHANGED_REUSE_MS
          const reading = open()
          await vi.advanceTimersByTimeAsync(5_000)
          expect(await reading).toMatchObject({ result: { status: 'error' }, comments: before.comments, events: before.events })
          expect(count('RailIssue')).toBe(1 + 3)

          nowMs += 1_000
          expect((await open()).result.status).toBe('error')
          expect(count('RailIssue')).toBe(4)
          // By hand it can be repeated at once.
          answer = () => undefined
          expect((await refreshIssue()).result.status).toBe('refreshed')
        } finally {
          vi.useRealTimers()
        }
      })

      it('clicking through issues reads the first and the one it stops at', async () => {
        const results = [open('I_PVT_A_1')]
        for (const id of ['I_PVT_B_1', 'I_PVT_C_1']) {
          nowMs += 100
          results.push(open(id))
        }
        expect((await Promise.all(results)).map((r) => r.result.status)).toEqual(['refreshed', 'cooldown', 'refreshed'])
        expect(count('RailIssueActivity')).toBe(2)
      })
    })

    it('an account switched off and on again keeps what was just read; an account added again does not', async () => {
      await engine.syncAccountCatalog('alice')
      calls = []
      await engine.syncAccountCatalog('alice')
      expect(calls).toEqual([])
      engine.forgetAccount('alice')
      await engine.syncAccountCatalog('alice')
      expect(calls.map((c) => c.kind)).toContain('projects')
    })

    it('a look for new boards that failed waits its turn too', async () => {
      nowMs += 60 * 60_000
      answer = (query) => (query.includes('query RailProjects') ? new Response('Oops', { status: 500 }) : undefined)
      await engine.refreshCurrentView('focus')
      nowMs += FOCUS_SYNC_COOLDOWN_MS
      await engine.refreshCurrentView('focus')
      expect(count('query RailProjects')).toBe(1)
    })

    it('one repository that cannot be read does not hold back the others on the PR page', async () => {
      db.replaceRepoPullRequests('alice', 'alice/demo', [])
      db.setProjectDefaultRepo('PVT_B', null, null)
      db.setProjectDefaultRepo('PVT_C', 'R_2', 'alice/dormant')
      db.replaceRepoPullRequests('alice', 'alice/dormant', [])
      for (const repo of remoteRepos) repo.updatedAt = '2026-12-09T05:00:00Z'
      engine.setActiveContext({ activeNav: 'pull_requests', projectId: null }, { triggerImmediateSync: false })
      let first = true
      answer = (query) => {
        if (!query.includes('pullRequests(first: 30') || !first) return undefined
        first = false
        return Response.json({ errors: [{ message: 'Could not resolve to a Repository' }] })
      }
      nowMs += 60 * 60_000
      calls = []
      expect((await engine.syncPullRequests()).status).toBe('refreshed')
      const second = calls.filter((c) => c.kind === 'prs').map((c) => c.repoName)
      expect(second).toHaveLength(1)
      calls = []
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
      await engine.syncPullRequests()
      // Only the one that is still missing.
      expect(calls.filter((c) => c.kind === 'prs').map((c) => c.repoName)).not.toEqual(second)
      expect(calls.filter((c) => c.kind === 'prs')).toHaveLength(1)
    })

    it('switching through projects reads the first and the one it stops at', async () => {
      nowMs += 60 * 60_000
      for (const projectId of ['PVT_B', 'PVT_A', 'PVT_C']) {
        nowMs += 100
        engine.setActiveContext({ activeNav: 'project', projectId }, { triggerImmediateSync: true })
      }
      calls = []
      await vi.waitFor(() =>
        expect(calls.filter((c) => c.kind === 'items').map((c) => c.projectId)).toContain('PVT_C')
      )
      expect(calls.filter((c) => c.kind === 'items').map((c) => c.projectId)).not.toContain('PVT_A')
    })

    it('reads a pull request list once for the board, the PR tab and the PR page', async () => {
      nowMs += 60 * 60_000
      await engine.refreshCurrentView('manual')
      expect(calls.filter((c) => c.kind === 'prs').at(-1)).toEqual({ kind: 'prs', repoName: 'alice/demo' })
      calls = []
      expect(await engine.syncPullRequests('PVT_A')).toEqual({ status: 'refreshed' })
      expect(calls).toEqual([])
      nowMs += MANUAL_REFRESH_COOLDOWN_MS
      await engine.syncPullRequests('PVT_A')
      expect(calls).toEqual([{ kind: 'prs', repoName: 'alice/demo' }])
      await engine.refreshCurrentView('manual')
      expect(calls.filter((c) => c.kind === 'prs')).toHaveLength(1)
    })

    it('still sees which repositories changed after a refresh of the PR page was cut short', async () => {
      db.replaceRepoPullRequests('alice', 'alice/demo', [])
      db.setProjectDefaultRepo('PVT_B', null, null)
      db.setProjectDefaultRepo('PVT_C', 'R_2', 'alice/dormant')
      db.replaceRepoPullRequests('alice', 'alice/dormant', [])
      remoteRepos[1].updatedAt = '2026-12-09T05:00:00Z'
      engine.setActiveContext({ activeNav: 'pull_requests', projectId: null }, { triggerImmediateSync: false })
      answer = (query) => (query.includes('pullRequests(first: 30') ? new Response('Oops', { status: 500 }) : undefined)
      nowMs += 60 * 60_000
      expect((await engine.syncPullRequests()).status).toBe('error')
      answer = () => undefined
      calls = []
      expect((await engine.syncPullRequests()).status).toBe('refreshed')
      expect(calls).toContainEqual({ kind: 'prs', repoName: 'alice/dormant' })
    })

    it('after an automatic refresh failed, waits its turn; by hand it can be repeated at once', async () => {
      nowMs += 60 * 60_000
      nextItemsErrorByProject.PVT_A = { status: 500, body: 'Server hiccup' }
      expect((await engine.refreshCurrentView('focus')).status).toBe('error')
      calls = []
      nowMs += 1_000
      expect((await engine.refreshCurrentView('focus')).status).toBe('cooldown')
      expect(calls.filter((c) => c.kind === 'items')).toEqual([])
      expect((await engine.refreshCurrentView('manual')).status).toBe('refreshed')
    })

    it('launches from what it has when the quota is almost gone', async () => {
      const inner = globalThis.fetch
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const res = await inner(url, init)
        return new Response(res.body, {
          status: res.status,
          headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '300', 'x-ratelimit-reset': String(nowMs / 1000 + 3000) }
        })
      })
      const relaunched = new RailSyncEngine(db, () => 'dark')
      relaunched.setActiveContext({ activeNav: 'project', projectId: 'PVT_A' }, { triggerImmediateSync: false })
      calls = []
      await relaunched.start()
      expect(calls).toEqual([{ kind: 'viewer' }])
      relaunched.stopBackgroundSync()
    })

    describe('merging', () => {
      const input = {
        accountLogin: 'alice', projectId: 'PVT_A', issueId: DEMO.issueId, pullRequestId: 'PR_1',
        expectedHeadOid: 'a'.repeat(40), mergeMethod: 'SQUASH' as const
      }
      const receipt = { id: 'PR_1', state: 'MERGED', merged: true, mergedAt: '2026-12-08T10:00:00Z', headRefOid: input.expectedHeadOid }

      it('pressed twice, merges once and reads the pull request list once', async () => {
        nowMs += 60 * 60_000
        answer = (query) =>
          query.includes('mergePullRequest(input:')
            ? Response.json({ data: { mergePullRequest: { pullRequest: receipt } } })
            : undefined
        calls = []
        await Promise.all([engine.mergePullRequest(input), engine.mergePullRequest(input)])
        await vi.waitFor(() => expect(calls.some((c) => c.kind === 'items')).toBe(true))
        await engine.syncProject('PVT_A')
        expect(count('mergePullRequest(input:')).toBe(1)
        expect(calls.filter((c) => c.kind === 'prs')).toEqual([{ kind: 'prs', repoName: 'alice/demo' }])
      })

      it('refused, reads only the repository of that pull request', async () => {
        answer = (query) =>
          query.includes('mergePullRequest(input:')
            ? Response.json({ errors: [{ message: 'Head OID does not match' }] })
            : undefined
        calls = []
        await expect(engine.mergePullRequest({ ...input, projectId: null })).rejects.toThrow('Head OID')
        expect(calls).toEqual([{ kind: 'prs', repoName: 'alice/demo' }])
      })

      it('rate limited, pauses like any other request and then asks nothing more', async () => {
        answer = (query) => (query.includes('mergePullRequest(input:') ? limited() : undefined)
        await expect(engine.mergePullRequest(input)).rejects.toThrow('rate limit')
        const { rateLimits } = engine.getSnapshot().syncStatus
        expect(rateLimits).toEqual([{ login: 'alice', retryAt: nowMs + 1800_000 + 2_000 }])

        queries = []
        nowMs += 1_795_000
        await expect(engine.mergePullRequest(input)).rejects.toThrow('rate limit')
        await expect(engine.markPullRequestReady(input)).rejects.toThrow('rate limit')
        expect(queries).toEqual([])
        // Rail holding itself back is not a new limit, so the wait does not grow.
        expect(engine.getSnapshot().syncStatus.rateLimits).toEqual(rateLimits)
      })
    })

    describe('checking the sync workflow', () => {
      beforeEach(() => db.setProjectDefaultRepo('PVT_A', 'R_1', 'alice/demo'))

      it('shares one check, repeats it by hand after ten seconds and otherwise after ten minutes', async () => {
        await Promise.all([engine.checkProjectWorkflowSync('PVT_A'), engine.checkProjectWorkflowSync('PVT_A', { force: true })])
        expect(queries).toHaveLength(4)
        await engine.checkProjectWorkflowSync('PVT_A', { force: true })
        nowMs += MANUAL_REFRESH_COOLDOWN_MS
        await engine.checkProjectWorkflowSync('PVT_A')
        expect(queries).toHaveLength(4)
        await engine.checkProjectWorkflowSync('PVT_A', { force: true })
        expect(queries).toHaveLength(8)
      })

      it('waits out a REST limit without pausing the boards', async () => {
        answer = (url) => (url.includes('/repos/') ? limited() : undefined)
        expect((await engine.checkProjectWorkflowSync('PVT_A')).error).toContain('rate limit')
        queries = []
        expect((await engine.checkProjectWorkflowSync('PVT_A', { force: true })).error).toContain('rate limit')
        await expect(engine.setupProjectWorkflowSync({ projectId: 'PVT_A' })).rejects.toThrow('rate limit')
        expect(queries).toEqual([])
        expect(engine.getSnapshot().syncStatus.rateLimits).toEqual([])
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
