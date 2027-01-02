import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from 'sql.js'
import { extractAgentSessionsFromSignals, mergeAgentSessions } from '../shared/agent-sessions'
import { normalizeRepoKey } from '../shared/agent-dispatch'
import { isDispatchAgentCliId, isDispatchTerminalId } from '../shared/agent-dispatch'
import type {
  AgentSession,
  ApiUsageSource,
  ApiUsageSourceTotal,
  DispatchAgentCliId,
  DispatchTerminalId,
  FontSizePreference,
  GitHubAccount,
  IssueWorktreeRecord,
  LocalWorkstreamProject,
  PullRequestClosingIssueRef,
  RailComment,
  RailIssue,
  RailPullRequest,
  RailSnapshot,
  RepoSummary,
  ThemePreference
} from '../shared/types'

const require = createRequire(import.meta.url)
const API_USAGE_RETENTION_MINUTES = 24 * 60

function resolveSqlWasmPath(): string {
  return require.resolve('sql.js/dist/sql-wasm.wasm')
}

const PULL_REQUEST_COLUMN_NAMES = [
  'id', 'account_login', 'repo_name', 'number', 'title', 'body', 'url', 'state',
  'is_draft', 'mergeable', 'merge_state_status', 'head_ref_name', 'head_ref_oid',
  'base_ref_name', 'additions', 'deletions', 'changed_files', 'review_decision',
  'checks_state', 'author_login', 'author_avatar_url', 'created_at', 'updated_at',
  'merged_at', 'closing_issues_json', 'agent_sessions_json'
] as const

const PULL_REQUESTS_TABLE_BODY = `
  id TEXT NOT NULL,
  account_login TEXT NOT NULL COLLATE NOCASE,
  repo_name TEXT NOT NULL COLLATE NOCASE,
  number INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'OPEN',
  is_draft INTEGER NOT NULL DEFAULT 0,
  mergeable TEXT NOT NULL DEFAULT 'UNKNOWN',
  merge_state_status TEXT,
  head_ref_name TEXT NOT NULL DEFAULT '',
  head_ref_oid TEXT,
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
  agent_sessions_json TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (account_login, repo_name, number)
`

export function isTemporaryId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith('temp-')
}

export class RailDatabase {
  private SQL!: SqlJsStatic
  private db!: Database
  private dbPath: string
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private dirty = false

  constructor(dbPath: string) {
    this.dbPath = dbPath
  }

  async init(): Promise<void> {
    const wasmPath = resolveSqlWasmPath()
    this.SQL = await initSqlJs({ locateFile: () => wasmPath })

    if (existsSync(this.dbPath)) {
      const buf = readFileSync(this.dbPath)
      this.db = new this.SQL.Database(buf)
    } else {
      mkdirSync(dirname(this.dbPath), { recursive: true })
      this.db = new this.SQL.Database()
    }

    this.createSchema()
    this.ensureMigrations()
    this.flush()
  }

  private ensureMigrations(): void {
    const issueColumns = this.queryAll<{ name: string }>('PRAGMA table_info(issues)')
    const addIssueColumn = (name: string, definition: string) => {
      if (!issueColumns.some((c) => c.name === name)) {
        this.db.run(`ALTER TABLE issues ADD COLUMN ${name} ${definition}`)
      }
    }
    addIssueColumn('agent_sessions_json', "TEXT NOT NULL DEFAULT '[]'")
    addIssueColumn('blocked_by_json', "TEXT NOT NULL DEFAULT '[]'")
    addIssueColumn('content_updated_at', 'TEXT')

    const wtColumns = this.queryAll<{ name: string }>('PRAGMA table_info(issue_worktrees)')
    const addWorktreeColumn = (name: string, definition: string) => {
      if (!wtColumns.some((c) => c.name === name)) {
        this.db.run(`ALTER TABLE issue_worktrees ADD COLUMN ${name} ${definition}`)
      }
    }
    addWorktreeColumn('locked', 'INTEGER NOT NULL DEFAULT 0')
    addWorktreeColumn('lock_reason', 'TEXT')
    addWorktreeColumn('blocker_reason', 'TEXT')
    addWorktreeColumn('native_lock_token', 'TEXT')

    const accountColumns = this.queryAll<{ name: string }>('PRAGMA table_info(accounts)')
    if (!accountColumns.some((c) => c.name === 'paused_until')) {
      this.db.run('ALTER TABLE accounts ADD COLUMN paused_until INTEGER')
    }
    const prColumns = this.queryAll<{ name: string }>('PRAGMA table_info(pull_requests)')
    if (!prColumns.some((c) => c.name === 'head_ref_oid')) {
      this.db.run('ALTER TABLE pull_requests ADD COLUMN head_ref_oid TEXT')
    }
    this.migrateReposCompositeKey()
    this.migratePullRequestsCompositeKey()

    // Projects v2 boards and the outbox write queue are gone from Rail 2.0. Keep any
    // unsent legacy edits in a read-only archive instead of silently discarding them.
    this.archiveLegacyOutbox()
    this.db.run('DROP TABLE IF EXISTS projects')
    this.db.run('DROP TABLE IF EXISTS project_fields')
  }

