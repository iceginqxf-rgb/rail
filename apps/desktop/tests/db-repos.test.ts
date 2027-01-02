import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'
import type { RepoSummary } from '../src/shared/types'

const dirs: string[] = []

function tempDbPath(prefix = 'rail-db-repos-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  dirs.push(dir)
  return path.join(dir, 'rail.db')
}

function repo(id: string, accountLogin: string, nameWithOwner: string): RepoSummary {
  return {
    id,
    accountLogin,
    nameWithOwner,
    isPrivate: false,
    updatedAt: '2027-01-01T00:00:00.000Z'
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('RailDatabase account repository cache', () => {
  it('stores the same GitHub repository node id for multiple accounts', async () => {
    const dbPath = tempDbPath()
    const db = new RailDatabase(dbPath)
    await db.init()
    db.upsertAccount({ login: 'alice', nodeId: 'U_alice', source: 'pat', patToken: 'token-alice', enabled: true })
    db.upsertAccount({ login: 'bob', nodeId: 'U_bob', source: 'pat', patToken: 'token-bob', enabled: true })

    db.replaceAccountRepos('alice', [
      repo('R_shared', 'alice', 'org/shared'),
      repo('R_alice_only', 'alice', 'org/alice-only')
    ])
    db.replaceAccountRepos('bob', [repo('R_shared', 'bob', 'org/shared')])

    const shared = db.listRepos().filter((item) => item.id === 'R_shared')
    expect(shared.map((item) => item.accountLogin).sort()).toEqual(['alice', 'bob'])
    expect(db.listRepos()).toHaveLength(3)

    db.close()
    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(reopened.listRepos().filter((item) => item.id === 'R_shared')).toHaveLength(2)
    reopened.close()
  })

  it('rolls back the whole account cache write when an insert fails mid-transaction', async () => {
    const db = new RailDatabase(tempDbPath())
    await db.init()

    db.replaceAccountRepos('alice', [repo('R_alice', 'alice', 'org/alice')])
    db.replaceAccountRepos('bob', [repo('R_bob', 'bob', 'org/bob')])
    const before = db.listRepos()

    const broken = {
      ...repo('R_broken', 'bob', 'org/broken'),
      nameWithOwner: null
    } as unknown as RepoSummary
    expect(() => db.replaceAccountRepos('bob', [
      repo('R_replacement', 'bob', 'org/replacement'),
      broken
    ])).toThrow()

    expect(db.listRepos()).toEqual(before)
    db.replaceAccountRepos('bob', [repo('R_bob_new', 'bob', 'org/bob-new')])
    expect(db.listRepos().filter((item) => item.accountLogin === 'bob').map((item) => item.id)).toEqual(['R_bob_new'])
    db.close()
  })

  it('migrates a legacy single-column primary key to (account_login, id)', async () => {
    const dbPath = tempDbPath('rail-db-repos-migrate-')
    const SQL = await initSqlJs()
    const legacy = new SQL.Database()
    legacy.exec(`
      CREATE TABLE repos (
        id TEXT PRIMARY KEY,
        account_login TEXT NOT NULL,
        name_with_owner TEXT NOT NULL,
        is_private INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_repos_account ON repos(account_login);
      INSERT INTO repos(id, account_login, name_with_owner, is_private, updated_at)
      VALUES ('R_shared', 'alice', 'org/shared', 1, '2027-01-01T00:00:00.000Z');
    `)
    fs.writeFileSync(dbPath, Buffer.from(legacy.export()))
    legacy.close()

    const db = new RailDatabase(dbPath)
    await db.init()
    expect(db.listRepos()).toEqual([{
      id: 'R_shared',
      accountLogin: 'alice',
      nameWithOwner: 'org/shared',
      isPrivate: true,
      updatedAt: '2027-01-01T00:00:00.000Z'
    }])

    db.replaceAccountRepos('bob', [repo('R_shared', 'bob', 'org/shared')])
    expect(db.listRepos().filter((item) => item.id === 'R_shared')).toHaveLength(2)
    db.close()

    const raw = new SQL.Database(fs.readFileSync(dbPath))
    try {
      const info = raw.exec('PRAGMA table_info(repos)')[0]
      const rows = (info?.values ?? []) as Array<[number, string, string, number, unknown, number]>
      expect(rows.filter((row) => Number(row[5]) > 0).map((row) => row[1]).sort()).toEqual(['account_login', 'id'])
    } finally {
      raw.close()
    }

    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(reopened.listRepos().filter((item) => item.id === 'R_shared')).toHaveLength(2)
    reopened.close()
  })
})
