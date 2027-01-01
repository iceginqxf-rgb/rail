import { WorkstreamStore } from '@rail/core/storage'
import { GitHubProjectSync } from '@rail/core/github/github-sync'
import { WorkstreamBridge } from '../src/main/workstream-bridge'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { CONFIRM_AFTER_MS, MAX_WRITE_ATTEMPTS } from '../src/main/outbox'
import { RailSyncEngine } from '../src/main/sync-engine'
import { FOCUS_SYNC_COOLDOWN_MS } from '../src/shared/sync-policy'
import { bindDemoCheckout, FakeGitHub } from './fixtures/fake-github'

describe('saving edits to GitHub', () => {
  let dir: string
  let db: RailDatabase
  let engine: RailSyncEngine
  let github: FakeGitHub

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rail-outbox-'))
    db = new RailDatabase(join(dir, 'rail.db'))
    await db.init()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-08T12:00:00Z') })
    github = new FakeGitHub()
    vi.stubGlobal('fetch', github.fetch)
    db.upsertAccount({ login: 'alice', nodeId: 'U_alice', source: 'pat', patToken: 'test-token', enabled: true })
    const options = ['Todo', 'In Progress', 'Done', 'Canceled', 'High', 'Low', 'Urgent'].map((name) => ({ id: name, name }))
    db.replaceAccountProjects('alice', [
      {
        id: 'PVT_1', number: 1, title: 'Demo', shortDescription: '', url: '', closed: false, updatedAt: 'v1',
        statusFieldId: 'F_S', priorityFieldId: 'F_P',
        fields: [
          { id: 'F_S', projectId: 'PVT_1', name: 'Status', dataType: 'SINGLE_SELECT', options },
          { id: 'F_P', projectId: 'PVT_1', name: 'Priority', dataType: 'SINGLE_SELECT', options }
        ]
      }
    ])
    db.setProjectDefaultRepo('PVT_1', 'R_1', 'acme/demo')
    bindDemoCheckout(db, dir)
    engine = new RailSyncEngine(db)
    engine.setActiveContext({ activeNav: 'project', projectId: 'PVT_1' }, { triggerImmediateSync: false })
    github.add()
    await refresh()
  })

  afterEach(() => {
    engine.stopBackgroundSync()
    db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const wait = (ms: number): void => void vi.setSystemTime(Date.now() + ms)
  async function refresh(): Promise<void> {
    wait(FOCUS_SYNC_COOLDOWN_MS)
    await engine.refreshCurrentView('focus')
    github.requests = []
  }
  const card = (number = 1) => db.listIssues().find((i) => i.number === number)!
  const target = { projectId: 'PVT_1', projectItemId: 'PVTI_1', issueId: 'I_1' }
  const setStatus = (name: string, t = target): void => engine.updateIssueStatus({ ...t, statusOptionId: name, statusName: name })
  const setPriority = (name: string, t = target): void =>
    engine.updateIssuePriority({ ...t, priorityOptionId: name, priorityName: name })
  const create = (title: string, statusName?: string) =>
    engine.createIssue({
      projectId: 'PVT_1', accountLogin: 'alice', repoId: 'R_1', repoNameWithOwner: 'acme/demo', title, body: '',
      ...(statusName ? { statusName, statusOptionId: statusName } : {})
    })
  /** Queues edits while the first request is still on its way. */
  async function whileSending(first: () => void, then: () => void): Promise<void> {
    let release = (): void => {}
    github.hold = new Promise((r) => (release = r))
    first()
    await vi.waitFor(() => expect(github.requests.length).toBe(1))
    then()
    github.hold = null
    release()
    await engine.flushOutbox()
  }

  it('sends only the last of several edits to one field, and always ends on it', async () => {
    await whileSending(
      () => setPriority('Low'),
      () => ['High', 'Low', 'Urgent'].forEach((p) => setPriority(p))
    )
    expect(github.requests.map((r) => r.variables.optionId)).toEqual(['Low', 'Urgent'])
    expect(github.issues[0].priority).toBe('Urgent')
    expect(card()).toMatchObject({ priorityName: 'Urgent', pendingSync: false })
  })

  it('keeps edits of different fields in the order they were made', async () => {
    await whileSending(
      () => setPriority('Low'),
      () => {
        setStatus('In Progress')
        setPriority('High')
        setStatus('Done')
      }
    )
    expect(github.requests.map((r) => r.variables.optionId)).toEqual(['Low', 'Done', 'High'])
  })

  it('changes the status and closes the issue in one request', async () => {
    setStatus('Canceled')
    await engine.flushOutbox()
    expect(github.writes()).toEqual(['RailSetStatus'])
    expect(github.issues[0]).toMatchObject({ status: 'Canceled', state: 'CLOSED', stateReason: 'NOT_PLANNED' })
    setStatus('Todo')
    await engine.flushOutbox()
    expect(github.issues[0]).toMatchObject({ status: 'Todo', state: 'OPEN' })
  })

  it('leaves the issue open when it was moved to Done and back before anything was sent', async () => {
    await whileSending(
      () => setPriority('Low'),
      () => ['Done', 'Todo'].forEach((s) => setStatus(s))
    )
    expect(github.requests.at(-1)!.query).not.toContain('state:')
    expect(card()).toMatchObject({ state: 'OPEN', statusName: 'Todo', pendingSync: false })
  })

  it('reopens the issue when moving it to Done may have gone through before the connection dropped', async () => {
    github.fail('RailSetStatus', 'drop after')
    setStatus('Done')
    await engine.flushOutbox()
    github.faults = []
    setStatus('Todo')
    await engine.flushOutbox()
    expect(github.issues[0]).toMatchObject({ state: 'OPEN', status: 'Todo' })
  })

  it('never sends an older value after a newer one when the first attempt fails', async () => {
    github.fail('RailSetStatus', 'drop after', 1)
    await whileSending(
      () => setStatus('Done'),
      () => setStatus('Todo')
    )
    setStatus('In Progress')
    await engine.flushOutbox()
    expect(github.issues[0]).toMatchObject({ state: 'OPEN', status: 'In Progress' })
    expect(github.requests.map((r) => r.variables.optionId)).toEqual(['Done', 'Todo', 'In Progress'])
    expect(db.listOutbox()).toEqual([])
  })

  it('keeps a priority that could not be saved, while the rest of the card follows GitHub', async () => {
    github.fail('RailSetField', 'reject')
    setStatus('In Progress')
    setPriority('Urgent')
    await engine.flushOutbox()
    Object.assign(github.issues[0], { status: 'Done', title: 'Renamed elsewhere', version: 9 })
    await refresh()
    expect(card()).toMatchObject({ priorityName: 'Urgent', statusName: 'Done', title: 'Renamed elsewhere', pendingSync: true })
  })

  it('sends an edit again after the connection drops, as often as it takes', async () => {
    github.fail('RailSetStatus', 'drop after', 1)
    github.fail('RailSetStatus', 'drop before', 2 * MAX_WRITE_ATTEMPTS)
    setStatus('Done')
    for (let i = 0; i < 2 * MAX_WRITE_ATTEMPTS; i++) await engine.flushOutbox()
    expect(engine.getSnapshot().syncStatus).toMatchObject({ pendingOutbox: 1, stuckWrites: [] })
    await engine.flushOutbox()
    await engine.flushOutbox()
    expect(github.issues[0]).toMatchObject({ status: 'Done', state: 'CLOSED' })
    expect(card().pendingSync).toBe(false)
  })

  describe('an edit GitHub keeps rejecting', () => {
    beforeEach(async () => {
      github.fail('RailSetField', 'reject')
      setPriority('Urgent')
      for (let i = 0; i < MAX_WRITE_ATTEMPTS + 3; i++) await engine.flushOutbox()
    })

    it('stops after a few tries and says so', () => {
      expect(github.writes()).toHaveLength(MAX_WRITE_ATTEMPTS)
      expect(engine.getSnapshot().syncStatus.stuckWrites).toEqual([
        { id: expect.any(Number), kind: 'update_priority', state: 'failed', issueNumber: 1, issueTitle: 'Issue 1', error: 'Resource not accessible' }
      ])
      expect(card()).toMatchObject({ priorityName: 'Urgent', syncOutcome: 'failed' })
    })

    it('goes through on a retry once the cause is gone', async () => {
      github.faults = []
      await engine.retryWrite(engine.getSnapshot().syncStatus.stuckWrites[0].id)
      expect(github.issues[0].priority).toBe('Urgent')
      expect(card().syncOutcome).toBe('synced')
    })

    it('shows GitHub\'s value again when discarded', async () => {
      await engine.discardWrite(engine.getSnapshot().syncStatus.stuckWrites[0].id)
      expect(card()).toMatchObject({ priorityName: null, syncOutcome: 'synced' })
      expect(db.listOutbox()).toEqual([])
    })

    it('is replaced by a newer edit, and settled when GitHub already has the value', async () => {
      github.issues[0].priority = 'Urgent'
      await refresh()
      expect(engine.getSnapshot().syncStatus.stuckWrites).toEqual([])
      expect(card().syncOutcome).toBe('synced')
      github.faults = []
      setPriority('Low')
      await engine.flushOutbox()
      expect(github.issues[0].priority).toBe('Low')
    })
  })

  describe('creating an issue', () => {
    it('publishes only the newly confirmed card to the open task page and overview', async () => {
      const root = realpathSync.native(dir)
      const events = vi.fn()
      const bridge = new WorkstreamBridge(db, events, () => [])
      const store = new WorkstreamStore({ workspaceRoot: root })
      try {
        const original = store.listTasks().tasks[0]
        store.updateTask(original.id, { title: 'Newer host edit' })
        bridge.watchProject(root, 'PVT_1')
        create('Published now', 'Done')
        await engine.flushOutbox()
        expect(card(2).pendingSync).toBe(false)
        expect(store.readTask(original.id)?.title).toBe('Newer host edit')
        expect(bridge.getProjectBrief(root, 'PVT_1').board).toMatchObject({ totalTasks: 2, doneTasksTotal: 1 })
        const snapshot = await bridge.callTool(root, 'app_get_snapshot', {}, 'PVT_1')
        expect(snapshot.structuredContent).toMatchObject({ tasks: expect.arrayContaining([
          expect.objectContaining({ title: 'Published now', status: 'done',
            githubIssue: expect.objectContaining({ number: 2, projectItemId: 'PVTI_2' }) })
        ]) })
        expect(github.requests.some(r => r.operation.startsWith('RailBoard'))).toBe(false)
        await vi.waitFor(() => expect(events).toHaveBeenCalledWith(expect.objectContaining({
          scope: 'project', boardId: 'PVT_1', workspaceRoot: root
        })), { timeout: 3000 })
      } finally { bridge.dispose() }
    })

    it('fills an empty workspace only after GitHub confirms the card and never replays a failed local import', async () => {
      const root = join(dir, 'empty')
      bindDemoCheckout(db, root)
      const store = new WorkstreamStore({ workspaceRoot: root })
      github.fail('RailCreateIssue', 'reject')
      create('First card')
      await engine.flushOutbox()
      expect(store.listTasks().tasks).toEqual([])
      github.faults = []
      await engine.flushOutbox()
      expect(store.listTasks().tasks).toMatchObject([{ title: 'First card', githubIssue: { number: 2 } }])
      vi.spyOn(GitHubProjectSync.prototype, 'applyRemoteItems').mockImplementationOnce(() => { throw new Error('Local error') })
      create('Already saved')
      await engine.flushOutbox()
      await engine.flushOutbox()
      expect(db.listOutbox()).toEqual([])
      expect(github.issues.filter(i => i.title === 'Already saved')).toHaveLength(1)
    })

    it('keeps an already imported task when the creation is confirmed later', async () => {
      const store = new WorkstreamStore({ workspaceRoot: dir })
      await whileSending(() => create('Desktop title'), () => {
        new GitHubProjectSync(store).applyRemoteItems([{ itemId: 'PVTI_2', number: 2, repo: 'acme/demo',
          title: 'Host edit', url: 'https://github.com/acme/demo/issues/2', statusName: 'Done' }])
      })
      expect(store.listTasks().tasks.filter(t => t.githubIssue?.number === 2))
        .toMatchObject([{ title: 'Host edit', status: 'done' }])
    })

    it('creates it once, then sets its status and closes it when it starts out as done', async () => {
      create('Shipped already', 'Done')
      await engine.flushOutbox()
      expect(github.writes()).toEqual(['RailCreateIssue', 'RailSetStatus'])
      expect(github.issues[1]).toMatchObject({ title: 'Shipped already', status: 'Done', state: 'CLOSED' })
      expect(card(2)).toMatchObject({ issueId: 'I_2', projectItemId: 'PVTI_2', pendingSync: false, syncOutcome: 'synced' })
    })

    it('does not create it twice when only the step after it fails', async () => {
      vi.spyOn(github, 'add').mockImplementation((patch) => FakeGitHub.prototype.add.call(github, { ...patch, onBoard: false }))
      github.fail('RailAddToBoard', 'reject', 1)
      create('Once')
      await engine.flushOutbox()
      await engine.flushOutbox()
      expect(github.writes()).toEqual(['RailCreateIssue', 'RailAddToBoard', 'RailAddToBoard'])
      expect(card(2).projectItemId).toBe('PVTI_2')
    })

    it('holds edits and comments made meanwhile, then sends them to the real issue', async () => {
      github.fail('RailCreateIssue', 'reject')
      const temp = create('Draft', 'Todo')
      await engine.flushOutbox()
      github.faults = []
      github.requests = []
      const ids = { projectId: 'PVT_1', projectItemId: temp.projectItemId, issueId: temp.issueId }
      setStatus('Done', ids)
      setPriority('High', ids)
      engine.updateIssueContent({ projectItemId: ids.projectItemId, issueId: ids.issueId, title: 'Final title', body: 'Text' })
      engine.addComment('alice', ids.issueId, 'First!')
      await engine.flushOutbox()
      expect(github.issues[1]).toMatchObject({ title: 'Final title', body: 'Text', status: 'Done', state: 'CLOSED', priority: 'High' })
      expect(github.comments).toMatchObject([{ issueId: 'I_2', body: 'First!' }])
      expect(github.writes().filter((w) => w === 'RailCreateIssue')).toHaveLength(1)
      expect(db.listOutbox()).toEqual([])
      expect(card(2)).toMatchObject({ title: 'Final title', statusName: 'Done', pendingSync: false })
    })

    it('finds it later when GitHub created it but the answer got lost', async () => {
      for (let i = 0; i < 12; i++) github.add({ onBoard: false, createdAt: '2026-01-01T00:00:00Z' })
      github.fail('RailCreateIssue', 'drop after')
      github.fail('RailConfirmIssue', 'drop before', 3)
      create('Lost answer')
      await engine.flushOutbox()
      expect(engine.getSnapshot().syncStatus.stuckWrites).toMatchObject([{ kind: 'create_issue', state: 'uncertain', issueTitle: 'Lost answer' }])
      await engine.flushOutbox()
      wait(CONFIRM_AFTER_MS)
      await engine.flushOutbox()
      expect(github.writes()).toEqual(['RailCreateIssue'])
      expect(engine.getSnapshot().syncStatus.stuckWrites).toEqual([])
      expect(db.listIssues().filter((i) => i.title === 'Lost answer')).toMatchObject([{ number: 14, syncOutcome: 'synced' }])
      const store = new WorkstreamStore({ workspaceRoot: dir })
      expect(store.listTasks().tasks.filter(t => t.githubIssue?.number === 14)).toMatchObject([{ title: 'Lost answer' }])
    })

    it('sends it again only after GitHub shows that it was never created', async () => {
      github.fail('*', 'drop before', 4)
      create('Made offline')
      await engine.flushOutbox()
      expect(github.issues).toHaveLength(1)
      wait(CONFIRM_AFTER_MS - 1)
      await engine.flushOutbox()
      expect(github.issues).toHaveLength(1)
      wait(1)
      await engine.flushOutbox()
      expect(github.requests.at(-2)!.operation).toBe('RailConfirmIssue')
      expect(github.issues.filter((i) => i.title === 'Made offline')).toHaveLength(1)
      expect(card(2).syncOutcome).toBe('synced')
    })

    it('does not send it again while the look on GitHub is refused', async () => {
      github.fail('RailCreateIssue', 'drop after', 1)
      github.fail('RailConfirmIssue', 'reject')
      create('Hidden')
      for (let i = 0; i <= MAX_WRITE_ATTEMPTS; i++) {
        await engine.flushOutbox()
        wait(CONFIRM_AFTER_MS)
      }
      expect(github.writes()).toEqual(['RailCreateIssue'])
      expect(engine.getSnapshot().syncStatus.stuckWrites).toMatchObject([{ state: 'uncertain' }])
    })

    it('looks for it first when Rail quit before the answer came back', async () => {
      github.hold = new Promise(() => {})
      create('Quit too soon')
      void engine.flushOutbox()
      await vi.waitFor(() => expect(github.requests.length).toBe(1))
      github.hold = null
      github.add({ title: 'Quit too soon' })

      const reopened = new RailDatabase(join(dir, 'rail.db'))
      await reopened.init()
      wait(CONFIRM_AFTER_MS)
      await new RailSyncEngine(reopened).flushOutbox()
      expect(github.writes()).toEqual(['RailCreateIssue'])
      expect(reopened.listIssues().map((i) => i.number).sort()).toEqual([1, 2])
      reopened.close()
    })

    it('leaves the choice to the person when two issues could be the one', async () => {
      github.fail('RailCreateIssue', 'drop before')
      create('Twin')
      await engine.flushOutbox()
      github.add({ title: 'Twin' })
      github.add({ title: 'Twin' })
      wait(CONFIRM_AFTER_MS)
      await engine.flushOutbox()
      expect(github.writes()).toEqual(['RailCreateIssue'])
      expect(engine.getSnapshot().syncStatus.stuckWrites).toHaveLength(1)
    })

    it('disappears with everything queued for it when discarded', async () => {
      github.fail('RailCreateIssue', 'drop before')
      const temp = create('Never mind')
      await engine.flushOutbox()
      setPriority('High', { projectId: 'PVT_1', projectItemId: temp.projectItemId, issueId: temp.issueId })
      engine.addComment('alice', temp.issueId, 'Comment')
      await engine.discardWrite(engine.getSnapshot().syncStatus.stuckWrites[0].id)
      expect(db.listOutbox()).toEqual([])
      expect(db.listIssues().map((i) => i.title)).toEqual(['Issue 1'])
      expect(db.listIssueComments(temp.issueId)).toEqual([])
    })
  })

  it('shows the newest comments, the real total, and one that is still waiting to be sent', async () => {
    github.comments = Array.from({ length: 75 }, (_, i) => ({
      id: `C_${i + 1}`, issueId: 'I_1', body: `Comment ${i + 1}`, createdAt: '2026-12-01T00:00:00Z'
    }))
    github.fail('RailAddComment', 'reject')
    engine.addComment('alice', 'I_1', 'Waiting')
    await engine.flushOutbox()
    const { comments } = await engine.loadIssueComments('alice', 'I_1')
    expect(comments).toHaveLength(61)
    expect(comments.at(-2)!.body).toBe('Comment 75')
    expect(comments.at(-1)!.body).toBe('Waiting')
    expect(card().commentsCount).toBe(76)
  })
})
