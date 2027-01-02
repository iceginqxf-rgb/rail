import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamStore } from '@rail/core/storage'
import { RailDatabase } from '../src/main/db'
import { RailSyncEngine } from '../src/main/sync-engine'
import { WorkstreamBridge } from '../src/main/workstream-bridge'
import { WorkspaceManager } from '../src/main/workspace-manager'

vi.mock('../src/main/gh-auth', () => ({
  discoverGhAccounts: async () => [],
  getGhTokenForUser: async () => null
}))

const cleanup: Array<() => void> = []

afterEach(() => {
  for (const fn of cleanup.splice(0)) {
    try {
      fn()
    } catch {
      // Ignore cleanup failures after a failed test.
    }
  }
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function setupWorkspace() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-task-issue-')))
  const root = path.join(base, 'workspace')
  const registryDir = path.join(base, 'registry')
  const homeDir = path.join(base, 'home')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(registryDir, { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  const db = new RailDatabase(path.join(base, 'rail.db'))
  await db.init()
  const manager = new WorkspaceManager(db, { homeDir, registryDirs: [registryDir] })
  const bridge = new WorkstreamBridge(db, () => {}, manager)
  db.upsertAccount({ login: 'seed', nodeId: 'U_seed', source: 'pat', patToken: 'token-seed', enabled: true })
  db.replaceAccountRepos('seed', [{
    id: 'repo-1',
    accountLogin: 'seed',
    nameWithOwner: 'org/app',
    isPrivate: false,
    updatedAt: ''
  }])
  const created = manager.createWorkspaceOneStep({ root, repoIds: [], workstreamName: 'Core' })
  manager.addWorkspaceRepo(root, { github: { owner: 'org', repo: 'app' } })
  db.removeAccount('seed')
  const workstreamId = created.workstream.id
  const store = new WorkstreamStore({
    workspaceRoot: root,
    workstreamId,
    createIfMissing: false,
    followProjectHost: true,
    sourceView: 'native'
  })
  const task = store.createTask({ title: 'Current local task' })
  cleanup.push(() => {
    bridge.dispose()
    db.close()
    fs.rmSync(base, { recursive: true, force: true })
  })
  return { base, root, db, manager, bridge, workstreamId, taskId: task.id }
}

describe('Desktop task GitHub Issue lookup and linking', () => {
  it('queries with the configured repository account and persists link and unlink on the local task', async () => {
    const { root, db, bridge, workstreamId, taskId } = await setupWorkspace()
    db.upsertAccount({ login: 'alice', nodeId: 'U_alice', source: 'pat', patToken: 'token-alice', enabled: true })
    db.upsertAccount({ login: 'bob', nodeId: 'U_bob', source: 'pat', patToken: 'token-bob', enabled: true })
    db.replaceAccountRepos('bob', [{
      id: 'repo-1',
      accountLogin: 'bob',
      nameWithOwner: 'org/app',
      isPrivate: false,
      updatedAt: ''
    }])

    const calls: Array<{ url: string; auth: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers as HeadersInit | undefined)
      calls.push({ url, auth: headers.get('authorization') ?? '' })
      return Response.json({
        number: 12,
        title: 'Repair task link',
        state: 'open',
        html_url: 'https://github.com/org/app/issues/12',
        node_id: 'I_12'
      })
    }))
    const engine = new RailSyncEngine(db)
    cleanup.push(() => engine.stopBackgroundSync())

    const issue = await engine.lookupGitHubIssue('org', 'app', 12)
    expect(issue).toMatchObject({
      owner: 'org',
      repo: 'app',
      number: 12,
      title: 'Repair task link',
      state: 'open',
      url: 'https://github.com/org/app/issues/12'
    })
    expect(calls).toEqual([{
      url: 'https://api.github.com/repos/org/app/issues/12',
      auth: 'bearer token-bob'
    }])

    const linked = bridge.linkTaskIssue(root, workstreamId, taskId, {
      owner: issue.owner,
      repo: issue.repo,
      number: issue.number,
      url: issue.url
    })
    expect(linked).toMatchObject({
      id: taskId,
      title: 'Current local task',
      githubIssue: {
        owner: 'org',
        repo: 'app',
        number: 12,
        url: 'https://github.com/org/app/issues/12'
      }
    })
    const rows = bridge.listTaskIssueRows(root, workstreamId)
    expect(rows).toEqual([expect.objectContaining({
      id: taskId,
      githubIssue: expect.objectContaining({ owner: 'org', repo: 'app', number: 12 })
    })])

    const taskFile = path.join(
      root,
      '.workstream',
      'streams',
      workstreamId,
      'tasks',
      taskId,
      'task.json'
    )
    const onDisk = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as {
      githubIssue?: { owner: string; repo: string; number: number; url: string } | null
    }
    expect(onDisk.githubIssue).toEqual({
      owner: 'org',
      repo: 'app',
      number: 12,
      url: 'https://github.com/org/app/issues/12'
    })

    const unlinked = bridge.unlinkTaskIssue(root, workstreamId, taskId)
    expect(unlinked.githubIssue).toBeNull()
    const afterUnlink = JSON.parse(fs.readFileSync(taskFile, 'utf8')) as {
      githubIssue?: { owner: string; repo: string; number: number; url: string } | null
    }
    expect(afterUnlink.githubIssue).toBeNull()
  })

  it('falls back to another configured account when the first lacks repository access', async () => {
    const { db } = await setupWorkspace()
    db.upsertAccount({ login: 'alice', nodeId: 'U_alice', source: 'pat', patToken: 'token-alice', enabled: true })
    db.upsertAccount({ login: 'bob', nodeId: 'U_bob', source: 'pat', patToken: 'token-bob', enabled: true })
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers as HeadersInit | undefined)
      const auth = headers.get('authorization') ?? ''
      if (auth.includes('token-alice')) {
        return Response.json({ message: 'Not Found' }, { status: 404 })
      }
      return Response.json({
        number: 3,
        title: 'Fallback issue',
        state: 'closed',
        html_url: 'https://github.com/org/app/issues/3'
      })
    }))
    const engine = new RailSyncEngine(db)
    cleanup.push(() => engine.stopBackgroundSync())

    const issue = await engine.lookupGitHubIssue('org', 'app', 3)
    expect(issue).toMatchObject({ number: 3, title: 'Fallback issue', state: 'closed' })
    const tokens = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([, init]) => {
      const headers = new Headers((init as RequestInit | undefined)?.headers as HeadersInit | undefined)
      return headers.get('authorization')
    })
    expect(tokens).toEqual(['bearer token-alice', 'bearer token-bob'])
  })
})
