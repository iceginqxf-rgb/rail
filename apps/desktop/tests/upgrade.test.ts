import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import initSqlJs from 'sql.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'

const fixturePath = fileURLToPath(new URL('./fixtures/rail-0.3.4.sql', import.meta.url))

describe('opening a database from Rail 0.3.4', () => {
  let dir: string
  let dbPath: string

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rail-upgrade-')))
    dbPath = path.join(dir, 'rail.db')
    const SQL = await initSqlJs()
    const old = new SQL.Database()
    old.exec(fs.readFileSync(fixturePath, 'utf8'))
    fs.writeFileSync(dbPath, Buffer.from(old.export()))
    old.close()
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  async function rawTablesAndArchive(): Promise<{
    tables: string[]
    rows: unknown[][]
  }> {
    const SQL = await initSqlJs()
    const raw = new SQL.Database(fs.readFileSync(dbPath))
    try {
      const tables = (raw.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values ?? [])
        .map((row) => String(row[0]))
      const archive = raw.exec(
        'SELECT id, account_login, op_type, payload_json, created_at, attempts, last_error ' +
        'FROM legacy_outbox_archive ORDER BY id'
      )[0]?.values ?? []
      return { tables, rows: archive }
    } finally {
      raw.close()
    }
  }

  it('archives unsent outbox edits, removes legacy tables, and keeps surviving data', async () => {
    const db = new RailDatabase(dbPath)
    await db.init()

    expect(db.listAccounts().map((account) => account.login)).toEqual(['alice'])
    expect(db.getSetting('theme', '')).toBe('dark')
    expect(db.listIssues()).toHaveLength(4)
    expect(db.listIssues().find((issue) => issue.number === 3)?.title).toBe('Untouched')
    expect(db.listIssueComments('I_2').map((comment) => comment.body)).toEqual(['Waiting comment'])
    db.close()

    const first = await rawTablesAndArchive()
    expect(first.rows).toHaveLength(5)
    expect(first.rows[0]).toEqual([
      1,
      'alice',
      'update_status',
      '{"projectId":"PVT_1","projectItemId":"PVTI_1","issueId":"I_1","statusFieldId":"F_S","statusOptionId":"Done","prevState":"OPEN","nextState":"CLOSED","nextStateReason":"COMPLETED"}',
      '2026-12-28T17:17:03.755Z',
      0,
      null
    ])
    expect(first.rows.map((row) => row[2])).toEqual([
      'update_status',
      'update_priority',
      'update_issue_content',
      'add_comment',
      'create_issue'
    ])
    expect(String(first.rows[4][3])).toContain('Made offline')
    expect(first.tables).not.toContain('outbox')
    expect(first.tables).not.toContain('projects')
    expect(first.tables).not.toContain('project_fields')
    expect(first.tables).toContain('legacy_outbox_archive')

    // Reopening stays idempotent and preserves the archived snapshot and live data.
    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(reopened.getSetting('theme', '')).toBe('dark')
    expect(reopened.listIssues()).toHaveLength(4)
    reopened.close()

    const second = await rawTablesAndArchive()
    expect(second.rows).toEqual(first.rows)
  })
})