  private migrateReposCompositeKey(): void {
    const columns = this.queryAll<{ name: string; pk: number }>('PRAGMA table_info(repos)')
    if (columns.length === 0) return
    const primaryKey = columns
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((column) => column.name)
    if (primaryKey.length === 2 && primaryKey.includes('account_login') && primaryKey.includes('id')) return

    this.db.run('BEGIN')
    try {
      this.db.run('DROP TABLE IF EXISTS repos__migrated')
      this.db.run(`
        CREATE TABLE repos__migrated (
          id TEXT NOT NULL,
          account_login TEXT NOT NULL,
          name_with_owner TEXT NOT NULL,
          is_private INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (account_login, id)
        )
      `)
      this.db.run(
        `INSERT INTO repos__migrated(id, account_login, name_with_owner, is_private, updated_at)
         SELECT id, account_login, name_with_owner, is_private, updated_at FROM repos`
      )
      this.db.run('DROP TABLE repos')
      this.db.run('ALTER TABLE repos__migrated RENAME TO repos')
      this.db.run('CREATE INDEX IF NOT EXISTS idx_repos_account ON repos(account_login)')
      this.db.run('COMMIT')
    } catch (error) {
      try {
        this.db.run('ROLLBACK')
      } catch {
        // Ignore rollback errors and preserve the original migration failure.
      }
      throw error
    }
  }

  private migratePullRequestsCompositeKey(): void {
    const columns = this.queryAll<{ name: string; pk: number }>('PRAGMA table_info(pull_requests)')
    if (columns.length === 0) return
    const primaryKey = columns
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((column) => column.name)
    if (
      primaryKey.length === 3 &&
      primaryKey.includes('account_login') &&
      primaryKey.includes('repo_name') &&
      primaryKey.includes('number')
    ) return
    const existingColumns = new Set(columns.map((column) => column.name))
    const commonColumns = PULL_REQUEST_COLUMN_NAMES.filter((name) => existingColumns.has(name))
    if (!commonColumns.includes('account_login') || !commonColumns.includes('repo_name') || !commonColumns.includes('number')) {
      return
    }
    this.db.run('BEGIN')
    try {
      this.db.run('DROP TABLE IF EXISTS pull_requests__migrated')
      this.db.run(`CREATE TABLE pull_requests__migrated (${PULL_REQUESTS_TABLE_BODY})`)
      const columnList = commonColumns.join(', ')
      this.db.run(
        `INSERT OR REPLACE INTO pull_requests__migrated (${columnList})
         SELECT ${columnList} FROM pull_requests`
      )
      this.db.run('DROP TABLE pull_requests')
      this.db.run('ALTER TABLE pull_requests__migrated RENAME TO pull_requests')
      this.db.run('CREATE INDEX IF NOT EXISTS idx_prs_id ON pull_requests(id)')
      this.db.run('CREATE INDEX IF NOT EXISTS idx_prs_repo ON pull_requests(repo_name)')
      this.db.run('CREATE INDEX IF NOT EXISTS idx_prs_state_updated ON pull_requests(state, updated_at DESC)')
      this.db.run('COMMIT')
    } catch (error) {
      try {
        this.db.run('ROLLBACK')
      } catch {
        // Ignore rollback errors and preserve the original migration failure.
      }
      throw error
    }
  }

