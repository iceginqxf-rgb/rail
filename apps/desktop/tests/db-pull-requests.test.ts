import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { afterEach, describe, expect, it } from 'vitest'
import { RailDatabase } from '../src/main/db'
import type { RailPullRequest } from '../src/shared/types'

const dirs: string[] = []

function tempDbPath(prefix = 'rail-db-prs-'): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  dirs.push(dir)
  return path.join(dir, 'rail.db')
}

function pullRequest(accountLogin: string, overrides: Partial<RailPullRequest> = {}): RailPullRequest {
  return {
    id: 'PR_shared',
    accountLogin,
    repoNameWithOwner: 'org/shared',
    number: 7,
    title: `PR ${accountLogin}`,
    body: '',
    url: 'https://github.com/org/shared/pull/7',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefName: 'feature',
    headRefOid: 'a'.repeat(40),
    baseRefName: 'main',
    additions: 1,
    deletions: 0,
    changedFiles: 1,
    reviewDecision: null,
    checksState: null,
    authorLogin: 'dev',
    authorAvatarUrl: '',
    createdAt: '2027-01-01T00:00:00Z',
    updatedAt: '2027-01-01T00:00:00Z',
    mergedAt: null,
    closingIssues: [],
    agentSessions: [],
    ...overrides
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('RailDatabase pull request account isolation', () => {
  it('stores the same repository PR for two accounts and replaces only one account scope', async () => {
    const dbPath = tempDbPath()
    const db = new RailDatabase(dbPath)
    await db.init()

    db.replaceRepoPullRequests('alice', 'org/shared', [
      pullRequest('alice', { title: 'Alice PR' })
    ])
    db.replaceRepoPullRequests('bob', 'org/shared', [
      pullRequest('bob', { title: 'Bob PR' })
    ])

    let rows = db.listPullRequests()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => [row.id, row.accountLogin, row.title]).sort()).toEqual([
      ['PR_shared', 'alice', 'Alice PR'],
      ['PR_shared', 'bob', 'Bob PR']
    ])

    db.replaceRepoPullRequests('alice', 'org/shared', [
      pullRequest('alice', { title: 'Alice refreshed' })
    ])
    rows = db.listPullRequests()
    expect(rows).toHaveLength(2)
    expect(rows.find((row) => row.accountLogin === 'alice')?.title).toBe('Alice refreshed')
    expect(rows.find((row) => row.accountLogin === 'bob')?.title).toBe('Bob PR')

    db.updatePullRequestState('PR_shared', {
      state: 'MERGED',
      mergedAt: '2027-02-02T00:00:00Z'
    }, {
      accountLogin: 'bob',
      repoNameWithOwner: 'org/shared',
      number: 7
    })
    rows = db.listPullRequests()
    expect(rows.find((row) => row.accountLogin === 'alice')?.state).toBe('OPEN')
    expect(rows.find((row) => row.accountLogin === 'bob')?.state).toBe('MERGED')

    db.replaceRepoPullRequests('bob', 'org/shared', [])
    rows = db.listPullRequests()
    expect(rows.map((row) => row.accountLogin)).toEqual(['alice'])
    db.close()

    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(reopened.listPullRequests().map((row) => row.accountLogin)).toEqual(['alice'])
    reopened.close()
  })

  it('migrates a legacy single-column PR primary key to (account_login, repo_name, number)', async () => {
    const dbPath = tempDbPath('rail-db-prs-migrate-')
    const SQL = await initSqlJs()
    const legacy = new SQL.Database()
    legacy.exec(`
      CREATE TABLE pull_requests (
        id TEXT PRIMARY KEY,
        account_login TEXT NOT NULL,
        repo_name TEXT NOT NULL,
        number INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        body TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'OPEN',
        is_draft INTEGER NOT NULL DEFAULT 0,
        mergeable TEXT NOT NULL DEFAULT 'UNKNOWN',
        merge_state_status TEXT,
        head_ref_name TEXT NOT NULL DEFAULT '',
        base_ref_name TEXT NOT NULL DEFAULT '',
        additions INTEGER NOT NULL DEFAULT 0,
        deletions INTEGER NOT NULL DEFAULT 0,
        changed_files INTEGER NOT NULL DEFAULT 0,
        review_decision TEXT,
        checks_state TEXT,
        author_login TEXT NOT NULL DEFAULT '',
        author_avatar_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT '',
        merged_at TEXT,
        closing_issues_json TEXT NOT NULL DEFAULT '[]',
        agent_sessions_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX idx_prs_repo ON pull_requests(repo_name);
      CREATE INDEX idx_prs_state_updated ON pull_requests(state, updated_at DESC);
      INSERT INTO pull_requests(
        id, account_login, repo_name, number, title, url, state, updated_at
      ) VALUES (
        'PR_legacy', 'alice', 'org/shared', 7, 'Legacy PR',
        'https://github.com/org/shared/pull/7', 'OPEN', '2027-01-01T00:00:00Z'
      );
    `)
    fs.writeFileSync(dbPath, Buffer.from(legacy.export()))
    legacy.close()

    const db = new RailDatabase(dbPath)
    await db.init()
    let rows = db.listPullRequests()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'PR_legacy',
      accountLogin: 'alice',
      repoNameWithOwner: 'org/shared',
      number: 7,
      title: 'Legacy PR'
    })

    db.replaceRepoPullRequests('bob', 'org/shared', [
      pullRequest('bob', { id: 'PR_legacy', title: 'Bob PR' })
    ])
    rows = db.listPullRequests()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.accountLogin).sort()).toEqual(['alice', 'bob'])
    db.close()

    const raw = new SQL.Database(fs.readFileSync(dbPath))
    try {
      const info = raw.exec('PRAGMA table_info(pull_requests)')[0]
      const infoRows = (info?.values ?? []) as Array<[number, string, string, number, unknown, number]>
      expect(infoRows.filter((row) => Number(row[5]) > 0).map((row) => row[1]).sort()).toEqual([
        'account_login',
        'number',
        'repo_name'
      ])
    } finally {
      raw.close()
    }

    const reopened = new RailDatabase(dbPath)
    await reopened.init()
    expect(reopened.listPullRequests()).toHaveLength(2)
    reopened.close()
  })
})
