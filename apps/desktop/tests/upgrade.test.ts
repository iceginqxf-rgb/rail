import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RailDatabase } from '../src/main/db'
import { RailSyncEngine } from '../src/main/sync-engine'
import { bindDemoCheckout, FakeGitHub } from './fixtures/fake-github'

/**
 * The fixture holds a board with three cards and five edits made offline: a status and a priority
 * on #1, a title and a comment on #2, and a new issue.
 */
describe('opening a database from Rail 0.3.4', () => {
  let dir: string
  let path: string
  let db: RailDatabase
  let github: FakeGitHub

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'rail-upgrade-'))
    path = join(dir, 'rail.db')
    const SQL = await initSqlJs()
    const old = new SQL.Database()
    old.exec(readFileSync(join(__dirname, 'fixtures/rail-0.3.4.sql'), 'utf8'))
    writeFileSync(path, Buffer.from(old.export()))
    old.close()

    github = new FakeGitHub()
    github.add({ title: 'Two edits waiting' })
    github.add({ title: 'Title edit waiting' })
    github.add({ title: 'Untouched', status: 'In Progress' })
    vi.stubGlobal('fetch', github.fetch)
    db = new RailDatabase(path)
    await db.init()
    bindDemoCheckout(db, dir)
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
    vi.unstubAllGlobals()
  })

  async function syncBoard(): Promise<void> {
    const engine = new RailSyncEngine(db)
    await engine.flushOutbox()
    await engine.syncProject('PVT_1', { force: true, bypassCooldown: true })
  }
  const card = (title: string) => db.listIssues().find((i) => i.title === title)

  it('keeps every unsent edit, on screen and in the queue, while GitHub refuses them', async () => {
    for (const write of ['RailSetStatus', 'RailSetField', 'RailCloseIssue', 'RailUpdateIssue', 'RailCreateIssue', 'RailAddComment']) {
      github.fail(write, 'reject')
    }
    await syncBoard()
    db.close()
    db = new RailDatabase(path)
    await db.init()

    expect(card('Two edits waiting')).toMatchObject({ statusName: 'Done', state: 'CLOSED', priorityName: 'High', pendingSync: true })
    expect(card('New title')).toMatchObject({ number: 2, body: 'New body', pendingSync: true })
    expect(card('Made offline')).toMatchObject({ statusName: 'In Progress', priorityName: 'Low', pendingSync: true })
    expect(card('Untouched')).toMatchObject({ statusName: 'In Progress', pendingSync: false })
    expect(db.listIssueComments('I_2').map((c) => c.body)).toEqual(['Waiting comment'])
    expect(db.listOutbox().map((op) => op.opType)).toEqual([
      'update_status', 'update_priority', 'update_issue_content', 'add_comment', 'create_issue'
    ])
    expect(db.getSetting('theme', '')).toBe('dark')
  })

  it('sends each of them once and ends up with what GitHub has', async () => {
    await syncBoard()
    expect(db.listOutbox()).toEqual([])
    expect(github.issues).toMatchObject([
      { status: 'Done', state: 'CLOSED', priority: 'High' },
      { title: 'New title', body: 'New body' },
      { title: 'Untouched' },
      { title: 'Made offline', status: 'In Progress', priority: 'Low', state: 'OPEN' }
    ])
    expect(github.issues).toHaveLength(4)
    expect(github.comments).toMatchObject([{ issueId: 'I_2', body: 'Waiting comment' }])
    expect(db.listIssues()).toHaveLength(4)
    expect(db.listIssues().every((i) => !i.pendingSync && i.number > 0)).toBe(true)
  })
})