  private archiveLegacyOutbox(): void {
    const exists = this.queryAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'outbox'"
    ).length > 0
    if (!exists) return
    const row = this.queryAll<{ count: number }>('SELECT COUNT(*) AS count FROM outbox')[0]
    const count = Number(row?.count ?? 0)
    if (count > 0) {
      const archiveExists = this.queryAll<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'legacy_outbox_archive'"
      ).length > 0
      if (!archiveExists) {
        this.db.run('CREATE TABLE legacy_outbox_archive AS SELECT * FROM outbox WHERE 0')
      }
      const archiveColumns = this.queryAll<{ name: string }>('PRAGMA table_info(legacy_outbox_archive)')
      if (archiveColumns.some((column) => column.name === 'id')) {
        this.db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_outbox_archive_id ON legacy_outbox_archive(id)')
        this.db.run('INSERT OR IGNORE INTO legacy_outbox_archive SELECT * FROM outbox')
      } else {
        this.db.run('INSERT INTO legacy_outbox_archive SELECT * FROM outbox')
      }
    }
    this.db.run('DROP TABLE IF EXISTS outbox')
  }

  private createSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS local_workstream_projects (
        workspace_root TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        added_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS accounts (
        login TEXT PRIMARY KEY,
        node_id TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'gh',
        pat_token TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_sync_at TEXT,
        sync_error TEXT,
        paused_until INTEGER
      );

      CREATE TABLE IF NOT EXISTS issues (
        project_item_id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL,
        project_id TEXT NOT NULL DEFAULT '',
        account_login TEXT NOT NULL DEFAULT '',
        repo_id TEXT NOT NULL DEFAULT '',
        repo_name TEXT NOT NULL DEFAULT '',
        number INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        state TEXT NOT NULL DEFAULT 'OPEN',
        state_reason TEXT,
        status_option_id TEXT,
        status_name TEXT NOT NULL DEFAULT 'Todo',
        priority_option_id TEXT,
        priority_name TEXT,
        parent_issue_id TEXT,
        sub_issues_total INTEGER NOT NULL DEFAULT 0,
        sub_issues_completed INTEGER NOT NULL DEFAULT 0,
        comments_count INTEGER NOT NULL DEFAULT 0,
        labels_json TEXT NOT NULL DEFAULT '[]',
        assignees_json TEXT NOT NULL DEFAULT '[]',
        agent_sessions_json TEXT NOT NULL DEFAULT '[]',
        blocked_by_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL DEFAULT '',
        pending_sync INTEGER NOT NULL DEFAULT 0,
        content_updated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS comments (
        id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL,
        author_login TEXT NOT NULL DEFAULT '',
        author_avatar_url TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS repos (
        id TEXT NOT NULL,
        account_login TEXT NOT NULL,
        name_with_owner TEXT NOT NULL,
        is_private INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (account_login, id)
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS repo_bindings (
        repo_name TEXT PRIMARY KEY,
        local_path TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS issue_worktrees (
        repo_name TEXT NOT NULL,
        issue_number INTEGER NOT NULL,
        issue_id TEXT NOT NULL DEFAULT '',
        local_repo_path TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        branch_name TEXT NOT NULL,
        agent_cli TEXT NOT NULL DEFAULT 'claude',
        terminal_app TEXT NOT NULL DEFAULT 'terminal',
        created_at TEXT NOT NULL,
        last_dispatched_at TEXT NOT NULL,
        locked INTEGER NOT NULL DEFAULT 0,
        lock_reason TEXT,
        blocker_reason TEXT,
        native_lock_token TEXT,
        PRIMARY KEY (repo_name, issue_number)
      );

      CREATE TABLE IF NOT EXISTS pull_requests (${PULL_REQUESTS_TABLE_BODY});

      CREATE TABLE IF NOT EXISTS api_usage (
        minute INTEGER NOT NULL,
        account_login TEXT NOT NULL,
        source TEXT NOT NULL,
        operation TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (minute, account_login, source, operation)
      );

      CREATE INDEX IF NOT EXISTS idx_issues_issue_id ON issues(issue_id);
      CREATE INDEX IF NOT EXISTS idx_comments_issue_id ON comments(issue_id);
      CREATE INDEX IF NOT EXISTS idx_repos_account ON repos(account_login);
      CREATE INDEX IF NOT EXISTS idx_prs_id ON pull_requests(id);
      CREATE INDEX IF NOT EXISTS idx_prs_repo ON pull_requests(repo_name);
      CREATE INDEX IF NOT EXISTS idx_prs_state_updated ON pull_requests(state, updated_at DESC);
    `)
  }

  private schedulePersist(): void {
    this.dirty = true
    if (this.persistTimer) return
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null
      this.flush()
    }, 150)
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer)
      this.persistTimer = null
    }
    if (!this.db) return
    mkdirSync(dirname(this.dbPath), { recursive: true })
    const data = this.db.export()
    const tmpPath = `${this.dbPath}.tmp`
    writeFileSync(tmpPath, Buffer.from(data))
    renameSync(tmpPath, this.dbPath)
    this.dirty = false
  }

  close(): void {
    if (this.dirty || this.persistTimer) this.flush()
    if (this.db) this.db.close()
  }

  private queryAll<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql)
    try {
      stmt.bind(params)
      const rows: T[] = []
      while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T)
      return rows
    } finally {
      stmt.free()
    }
  }

  private queryOne<T = Record<string, unknown>>(sql: string, params: SqlValue[] = []): T | null {
    const rows = this.queryAll<T>(sql, params)
    return rows.length > 0 ? rows[0] : null
  }

  getSetting(key: string, defaultValue: string): string {
    const row = this.queryOne<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key])
    return row ? row.value : defaultValue
  }

  setSetting(key: string, value: string): void {
    this.db.run(
      'INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [key, value]
    )
    this.schedulePersist()
  }

  deleteSetting(key: string): void {
    this.db.run('DELETE FROM settings WHERE key = ?', [key])
    this.schedulePersist()
  }

  getAppSettings(resolvedTheme: 'light' | 'dark' = 'dark'): RailSnapshot['settings'] {
    const rawTheme = this.getSetting('theme', 'system')
    const theme: ThemePreference =
      rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : 'system'

    const rawFontSize = this.getSetting('fontSize', 'md')
    const fontSize: FontSizePreference =
      rawFontSize === 'sm' || rawFontSize === 'md' || rawFontSize === 'lg' ? rawFontSize : 'md'

    const rawPreferredAgent = this.getSetting('preferredAgentCli', '')
    const preferredAgentCli: DispatchAgentCliId | null = isDispatchAgentCliId(rawPreferredAgent)
      ? rawPreferredAgent
      : null

    return {
      alwaysOnTop: this.getSetting('alwaysOnTop', 'false') === 'true',
      compactMode: this.getSetting('compactMode', 'false') === 'true',
      theme,
      resolvedTheme,
      fontSize,
      preferredAgentCli
    }
  }

  // ---- Accounts ----
  upsertAccount(account: {
    login: string
    nodeId?: string
    avatarUrl?: string
    source: 'gh' | 'pat'
    patToken?: string | null
    enabled?: boolean
  }): void {
    const existing = this.queryOne<{ login: string; enabled: number; pat_token: string | null }>(
      'SELECT login, enabled, pat_token FROM accounts WHERE login = ?',
      [account.login]
    )

    if (existing) {
      this.db.run(
        `UPDATE accounts SET
          node_id = COALESCE(NULLIF(?, ''), node_id),
          avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
          source = ?,
          pat_token = COALESCE(?, pat_token),
          enabled = COALESCE(?, enabled)
         WHERE login = ?`,
        [
          account.nodeId ?? '',
          account.avatarUrl ?? '',
          account.source,
          account.patToken ?? null,
          account.enabled === undefined ? null : account.enabled ? 1 : 0,
          account.login
        ]
      )
    } else {
      this.db.run(
        `INSERT INTO accounts(login, node_id, avatar_url, source, pat_token, enabled)
         VALUES(?, ?, ?, ?, ?, ?)`,
        [
          account.login,
          account.nodeId ?? '',
          account.avatarUrl ?? '',
          account.source,
          account.patToken ?? null,
          account.enabled === false ? 0 : 1
        ]
      )
    }
    this.schedulePersist()
  }

  setAccountEnabled(login: string, enabled: boolean): void {
    this.db.run('UPDATE accounts SET enabled = ? WHERE login = ?', [enabled ? 1 : 0, login])
    this.schedulePersist()
  }

  setAccountSyncState(login: string, lastSyncAt: string | null, syncError: string | null): void {
    this.db.run('UPDATE accounts SET last_sync_at = COALESCE(?, last_sync_at), sync_error = ? WHERE login = ?', [
      lastSyncAt,
      syncError,
      login
    ])
    this.schedulePersist()
  }

  setAccountPausedUntil(login: string, untilMs: number | null): void {
    this.db.run('UPDATE accounts SET paused_until = ? WHERE login = ?', [untilMs, login])
    this.schedulePersist()
  }

  listPausedAccounts(): Array<{ login: string; until: number }> {
    return this.queryAll<{ login: string; until: number }>(
      'SELECT login, paused_until AS until FROM accounts WHERE paused_until IS NOT NULL'
    ).map((r) => ({ login: r.login, until: Number(r.until) }))
  }

  getPatToken(login: string): string | null {
    const row = this.queryOne<{ pat_token: string | null }>(
      'SELECT pat_token FROM accounts WHERE login = ?',
      [login]
    )
    return row?.pat_token ?? null
  }

  removeAccount(login: string): void {
    this.db.run('DELETE FROM accounts WHERE login = ?', [login])
    this.db.run('DELETE FROM issues WHERE account_login = ?', [login])
    this.db.run('DELETE FROM repos WHERE account_login = ?', [login])
    this.db.run('DELETE FROM api_usage WHERE account_login = ?', [login])
    this.schedulePersist()
  }

  listAccounts(): GitHubAccount[] {
    const rows = this.queryAll<{
      login: string
      node_id: string
      avatar_url: string
      source: 'gh' | 'pat'
      enabled: number
      last_sync_at: string | null
      sync_error: string | null
    }>('SELECT login, node_id, avatar_url, source, enabled, last_sync_at, sync_error FROM accounts ORDER BY login ASC')

    return rows.map((r) => ({
      login: r.login,
      nodeId: r.node_id,
      avatarUrl: r.avatar_url || `https://github.com/${encodeURIComponent(r.login)}.png?size=48`,
      source: r.source,
      enabled: r.enabled === 1,
      lastSyncAt: r.last_sync_at,
      syncError: r.sync_error
    }))
  }

  // ---- Cached issues (used by local worktree dispatch) ----
  listIssues(): RailIssue[] {
    const rows = this.queryAll<{
      project_item_id: string
      issue_id: string
      project_id: string
      account_login: string
      repo_id: string
      repo_name: string
      number: number
      title: string
      body: string
      url: string
      state: 'OPEN' | 'CLOSED'
      state_reason: RailIssue['stateReason']
      status_option_id: string | null
      status_name: string
      priority_option_id: string | null
      priority_name: string | null
      parent_issue_id: string | null
      sub_issues_total: number
      sub_issues_completed: number
      comments_count: number
      labels_json: string
      assignees_json: string
      agent_sessions_json: string | null
      blocked_by_json: string | null
      updated_at: string
    }>('SELECT * FROM issues ORDER BY updated_at DESC, number DESC')

    return rows.map((r) => ({
      projectItemId: r.project_item_id,
      issueId: r.issue_id,
      projectId: r.project_id,
      accountLogin: r.account_login,
      repoId: r.repo_id,
      repoNameWithOwner: r.repo_name,
      number: Number(r.number) || 0,
      title: r.title,
      body: r.body,
      url: r.url,
      state: r.state,
      stateReason: r.state_reason,
      statusOptionId: r.status_option_id,
      statusName: r.status_name,
      priorityOptionId: r.priority_option_id,
      priorityName: r.priority_name,
      parentIssueId: r.parent_issue_id,
      subIssuesTotal: Number(r.sub_issues_total) || 0,
      subIssuesCompleted: Number(r.sub_issues_completed) || 0,
      commentsCount: Number(r.comments_count) || 0,
      labelsJson: r.labels_json,
      assigneesJson: r.assignees_json,
      agentSessionsJson: r.agent_sessions_json ?? '[]',
      blockedByJson: r.blocked_by_json ?? '[]',
      updatedAt: r.updated_at,
      pendingSync: false
    }))
  }

  replaceCachedIssues(issues: RailIssue[]): void {
    this.db.run('DELETE FROM issues')
    for (const issue of issues) {
      this.db.run(
        `INSERT OR REPLACE INTO issues(
          project_item_id, issue_id, project_id, account_login, repo_id, repo_name, number,
          title, body, url, state, state_reason, status_option_id, status_name,
          priority_option_id, priority_name, parent_issue_id, sub_issues_total,
          sub_issues_completed, comments_count, labels_json, assignees_json,
          agent_sessions_json, blocked_by_json, updated_at, pending_sync
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          issue.projectItemId, issue.issueId, issue.projectId, issue.accountLogin,
          issue.repoId, issue.repoNameWithOwner, issue.number, issue.title, issue.body,
          issue.url, issue.state, issue.stateReason, issue.statusOptionId, issue.statusName,
          issue.priorityOptionId, issue.priorityName, issue.parentIssueId,
          issue.subIssuesTotal, issue.subIssuesCompleted, issue.commentsCount,
          issue.labelsJson, issue.assigneesJson, issue.agentSessionsJson ?? '[]',
          issue.blockedByJson ?? '[]', issue.updatedAt, issue.pendingSync ? 1 : 0
        ]
      )
    }
    this.schedulePersist()
  }

  private refreshIssueAgentSessions(issueId: string, extraSessions?: AgentSession[]): void {
    const row = this.queryOne<{ body: string }>('SELECT body FROM issues WHERE issue_id = ? LIMIT 1', [issueId])
    if (!row) return
    const comments = this.listIssueComments(issueId)
    const baseSessions = extractAgentSessionsFromSignals({
      chunks: [row.body ?? '', ...comments.map((comment) => comment.body)],
      botLogins: comments.map((comment) => comment.authorLogin)
    })
    const sessions = extraSessions && extraSessions.length > 0
      ? mergeAgentSessions(baseSessions, extraSessions)
      : baseSessions
    this.db.run('UPDATE issues SET agent_sessions_json = ? WHERE issue_id = ?', [
      JSON.stringify(sessions),
      issueId
    ])
  }

  // ---- Issue comments ----
  replaceIssueComments(
    issueId: string,
    comments: RailComment[],
    extraSessions?: AgentSession[],
    totalCount = comments.length
  ): void {
    this.db.run('DELETE FROM comments WHERE issue_id = ?', [issueId])
    for (const c of comments) {
      this.db.run(
        `INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [c.id, issueId, c.authorLogin, c.authorAvatarUrl, c.body, c.url, c.createdAt, c.updatedAt]
      )
    }
    this.db.run('UPDATE issues SET comments_count = ? WHERE issue_id = ?', [totalCount, issueId])
    this.refreshIssueAgentSessions(issueId, extraSessions)
    this.schedulePersist()
  }

  listIssueComments(issueId: string): RailComment[] {
    const rows = this.queryAll<{
      id: string
      issue_id: string
      author_login: string
      author_avatar_url: string
      body: string
      url: string
      created_at: string
      updated_at: string
    }>('SELECT * FROM comments WHERE issue_id = ? ORDER BY created_at ASC', [issueId])

    return rows.map((r) => ({
      id: r.id,
      issueId: r.issue_id,
      authorLogin: r.author_login,
      authorAvatarUrl: r.author_avatar_url,
      body: r.body,
      url: r.url,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }))
  }

  // ---- Repositories ----
  replaceAccountRepos(accountLogin: string, repos: RepoSummary[]): void {
    this.db.run('BEGIN')
    try {
      this.db.run('DELETE FROM repos WHERE account_login = ?', [accountLogin])
      for (const r of repos) {
        this.db.run(
          `INSERT INTO repos(id, account_login, name_with_owner, is_private, updated_at)
           VALUES(?, ?, ?, ?, ?)`,
          [r.id, accountLogin, r.nameWithOwner, r.isPrivate ? 1 : 0, r.updatedAt ?? '']
        )
      }
      this.db.run('COMMIT')
    } catch (error) {
      try {
        this.db.run('ROLLBACK')
      } catch {
        // Ignore rollback errors and preserve the original repository write failure.
      }
      throw error
    }
    this.schedulePersist()
  }

  listRepos(): RepoSummary[] {
    const rows = this.queryAll<{
      id: string
      account_login: string
      name_with_owner: string
      is_private: number
      updated_at: string
    }>('SELECT * FROM repos ORDER BY name_with_owner ASC')

    return rows.map((r) => ({
      id: r.id,
      accountLogin: r.account_login,
      nameWithOwner: r.name_with_owner,
      isPrivate: r.is_private === 1,
      updatedAt: r.updated_at
    }))
  }

  // ---- Local workspaces ----
  listLocalWorkstreamProjects(): LocalWorkstreamProject[] {
    return this.queryAll<LocalWorkstreamProject>(`
      SELECT workspace_root AS workspaceRoot, name, added_at AS addedAt, last_opened_at AS lastOpenedAt
      FROM local_workstream_projects ORDER BY last_opened_at DESC, workspace_root
    `)
  }

  upsertLocalWorkstreamProject(workspaceRoot: string, name: string): LocalWorkstreamProject {
    const now = new Date().toISOString()
    this.db.run(
      `INSERT INTO local_workstream_projects(workspace_root, name, added_at, last_opened_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_root) DO UPDATE SET
         name = excluded.name, last_opened_at = excluded.last_opened_at`,
      [workspaceRoot, name, now, now]
    )
    this.schedulePersist()
    return this.queryOne<LocalWorkstreamProject>(
      `SELECT workspace_root AS workspaceRoot, name, added_at AS addedAt, last_opened_at AS lastOpenedAt
       FROM local_workstream_projects WHERE workspace_root = ?`, [workspaceRoot]
    )!
  }

  removeLocalWorkstreamProject(workspaceRoot: string): void {
    this.db.run('DELETE FROM local_workstream_projects WHERE workspace_root = ?', [workspaceRoot])
    this.schedulePersist()
  }

  restoreLocalWorkstreamProjects(projects: LocalWorkstreamProject[]): void {
    this.db.run('DELETE FROM local_workstream_projects')
    for (const project of projects) {
      this.db.run(
        `INSERT INTO local_workstream_projects(workspace_root, name, added_at, last_opened_at)
         VALUES (?, ?, ?, ?)`,
        [project.workspaceRoot, project.name, project.addedAt, project.lastOpenedAt]
      )
    }
    this.schedulePersist()
  }

  // ---- Repo local bindings & issue worktrees ----
  setRepoLocalPath(repoNameWithOwner: string, localPath: string | null): void {
    const key = normalizeRepoKey(repoNameWithOwner)
    if (!key) return
    const trimmed = localPath?.trim() ?? ''
    if (!trimmed) {
      this.db.run('DELETE FROM repo_bindings WHERE repo_name = ?', [key])
    } else {
      this.db.run(
        `INSERT INTO repo_bindings(repo_name, local_path, updated_at)
         VALUES(?, ?, ?)
         ON CONFLICT(repo_name) DO UPDATE SET
           local_path = excluded.local_path,
           updated_at = excluded.updated_at`,
        [key, trimmed, new Date().toISOString()]
      )
    }
    this.schedulePersist()
  }

  getRepoLocalPath(repoNameWithOwner: string): string | null {
    const key = normalizeRepoKey(repoNameWithOwner)
    if (!key) return null
    const row = this.queryOne<{ local_path: string }>(
      'SELECT local_path FROM repo_bindings WHERE repo_name = ?',
      [key]
    )
    return row?.local_path ?? null
  }

  listRepoLocalPaths(): Record<string, string> {
    const rows = this.queryAll<{ repo_name: string; local_path: string }>(
      'SELECT repo_name, local_path FROM repo_bindings ORDER BY repo_name ASC'
    )
    const map: Record<string, string> = {}
    for (const r of rows) map[r.repo_name] = r.local_path
    return map
  }

  upsertIssueWorktree(record: IssueWorktreeRecord): void {
    const repoKey = normalizeRepoKey(record.repoNameWithOwner)
    if (!repoKey) return
    const lockedInt = record.locked ? 1 : 0
    const lockReason = record.locked ? (record.lockReason ?? null) : null
    this.db.run(
      `INSERT INTO issue_worktrees(
        repo_name, issue_number, issue_id, local_repo_path, worktree_path,
        branch_name, agent_cli, terminal_app, created_at, last_dispatched_at,
        locked, lock_reason
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_name, issue_number) DO UPDATE SET
        issue_id = excluded.issue_id,
        local_repo_path = excluded.local_repo_path,
        worktree_path = excluded.worktree_path,
        branch_name = excluded.branch_name,
        agent_cli = excluded.agent_cli,
        terminal_app = excluded.terminal_app,
        last_dispatched_at = excluded.last_dispatched_at,
        locked = CASE WHEN issue_worktrees.locked = 1 THEN 1 ELSE excluded.locked END,
        lock_reason = CASE WHEN issue_worktrees.locked = 1 THEN issue_worktrees.lock_reason ELSE excluded.lock_reason END`,
      [
        repoKey,
        record.issueNumber,
        record.issueId,
        record.localRepoPath,
        record.worktreePath,
        record.branchName,
        record.agentCli,
        record.terminalApp,
        record.createdAt,
        record.lastDispatchedAt,
        lockedInt,
        lockReason
      ]
    )
    this.schedulePersist()
  }

  setIssueWorktreeLock(
    repoNameWithOwner: string,
    issueNumber: number,
    locked: boolean,
    reason?: string | null
  ): void {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return
    this.db.run(
      'UPDATE issue_worktrees SET locked = ?, lock_reason = ? WHERE repo_name = ? AND issue_number = ?',
      [locked ? 1 : 0, locked ? (reason?.trim() || null) : null, repoKey, issueNumber]
    )
    this.schedulePersist()
  }

  setIssueWorktreeBlocker(repoNameWithOwner: string, issueNumber: number, reason: string | null): void {
    this.db.run(
      'UPDATE issue_worktrees SET blocker_reason = ? WHERE repo_name = ? AND issue_number = ?',
      [reason, normalizeRepoKey(repoNameWithOwner), issueNumber]
    )
    this.schedulePersist()
  }

  setIssueWorktreeNativeLockToken(record: IssueWorktreeRecord, token: string | null): void {
    this.db.run(
      'UPDATE issue_worktrees SET native_lock_token = ? WHERE repo_name = ? AND issue_number = ?',
      [token, normalizeRepoKey(record.repoNameWithOwner), record.issueNumber]
    )
    this.schedulePersist()
  }

  private worktreeFromRow(r: {
    repo_name: string
    issue_number: number
    issue_id: string
    local_repo_path: string
    worktree_path: string
    branch_name: string
    agent_cli: string
    terminal_app: string
    created_at: string
    last_dispatched_at: string
    locked: number
    lock_reason: string | null
    blocker_reason: string | null
    native_lock_token: string | null
  }): IssueWorktreeRecord {
    return {
      repoNameWithOwner: r.repo_name,
      issueNumber: Number(r.issue_number),
      issueId: r.issue_id,
      localRepoPath: r.local_repo_path,
      worktreePath: r.worktree_path,
      branchName: r.branch_name,
      agentCli: isDispatchAgentCliId(r.agent_cli) ? r.agent_cli : 'claude',
      terminalApp: isDispatchTerminalId(r.terminal_app) ? r.terminal_app : 'terminal',
      createdAt: r.created_at,
      lastDispatchedAt: r.last_dispatched_at,
      locked: r.locked === 1,
      lockReason: r.lock_reason ?? null,
      blockerReason: r.blocker_reason ?? null,
      nativeLockToken: r.native_lock_token ?? null
    }
  }

  getIssueWorktree(repoNameWithOwner: string, issueNumber: number): IssueWorktreeRecord | null {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return null
    const r = this.queryOne<Parameters<RailDatabase['worktreeFromRow']>[0]>(
      'SELECT * FROM issue_worktrees WHERE repo_name = ? AND issue_number = ?',
      [repoKey, issueNumber]
    )
    return r ? this.worktreeFromRow(r) : null
  }

  removeIssueWorktree(repoNameWithOwner: string, issueNumber: number): void {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return
    this.db.run('DELETE FROM issue_worktrees WHERE repo_name = ? AND issue_number = ?', [
      repoKey,
      issueNumber
    ])
    this.schedulePersist()
  }

  listIssueWorktrees(): IssueWorktreeRecord[] {
    return this.queryAll<Parameters<RailDatabase['worktreeFromRow']>[0]>(
      'SELECT * FROM issue_worktrees ORDER BY last_dispatched_at DESC'
    ).map((r) => this.worktreeFromRow(r))
  }

  // ---- Pull requests ----
  replaceRepoPullRequests(
    accountLogin: string,
    repoNameWithOwner: string,
    prs: RailPullRequest[]
  ): void {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    const accountKey = accountLogin.trim().toLowerCase()
    if (!repoKey || !accountKey) return
    this.db.run(
      'DELETE FROM pull_requests WHERE LOWER(account_login) = ? AND LOWER(repo_name) = ?',
      [accountKey, repoKey]
    )
    for (const pr of prs) this.upsertPullRequest({ ...pr, accountLogin })
    this.schedulePersist()
  }

  upsertPullRequest(pr: RailPullRequest): void {
    this.db.run(
      `INSERT INTO pull_requests(
        id, account_login, repo_name, number, title, body, url, state, is_draft,
        mergeable, merge_state_status, head_ref_name, head_ref_oid, base_ref_name,
        additions, deletions, changed_files, review_decision, checks_state,
        author_login, author_avatar_url, created_at, updated_at, merged_at,
        closing_issues_json, agent_sessions_json
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET
        id = excluded.id,
        title = excluded.title,
        body = excluded.body,
        url = excluded.url,
        state = excluded.state,
        is_draft = excluded.is_draft,
        mergeable = excluded.mergeable,
        merge_state_status = excluded.merge_state_status,
        head_ref_name = excluded.head_ref_name,
        head_ref_oid = excluded.head_ref_oid,
        base_ref_name = excluded.base_ref_name,
        additions = excluded.additions,
        deletions = excluded.deletions,
        changed_files = excluded.changed_files,
        review_decision = excluded.review_decision,
        checks_state = excluded.checks_state,
        author_login = excluded.author_login,
        author_avatar_url = excluded.author_avatar_url,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        merged_at = excluded.merged_at,
        closing_issues_json = excluded.closing_issues_json,
        agent_sessions_json = excluded.agent_sessions_json`,
      [
        pr.id,
        pr.accountLogin,
        pr.repoNameWithOwner,
        pr.number,
        pr.title,
        pr.body ?? '',
        pr.url,
        pr.state,
        pr.isDraft ? 1 : 0,
        pr.mergeable,
        pr.mergeStateStatus,
        pr.headRefName,
        pr.headRefOid ?? null,
        pr.baseRefName,
        pr.additions,
        pr.deletions,
        pr.changedFiles,
        pr.reviewDecision,
        pr.checksState,
        pr.authorLogin,
        pr.authorAvatarUrl,
        pr.createdAt,
        pr.updatedAt,
        pr.mergedAt,
        JSON.stringify(pr.closingIssues ?? []),
        JSON.stringify(pr.agentSessions ?? [])
      ]
    )
    this.schedulePersist()
  }

  updatePullRequestState(
    prId: string,
    patch: Partial<Pick<RailPullRequest, 'state' | 'isDraft' | 'mergedAt'>>,
    scope?: {
      accountLogin?: string
      repoNameWithOwner?: string
      number?: number
    }
  ): void {
    const clauses = ['id = ?']
    const params: SqlValue[] = [prId]
    const account = scope?.accountLogin?.trim().toLowerCase()
    if (account) {
      clauses.push('LOWER(account_login) = ?')
      params.push(account)
    }
    const repoKey = scope?.repoNameWithOwner ? normalizeRepoKey(scope.repoNameWithOwner) : ''
    if (repoKey) {
      clauses.push('LOWER(repo_name) = ?')
      params.push(repoKey)
    }
    if (scope?.number !== undefined) {
      clauses.push('number = ?')
      params.push(scope.number)
    }
    const where = clauses.join(' AND ')
    const existing = this.queryOne<{
      state: 'OPEN' | 'CLOSED' | 'MERGED'
      is_draft: number
      merged_at: string | null
    }>(`SELECT state, is_draft, merged_at FROM pull_requests WHERE ${where}`, params)
    if (!existing) return
    const nextState = patch.state ?? existing.state
    const nextDraft = patch.isDraft !== undefined ? (patch.isDraft ? 1 : 0) : existing.is_draft
    const nextMergedAt = patch.mergedAt !== undefined ? patch.mergedAt : existing.merged_at
    this.db.run(
      `UPDATE pull_requests SET state = ?, is_draft = ?, merged_at = ?, updated_at = ? WHERE ${where}`,
      [nextState, nextDraft, nextMergedAt, new Date().toISOString(), ...params]
    )
    this.schedulePersist()
  }

  getRepoPullRequestAccount(repoNameWithOwner: string): string | null {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return null
    const rows = this.queryAll<{ account_login: string }>(
      'SELECT DISTINCT account_login FROM pull_requests WHERE LOWER(repo_name) = ? LIMIT 2',
      [repoKey]
    )
    return rows.length === 1 ? rows[0].account_login || null : null
  }

  listPullRequests(): RailPullRequest[] {
    const rows = this.queryAll<{
      id: string
      account_login: string
      repo_name: string
      number: number
      title: string
      body: string
      url: string
      state: 'OPEN' | 'CLOSED' | 'MERGED'
      is_draft: number
      mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'
      merge_state_status: string | null
      head_ref_name: string
      head_ref_oid: string | null
      base_ref_name: string
      additions: number
      deletions: number
      changed_files: number
      review_decision: string | null
      checks_state: RailPullRequest['checksState']
      author_login: string
      author_avatar_url: string
      created_at: string
      updated_at: string
      merged_at: string | null
      closing_issues_json: string
      agent_sessions_json: string
    }>('SELECT * FROM pull_requests ORDER BY updated_at DESC, number DESC')

    return rows.map((r) => {
      let closingIssues: PullRequestClosingIssueRef[] = []
      let agentSessions: AgentSession[] = []
      try {
        const parsed = JSON.parse(r.closing_issues_json || '[]')
        if (Array.isArray(parsed)) closingIssues = parsed
      } catch {
        closingIssues = []
      }
      try {
        const parsed = JSON.parse(r.agent_sessions_json || '[]')
        if (Array.isArray(parsed)) agentSessions = parsed
      } catch {
        agentSessions = []
      }
      return {
        id: r.id,
        accountLogin: r.account_login,
        repoNameWithOwner: r.repo_name,
        number: Number(r.number),
        title: r.title,
        body: r.body ?? '',
        url: r.url,
        state: r.state,
        isDraft: r.is_draft === 1,
        mergeable: r.mergeable,
        mergeStateStatus: r.merge_state_status,
        headRefName: r.head_ref_name,
        headRefOid: r.head_ref_oid,
        baseRefName: r.base_ref_name,
        additions: Number(r.additions) || 0,
        deletions: Number(r.deletions) || 0,
        changedFiles: Number(r.changed_files) || 0,
        reviewDecision: r.review_decision,
        checksState: r.checks_state,
        authorLogin: r.author_login,
        authorAvatarUrl: r.author_avatar_url,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        mergedAt: r.merged_at,
        closingIssues,
        agentSessions
      }
    })
  }

  // ---- GitHub API usage ----
  recordApiUsage(entry: {
    login: string
    source: ApiUsageSource
    operation: string
    points: number
    atMs?: number
  }): void {
    const minute = Math.floor((entry.atMs ?? Date.now()) / 60_000)
    this.db.run(
      `INSERT INTO api_usage(minute, account_login, source, operation, requests, points)
       VALUES(?, ?, ?, ?, 1, ?)
       ON CONFLICT(minute, account_login, source, operation) DO UPDATE SET
         requests = requests + 1,
         points = points + excluded.points`,
      [minute, entry.login, entry.source, entry.operation, entry.points]
    )
    this.db.run('DELETE FROM api_usage WHERE minute < ?', [minute - API_USAGE_RETENTION_MINUTES])
    this.schedulePersist()
  }

  summarizeApiUsage(login: string, sinceMs: number): ApiUsageSourceTotal[] {
    return this.queryAll<{ source: ApiUsageSource; requests: number; points: number }>(
      `SELECT source, SUM(requests) AS requests, SUM(points) AS points
       FROM api_usage
       WHERE account_login = ? AND minute >= ?
       GROUP BY source
       ORDER BY points DESC, requests DESC, source ASC`,
      [login, Math.ceil(sinceMs / 60_000)]
    ).map((r) => ({ source: r.source, requests: Number(r.requests), points: Number(r.points) }))
  }

  getSnapshot(syncing: boolean, resolvedTheme: 'light' | 'dark' = 'dark'): RailSnapshot {
    const accounts = this.listAccounts()
    const accountErrors: Record<string, string> = {}
    let lastSyncAt: string | null = null
    for (const a of accounts) {
      if (a.syncError) accountErrors[a.login] = a.syncError
      if (a.lastSyncAt && (!lastSyncAt || a.lastSyncAt > lastSyncAt)) {
        lastSyncAt = a.lastSyncAt
      }
    }

    return {
      accounts,
      repos: this.listRepos(),
      repoLocalPaths: this.listRepoLocalPaths(),
      worktrees: this.listIssueWorktrees(),
      pullRequests: this.listPullRequests(),
      syncStatus: {
        syncing,
        lastSyncAt,
        accountErrors,
        rateLimits: [],
        budgetTier: 'normal',
        accountSync: []
      },
      settings: this.getAppSettings(resolvedTheme)
    }
  }
}
