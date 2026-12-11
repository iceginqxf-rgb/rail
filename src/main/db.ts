import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import {
  extractAgentSessions,
  extractAgentSessionsFromSignals,
  mergeAgentSessions
} from '../shared/agent-sessions'
import {
  isDispatchAgentCliId,
  isDispatchTerminalId,
  normalizeRepoKey
} from '../shared/agent-dispatch'
import { hasTemporaryTarget, isTemporaryId, outboundIdFields, parseOutboxPayload } from './outbox-targets'
import type {
  AgentSession,
  DispatchAgentCliId,
  DispatchTerminalId,
  FontSizePreference,
  GitHubAccount,
  IssueWorktreeRecord,
  OutboxAttentionItem,
  OutboxRecord,
  ProjectField,
  ProjectFieldOption,
  PullRequestClosingIssueRef,
  RailComment,
  RailIssue,
  RailProject,
  RailPullRequest,
  RailSnapshot,
  RepoSummary,
  ThemePreference
} from '../shared/types'

const require = createRequire(import.meta.url)

function resolveSqlWasmPath(): string {
  return require.resolve('sql.js/dist/sql-wasm.wasm')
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
    this.SQL = await initSqlJs({
      locateFile: () => wasmPath
    })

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
    const columns = this.queryAll<{ name: string }>('PRAGMA table_info(issues)')
    const hasAgentSessions = columns.some((c) => c.name === 'agent_sessions_json')
    if (!hasAgentSessions) {
      this.db.run("ALTER TABLE issues ADD COLUMN agent_sessions_json TEXT NOT NULL DEFAULT '[]'")
      const existing = this.queryAll<{ issue_id: string; body: string }>(
        'SELECT DISTINCT issue_id, body FROM issues'
      )
      for (const row of existing) {
        const commentBodies = this.listIssueComments(row.issue_id).map((c) => c.body)
        const sessions = extractAgentSessions([row.body ?? '', ...commentBodies])
        if (sessions.length > 0) {
          this.db.run('UPDATE issues SET agent_sessions_json = ? WHERE issue_id = ?', [
            JSON.stringify(sessions),
            row.issue_id
          ])
        }
      }
    }
    if (!columns.some((c) => c.name === 'blocked_by_json')) {
      this.db.run("ALTER TABLE issues ADD COLUMN blocked_by_json TEXT NOT NULL DEFAULT '[]'")
    }

    const wtColumns = this.queryAll<{ name: string }>('PRAGMA table_info(issue_worktrees)')
    if (!wtColumns.some((c) => c.name === 'locked')) {
      this.db.run('ALTER TABLE issue_worktrees ADD COLUMN locked INTEGER NOT NULL DEFAULT 0')
    }
    if (!wtColumns.some((c) => c.name === 'lock_reason')) {
      this.db.run('ALTER TABLE issue_worktrees ADD COLUMN lock_reason TEXT')
    }
    if (!wtColumns.some((c) => c.name === 'blocker_reason')) {
      this.db.run('ALTER TABLE issue_worktrees ADD COLUMN blocker_reason TEXT')
    }
    if (!wtColumns.some((c) => c.name === 'native_lock_token')) {
      this.db.run('ALTER TABLE issue_worktrees ADD COLUMN native_lock_token TEXT')
    }
    const outboxColumns = this.queryAll<{ name: string }>('PRAGMA table_info(outbox)')
    if (!outboxColumns.some((column) => column.name === 'retry_at')) {
      this.db.run('ALTER TABLE outbox ADD COLUMN retry_at INTEGER NOT NULL DEFAULT 0')
    }
    if (!outboxColumns.some((column) => column.name === 'delivery_state')) {
      this.db.run("ALTER TABLE outbox ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'queued'")
      // Earlier releases did not distinguish a rejection from an unacknowledged
      // or partially completed write. Keep those rows for verification.
      this.db.run(`UPDATE outbox SET delivery_state = 'needs_review',
        last_error = COALESCE(last_error, 'Previous delivery may have reached GitHub')
        WHERE attempts > 0 AND op_type IN ('create_issue', 'add_comment', 'update_status')`)
    }
    this.db.run(`UPDATE outbox SET delivery_state = 'needs_review',
      last_error = 'Delivery was interrupted before GitHub could be verified'
      WHERE delivery_state = 'sending'`)
    const prColumns = this.queryAll<{ name: string }>('PRAGMA table_info(pull_requests)')
    if (!prColumns.some((c) => c.name === 'head_ref_oid')) {
      this.db.run('ALTER TABLE pull_requests ADD COLUMN head_ref_oid TEXT')
    }
  }

  private createSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        login TEXT PRIMARY KEY,
        node_id TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'gh',
        pat_token TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        template_project_id TEXT,
        last_sync_at TEXT,
        sync_error TEXT
      );

      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        account_login TEXT NOT NULL,
        number INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
        short_description TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        closed INTEGER NOT NULL DEFAULT 0,
        default_repo_id TEXT,
        default_repo_name TEXT,
        status_field_id TEXT,
        priority_field_id TEXT,
        updated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS project_fields (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        data_type TEXT NOT NULL,
        options_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS issues (
        project_item_id TEXT PRIMARY KEY,
        issue_id TEXT NOT NULL,
        project_id TEXT NOT NULL,
        account_login TEXT NOT NULL,
        repo_id TEXT NOT NULL DEFAULT '',
        repo_name TEXT NOT NULL DEFAULT '',
        number INTEGER NOT NULL DEFAULT 0,
        title TEXT NOT NULL,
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
        pending_sync INTEGER NOT NULL DEFAULT 0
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
        id TEXT PRIMARY KEY,
        account_login TEXT NOT NULL,
        name_with_owner TEXT NOT NULL,
        is_private INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_login TEXT NOT NULL,
        op_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        retry_at INTEGER NOT NULL DEFAULT 0,
        delivery_state TEXT NOT NULL DEFAULT 'queued'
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

      CREATE TABLE IF NOT EXISTS pull_requests (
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
        agent_sessions_json TEXT NOT NULL DEFAULT '[]'
      );

      CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id);
      CREATE INDEX IF NOT EXISTS idx_issues_issue_id ON issues(issue_id);
      CREATE INDEX IF NOT EXISTS idx_comments_issue_id ON comments(issue_id);
      CREATE INDEX IF NOT EXISTS idx_project_fields_project ON project_fields(project_id);
      CREATE INDEX IF NOT EXISTS idx_repos_account ON repos(account_login);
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
    if (this.dirty || this.persistTimer) {
      this.flush()
    }
    if (this.db) {
      this.db.close()
    }
  }

  private queryAll<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    const stmt = this.db.prepare(sql)
    stmt.bind(params as never[])
    const rows: T[] = []
    while (stmt.step()) {
      rows.push(stmt.getAsObject() as T)
    }
    stmt.free()
    return rows
  }

  private queryOne<T = Record<string, unknown>>(sql: string, params: unknown[] = []): T | null {
    const rows = this.queryAll<T>(sql, params)
    return rows.length > 0 ? rows[0] : null
  }

  // ---- Settings ----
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

  getAppSettings(resolvedTheme: 'light' | 'dark' = 'dark'): RailSnapshot['settings'] {
    const rawTheme = this.getSetting('theme', 'system')
    const theme: ThemePreference =
      rawTheme === 'light' || rawTheme === 'dark' || rawTheme === 'system' ? rawTheme : 'system'

    const rawFontSize = this.getSetting('fontSize', 'md')
    const fontSize: FontSizePreference =
      rawFontSize === 'sm' || rawFontSize === 'md' || rawFontSize === 'lg' ? rawFontSize : 'md'

    let favoriteProjectIds: string[] = []
    try {
      const parsed = JSON.parse(this.getSetting('favoriteProjectIds', '[]'))
      if (Array.isArray(parsed)) {
        favoriteProjectIds = parsed.filter((id): id is string => typeof id === 'string')
      }
    } catch {
      favoriteProjectIds = []
    }

    const rawPreferredAgent = this.getSetting('preferredAgentCli', '')
    const preferredAgentCli: DispatchAgentCliId | null = isDispatchAgentCliId(rawPreferredAgent)
      ? rawPreferredAgent
      : null

    const rawPreferredTerminal = this.getSetting('preferredTerminal', '')
    const preferredTerminal: DispatchTerminalId | null = isDispatchTerminalId(rawPreferredTerminal)
      ? rawPreferredTerminal
      : null

    return {
      alwaysOnTop: this.getSetting('alwaysOnTop', 'false') === 'true',
      compactMode: this.getSetting('compactMode', 'false') === 'true',
      theme,
      resolvedTheme,
      fontSize,
      favoriteProjectIds,
      preferredAgentCli,
      preferredTerminal,
      autoCleanupWorktrees: this.getSetting('autoCleanupWorktrees', 'true') !== 'false'
    }
  }

  toggleFavoriteProject(projectId: string): void {
    const current = this.getAppSettings().favoriteProjectIds
    const exists = current.includes(projectId)
    const next = exists ? current.filter((id) => id !== projectId) : [...current, projectId]
    this.setSetting('favoriteProjectIds', JSON.stringify(next))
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
    const existing = this.queryOne<{
      login: string
      enabled: number
      template_project_id: string | null
      pat_token: string | null
    }>('SELECT login, enabled, template_project_id, pat_token FROM accounts WHERE login = ?', [
      account.login
    ])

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

  setAccountTemplateProject(login: string, projectId: string | null): void {
    this.db.run('UPDATE accounts SET template_project_id = ? WHERE login = ?', [projectId, login])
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

  getPatToken(login: string): string | null {
    const row = this.queryOne<{ pat_token: string | null }>(
      'SELECT pat_token FROM accounts WHERE login = ?',
      [login]
    )
    return row?.pat_token ?? null
  }

  removeAccount(login: string): void {
    this.db.run('DELETE FROM accounts WHERE login = ?', [login])
    this.db.run('DELETE FROM projects WHERE account_login = ?', [login])
    this.db.run('DELETE FROM issues WHERE account_login = ?', [login])
    this.db.run('DELETE FROM repos WHERE account_login = ?', [login])
    this.schedulePersist()
  }

  listAccounts(): GitHubAccount[] {
    const rows = this.queryAll<{
      login: string
      node_id: string
      avatar_url: string
      source: 'gh' | 'pat'
      enabled: number
      template_project_id: string | null
      last_sync_at: string | null
      sync_error: string | null
    }>('SELECT login, node_id, avatar_url, source, enabled, template_project_id, last_sync_at, sync_error FROM accounts ORDER BY login ASC')

    return rows.map((r) => ({
      login: r.login,
      nodeId: r.node_id,
      avatarUrl: r.avatar_url,
      source: r.source,
      enabled: r.enabled === 1,
      templateProjectId: r.template_project_id,
      lastSyncAt: r.last_sync_at,
      syncError: r.sync_error
    }))
  }

  // ---- Projects & Fields ----
  replaceAccountProjects(
    accountLogin: string,
    projects: Array<{
      id: string
      number: number
      title: string
      shortDescription: string
      url: string
      closed: boolean
      statusFieldId: string | null
      priorityFieldId: string | null
      updatedAt: string
      fields: ProjectField[]
    }>,
    preserveMissing = false
  ): void {
    const existingDefaults = new Map<string, { repoId: string | null; repoName: string | null }>()
    for (const row of this.queryAll<{
      id: string
      default_repo_id: string | null
      default_repo_name: string | null
    }>('SELECT id, default_repo_id, default_repo_name FROM projects WHERE account_login = ?', [
      accountLogin
    ])) {
      existingDefaults.set(row.id, {
        repoId: row.default_repo_id,
        repoName: row.default_repo_name
      })
    }

    const incomingIds = new Set(projects.map((p) => p.id))
    for (const oldId of existingDefaults.keys()) {
      if (!preserveMissing && !incomingIds.has(oldId)) {
        this.db.run('DELETE FROM projects WHERE id = ?', [oldId])
        this.db.run('DELETE FROM project_fields WHERE project_id = ?', [oldId])
        this.db.run('DELETE FROM issues WHERE project_id = ? AND pending_sync = 0', [oldId])
      }
    }

    for (const p of projects) {
      const def = existingDefaults.get(p.id)
      this.db.run(
        `INSERT INTO projects(
          id, account_login, number, title, short_description, url, closed,
          default_repo_id, default_repo_name, status_field_id, priority_field_id, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          number = excluded.number,
          title = excluded.title,
          short_description = excluded.short_description,
          url = excluded.url,
          closed = excluded.closed,
          status_field_id = excluded.status_field_id,
          priority_field_id = excluded.priority_field_id,
          updated_at = excluded.updated_at`,
        [
          p.id,
          accountLogin,
          p.number,
          p.title,
          p.shortDescription,
          p.url,
          p.closed ? 1 : 0,
          def?.repoId ?? null,
          def?.repoName ?? null,
          p.statusFieldId,
          p.priorityFieldId,
          p.updatedAt
        ]
      )

      this.db.run('DELETE FROM project_fields WHERE project_id = ?', [p.id])
      for (const f of p.fields) {
        this.db.run(
          `INSERT INTO project_fields(id, project_id, name, data_type, options_json)
           VALUES(?, ?, ?, ?, ?)`,
          [f.id, p.id, f.name, f.dataType, JSON.stringify(f.options)]
        )
      }
    }

    this.schedulePersist()
  }

  setProjectClosed(accountLogin: string, projectId: string, closed: boolean): void {
    this.db.run('UPDATE projects SET closed = ? WHERE account_login = ? AND id = ?', [
      Number(closed), accountLogin, projectId
    ])
    this.schedulePersist()
  }

  setProjectDefaultRepo(projectId: string, repoId: string | null, repoName: string | null): void {
    this.db.run('UPDATE projects SET default_repo_id = ?, default_repo_name = ? WHERE id = ?', [
      repoId,
      repoName,
      projectId
    ])
    this.schedulePersist()
  }

  listProjects(): RailProject[] {
    const rows = this.queryAll<{
      id: string
      account_login: string
      number: number
      title: string
      short_description: string
      url: string
      closed: number
      default_repo_id: string | null
      default_repo_name: string | null
      status_field_id: string | null
      priority_field_id: string | null
      updated_at: string
      item_count: number
    }>(`
      SELECT p.*,
        (SELECT COUNT(*) FROM issues i WHERE i.project_id = p.id) AS item_count
      FROM projects p
      ORDER BY p.closed ASC, p.updated_at DESC
    `)

    return rows.map((r) => ({
      id: r.id,
      accountLogin: r.account_login,
      number: r.number,
      title: r.title,
      shortDescription: r.short_description,
      url: r.url,
      closed: r.closed === 1,
      defaultRepoId: r.default_repo_id,
      defaultRepoNameWithOwner: r.default_repo_name,
      statusFieldId: r.status_field_id,
      priorityFieldId: r.priority_field_id,
      updatedAt: r.updated_at,
      itemCount: Number(r.item_count) || 0
    }))
  }

  listProjectFields(): ProjectField[] {
    const rows = this.queryAll<{
      id: string
      project_id: string
      name: string
      data_type: string
      options_json: string
    }>('SELECT id, project_id, name, data_type, options_json FROM project_fields')

    return rows.map((r) => {
      let options: ProjectFieldOption[] = []
      try {
        options = JSON.parse(r.options_json)
      } catch {
        options = []
      }
      return {
        id: r.id,
        projectId: r.project_id,
        name: r.name,
        dataType: r.data_type,
        options
      }
    })
  }

  // ---- Issues ----
  replaceProjectIssues(projectId: string, issues: RailIssue[]): void {
    const existingByItemId = new Map<string, { updatedAt: string; sessions: AgentSession[] }>()
    for (const row of this.queryAll<{
      project_item_id: string
      updated_at: string
      agent_sessions_json: string | null
    }>(
      'SELECT project_item_id, updated_at, agent_sessions_json FROM issues WHERE project_id = ? AND pending_sync = 0',
      [projectId]
    )) {
      let sessions: AgentSession[] = []
      try {
        const parsed: unknown = row.agent_sessions_json ? JSON.parse(row.agent_sessions_json) : []
        if (Array.isArray(parsed)) sessions = parsed as AgentSession[]
      } catch {
        sessions = []
      }
      existingByItemId.set(row.project_item_id, { updatedAt: row.updated_at, sessions })
    }

    // Preserve optimistic local items that haven't synced yet
    this.db.run('DELETE FROM issues WHERE project_id = ? AND pending_sync = 0', [projectId])

    for (const issue of issues) {
      let incomingSessions: AgentSession[]
      try {
        incomingSessions = issue.agentSessionsJson
          ? (JSON.parse(issue.agentSessionsJson) as AgentSession[])
          : extractAgentSessions(issue.body ?? '')
      } catch {
        incomingSessions = extractAgentSessions(issue.body ?? '')
      }
      const prev = existingByItemId.get(issue.projectItemId)
      const finalSessions =
        prev && prev.updatedAt === issue.updatedAt
          ? mergeAgentSessions(incomingSessions, prev.sessions)
          : incomingSessions
      const sessionsJson = JSON.stringify(finalSessions)
      const blockedByJson = issue.blockedByJson ?? '[]'
      this.db.run(
        `INSERT INTO issues(
          project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
          number, title, body, url, state, state_reason,
          status_option_id, status_name, priority_option_id, priority_name,
          parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
          labels_json, assignees_json, agent_sessions_json, blocked_by_json, updated_at, pending_sync
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_item_id) DO UPDATE SET
          issue_id = excluded.issue_id,
          repo_id = excluded.repo_id,
          repo_name = excluded.repo_name,
          number = excluded.number,
          title = excluded.title,
          body = excluded.body,
          url = excluded.url,
          state = excluded.state,
          state_reason = excluded.state_reason,
          status_option_id = excluded.status_option_id,
          status_name = excluded.status_name,
          priority_option_id = excluded.priority_option_id,
          priority_name = excluded.priority_name,
          parent_issue_id = excluded.parent_issue_id,
          sub_issues_total = excluded.sub_issues_total,
          sub_issues_completed = excluded.sub_issues_completed,
          comments_count = excluded.comments_count,
          labels_json = excluded.labels_json,
          assignees_json = excluded.assignees_json,
          agent_sessions_json = excluded.agent_sessions_json,
          blocked_by_json = excluded.blocked_by_json,
          updated_at = excluded.updated_at,
          pending_sync = 0
        WHERE issues.pending_sync = 0`,
        [
          issue.projectItemId,
          issue.issueId,
          issue.projectId,
          issue.accountLogin,
          issue.repoId,
          issue.repoNameWithOwner,
          issue.number,
          issue.title,
          issue.body,
          issue.url,
          issue.state,
          issue.stateReason,
          issue.statusOptionId,
          issue.statusName,
          issue.priorityOptionId,
          issue.priorityName,
          issue.parentIssueId,
          issue.subIssuesTotal,
          issue.subIssuesCompleted,
          issue.commentsCount,
          issue.labelsJson,
          issue.assigneesJson,
          sessionsJson,
          blockedByJson,
          issue.updatedAt,
          0
        ]
      )
    }

    // Auto-infer default repo for project if unset and items share a repo
    const proj = this.queryOne<{ default_repo_id: string | null }>(
      'SELECT default_repo_id FROM projects WHERE id = ?',
      [projectId]
    )
    if (proj && !proj.default_repo_id && issues.length > 0) {
      const firstRepo = issues.find((i) => i.repoId && i.repoNameWithOwner)
      if (firstRepo) {
        this.db.run('UPDATE projects SET default_repo_id = ?, default_repo_name = ? WHERE id = ?', [
          firstRepo.repoId,
          firstRepo.repoNameWithOwner,
          projectId
        ])
      }
    }

    this.schedulePersist()
  }

  listIssueRepoLinks(): Array<{ projectItemId: string; projectId: string; repoNameWithOwner: string; number: number; issueId: string; accountLogin: string }> {
    return this.queryAll<{ project_item_id: string; project_id: string; repo_name: string; number: number; issue_id: string; account_login: string }>(
      'SELECT project_item_id, project_id, repo_name, number, issue_id, account_login FROM issues'
    ).map((issue) => ({
      projectItemId: issue.project_item_id,
      projectId: issue.project_id,
      repoNameWithOwner: issue.repo_name,
      number: Number(issue.number),
      issueId: issue.issue_id,
      accountLogin: issue.account_login
    }))
  }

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
      state_reason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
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
      agent_sessions_json: string
      blocked_by_json: string
      updated_at: string
      pending_sync: number
    }>('SELECT * FROM issues ORDER BY updated_at DESC, number DESC')

    return rows.map((r) => ({
      projectItemId: r.project_item_id,
      issueId: r.issue_id,
      projectId: r.project_id,
      accountLogin: r.account_login,
      repoId: r.repo_id,
      repoNameWithOwner: r.repo_name,
      number: Number(r.number),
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
      pendingSync: r.pending_sync === 1
    }))
  }

  optimisticUpdateIssueStatus(
    projectItemId: string,
    statusOptionId: string | null,
    statusName: string,
    nextState: 'OPEN' | 'CLOSED',
    nextStateReason: 'COMPLETED' | 'NOT_PLANNED' | 'REOPENED' | null
  ): void {
    this.db.run(
      `UPDATE issues
       SET status_option_id = ?, status_name = ?, state = ?, state_reason = ?,
           updated_at = ?, pending_sync = 1
       WHERE project_item_id = ?`,
      [statusOptionId, statusName, nextState, nextStateReason, new Date().toISOString(), projectItemId]
    )
    this.schedulePersist()
  }

  optimisticUpdateIssuePriority(
    projectItemId: string,
    priorityOptionId: string | null,
    priorityName: string | null
  ): void {
    this.db.run(
      `UPDATE issues
       SET priority_option_id = ?, priority_name = ?, updated_at = ?, pending_sync = 1
       WHERE project_item_id = ?`,
      [priorityOptionId, priorityName, new Date().toISOString(), projectItemId]
    )
    this.schedulePersist()
  }

  optimisticUpdateIssueAssignees(issueId: string, assigneesJson: string): void {
    this.db.run(
      `UPDATE issues
       SET assignees_json = ?, updated_at = ?, pending_sync = 1
       WHERE issue_id = ?`,
      [assigneesJson, new Date().toISOString(), issueId]
    )
    this.schedulePersist()
  }

  optimisticUpdateIssueContent(issueId: string, title?: string, body?: string): void {
    const now = new Date().toISOString()
    if (title !== undefined && body !== undefined) {
      this.db.run(
        'UPDATE issues SET title = ?, body = ?, updated_at = ?, pending_sync = 1 WHERE issue_id = ?',
        [title, body, now, issueId]
      )
    } else if (title !== undefined) {
      this.db.run('UPDATE issues SET title = ?, updated_at = ?, pending_sync = 1 WHERE issue_id = ?', [
        title,
        now,
        issueId
      ])
    } else if (body !== undefined) {
      this.db.run('UPDATE issues SET body = ?, updated_at = ?, pending_sync = 1 WHERE issue_id = ?', [
        body,
        now,
        issueId
      ])
    }
    if (body !== undefined) {
      this.refreshIssueAgentSessions(issueId)
    }
    this.schedulePersist()
  }

  private refreshIssueAgentSessions(issueId: string, extraSessions?: AgentSession[]): void {
    const row = this.queryOne<{ body: string }>('SELECT body FROM issues WHERE issue_id = ? LIMIT 1', [
      issueId
    ])
    if (!row) return
    const comments = this.listIssueComments(issueId)
    const commentBodies = comments.map((c) => c.body)
    const commentAuthors = comments.map((c) => c.authorLogin)
    const baseSessions = extractAgentSessionsFromSignals({
      chunks: [row.body ?? '', ...commentBodies],
      botLogins: commentAuthors
    })
    const sessions =
      extraSessions && extraSessions.length > 0
        ? mergeAgentSessions(baseSessions, extraSessions)
        : baseSessions
    this.db.run('UPDATE issues SET agent_sessions_json = ? WHERE issue_id = ?', [
      JSON.stringify(sessions),
      issueId
    ])
  }

  optimisticInsertIssue(issue: RailIssue): void {
    const sessionsJson =
      issue.agentSessionsJson ?? JSON.stringify(extractAgentSessions(issue.body ?? ''))
    const blockedByJson = issue.blockedByJson ?? '[]'
    this.db.run(
      `INSERT INTO issues(
        project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
        number, title, body, url, state, state_reason,
        status_option_id, status_name, priority_option_id, priority_name,
        parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
        labels_json, assignees_json, agent_sessions_json, blocked_by_json, updated_at, pending_sync
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        issue.projectItemId,
        issue.issueId,
        issue.projectId,
        issue.accountLogin,
        issue.repoId,
        issue.repoNameWithOwner,
        issue.number,
        issue.title,
        issue.body,
        issue.url,
        issue.state,
        issue.stateReason,
        issue.statusOptionId,
        issue.statusName,
        issue.priorityOptionId,
        issue.priorityName,
        issue.parentIssueId,
        issue.subIssuesTotal,
        issue.subIssuesCompleted,
        issue.commentsCount,
        issue.labelsJson,
        issue.assigneesJson,
        sessionsJson,
        blockedByJson,
        issue.updatedAt
      ]
    )
    if (issue.parentIssueId) {
      this.db.run(
        'UPDATE issues SET sub_issues_total = sub_issues_total + 1 WHERE issue_id = ?',
        [issue.parentIssueId]
      )
    }
    this.schedulePersist()
  }

  finalizeCreatedIssue(
    local: { queueId: number; issueId: string | undefined; projectItemId: string },
    resolved: RailIssue
  ): void {
    if (!resolved.issueId || !resolved.projectItemId || !resolved.url || !(resolved.number > 0) ||
        isTemporaryId(resolved.issueId) || isTemporaryId(resolved.projectItemId) ||
        !isTemporaryId(local.projectItemId)) {
      throw new Error('GitHub did not confirm the created issue and project item')
    }
    const issues = this.listIssues()
    const temporary = issues.find((issue) => issue.projectItemId === local.projectItemId &&
      issue.accountLogin === resolved.accountLogin && isTemporaryId(issue.issueId))
    if (local.issueId && (!isTemporaryId(local.issueId) || (temporary && temporary.issueId !== local.issueId))) {
      throw new Error('Queued issue identity could not be verified')
    }
    const tempIssueId = local.issueId ?? temporary?.issueId
    const current = issues.find((issue) => issue.projectItemId === resolved.projectItemId)
    const rebound = this.listOutbox(resolved.accountLogin).flatMap((row) => {
      if (row.id === local.queueId || (row.deliveryState !== 'queued' && row.deliveryState !== 'waiting_dependency')) {
        return []
      }
      let payload: Record<string, unknown>
      try { payload = parseOutboxPayload(row.payloadJson) } catch { return [] }
      const fields = outboundIdFields[row.opType]
      let changed = false
      for (const field of fields) {
        if ((field === 'issueId' || field === 'parentIssueId') && tempIssueId && payload[field] === tempIssueId) {
          payload[field] = resolved.issueId
          changed = true
        } else if (field === 'projectItemId' && payload[field] === local.projectItemId) {
          payload[field] = resolved.projectItemId
          changed = true
        }
      }
      return changed ? [{ row, payload, waiting: hasTemporaryTarget(row.opType, payload) }] : []
    })
    const hasPendingEdits = rebound.some(({ row }) => row.opType.startsWith('update_'))
    const cached = hasPendingEdits ? temporary ?? current : current ?? temporary
    const realIssue: RailIssue = {
      ...resolved, ...cached,
      projectItemId: resolved.projectItemId,
      issueId: resolved.issueId,
      number: resolved.number,
      url: resolved.url,
      pendingSync: hasPendingEdits || Boolean(current?.pendingSync)
    }

    const sessionsJson =
      realIssue.agentSessionsJson ?? JSON.stringify(extractAgentSessions(realIssue.body ?? ''))
    const blockedByJson = realIssue.blockedByJson ?? '[]'
    this.db.run('SAVEPOINT finalize_outbox_issue')
    try {
      this.db.run('DELETE FROM issues WHERE project_item_id = ? AND account_login = ?', [local.projectItemId, resolved.accountLogin])
      this.db.run(
        `INSERT INTO issues(
          project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
          number, title, body, url, state, state_reason,
          status_option_id, status_name, priority_option_id, priority_name,
          parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
          labels_json, assignees_json, agent_sessions_json, blocked_by_json, updated_at, pending_sync
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_item_id) DO UPDATE SET
          issue_id = excluded.issue_id,
          number = excluded.number,
          url = excluded.url,
          agent_sessions_json = excluded.agent_sessions_json,
          blocked_by_json = excluded.blocked_by_json,
          pending_sync = excluded.pending_sync`,
        [
          realIssue.projectItemId,
          realIssue.issueId,
          realIssue.projectId,
          realIssue.accountLogin,
          realIssue.repoId,
          realIssue.repoNameWithOwner,
          realIssue.number,
          realIssue.title,
          realIssue.body,
          realIssue.url,
          realIssue.state,
          realIssue.stateReason,
          realIssue.statusOptionId,
          realIssue.statusName,
          realIssue.priorityOptionId,
          realIssue.priorityName,
          realIssue.parentIssueId,
          realIssue.subIssuesTotal,
          realIssue.subIssuesCompleted,
          realIssue.commentsCount,
          realIssue.labelsJson,
          realIssue.assigneesJson,
          sessionsJson,
          blockedByJson,
          realIssue.updatedAt,
          Number(realIssue.pendingSync)
        ]
      )
      if (tempIssueId) {
        this.db.run('UPDATE comments SET issue_id = ? WHERE issue_id = ?', [resolved.issueId, tempIssueId])
        this.db.run('UPDATE issues SET parent_issue_id = ? WHERE parent_issue_id = ? AND account_login = ?', [
          resolved.issueId, tempIssueId, resolved.accountLogin
        ])
      }
      for (const { row, payload, waiting } of rebound) {
        this.db.run(`UPDATE outbox SET payload_json = ?, delivery_state = ?, retry_at = 0, last_error = NULL
          WHERE id = ?`, [JSON.stringify(payload), waiting ? 'waiting_dependency' : 'queued', row.id])
      }
      this.db.run('DELETE FROM outbox WHERE id = ?', [local.queueId])
      this.db.run('RELEASE finalize_outbox_issue')
    } catch (error) {
      this.db.run('ROLLBACK TO finalize_outbox_issue')
      this.db.run('RELEASE finalize_outbox_issue')
      throw error
    }
    this.schedulePersist()
  }

  markIssueSynced(projectItemId: string): void {
    this.db.run('UPDATE issues SET pending_sync = 0 WHERE project_item_id = ?', [projectItemId])
    this.schedulePersist()
  }

  markIssueSyncedByIssueId(issueId: string): void {
    this.db.run('UPDATE issues SET pending_sync = 0 WHERE issue_id = ?', [issueId])
    this.schedulePersist()
  }

  // ---- Comments ----
  replaceIssueComments(
    issueId: string,
    comments: RailComment[],
    extraSessions?: AgentSession[]
  ): void {
    this.db.run("DELETE FROM comments WHERE issue_id = ? AND id NOT GLOB 'temp-comment-*'", [issueId])
    for (const c of comments) {
      this.db.run(
        `INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [c.id, issueId, c.authorLogin, c.authorAvatarUrl, c.body, c.url, c.createdAt, c.updatedAt]
      )
    }
    this.db.run(
      'UPDATE issues SET comments_count = (SELECT COUNT(*) FROM comments WHERE issue_id = ?) WHERE issue_id = ?',
      [issueId, issueId]
    )
    this.refreshIssueAgentSessions(issueId, extraSessions)
    this.schedulePersist()
  }

  optimisticInsertComment(comment: RailComment): void {
    this.db.run(
      `INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        comment.id,
        comment.issueId,
        comment.authorLogin,
        comment.authorAvatarUrl,
        comment.body,
        comment.url,
        comment.createdAt,
        comment.updatedAt
      ]
    )
    this.db.run('UPDATE issues SET comments_count = comments_count + 1 WHERE issue_id = ?', [
      comment.issueId
    ])
    this.refreshIssueAgentSessions(comment.issueId)
    this.schedulePersist()
  }

  finalizeCreatedComment(tempId: string, real: RailComment): void {
    this.db.run('DELETE FROM comments WHERE id = ?', [tempId])
    this.db.run(
      `INSERT OR REPLACE INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        real.id,
        real.issueId,
        real.authorLogin,
        real.authorAvatarUrl,
        real.body,
        real.url,
        real.createdAt,
        real.updatedAt
      ]
    )
    this.refreshIssueAgentSessions(real.issueId)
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

  // ---- Repos ----
  replaceAccountRepos(accountLogin: string, repos: RepoSummary[]): void {
    this.db.run('DELETE FROM repos WHERE account_login = ?', [accountLogin])
    for (const r of repos) {
      this.db.run(
        `INSERT INTO repos(id, account_login, name_with_owner, is_private, updated_at)
         VALUES(?, ?, ?, ?, ?)`,
        [r.id, accountLogin, r.nameWithOwner, r.isPrivate ? 1 : 0, r.updatedAt ?? '']
      )
    }
    this.schedulePersist()
  }

  upsertRepo(repo: RepoSummary): void {
    this.db.run(
      `INSERT OR REPLACE INTO repos(id, account_login, name_with_owner, is_private, updated_at)
       VALUES(?, ?, ?, ?, ?)`,
      [repo.id, repo.accountLogin, repo.nameWithOwner, repo.isPrivate ? 1 : 0, repo.updatedAt ?? '']
    )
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

  // ---- Repo Local Bindings & Issue Worktrees ----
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
    for (const r of rows) {
      map[r.repo_name] = r.local_path
    }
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

  getIssueWorktree(repoNameWithOwner: string, issueNumber: number): IssueWorktreeRecord | null {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return null
    const r = this.queryOne<{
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
    }>('SELECT * FROM issue_worktrees WHERE repo_name = ? AND issue_number = ?', [
      repoKey,
      issueNumber
    ])
    if (!r) return null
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
    const rows = this.queryAll<{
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
    }>('SELECT * FROM issue_worktrees ORDER BY last_dispatched_at DESC')

    return rows.map((r) => ({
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
    }))
  }

  // ---- Pull Requests ----
  replaceRepoPullRequests(
    accountLogin: string,
    repoNameWithOwner: string,
    prs: RailPullRequest[]
  ): void {
    const repoKey = normalizeRepoKey(repoNameWithOwner)
    if (!repoKey) return
    this.db.run('DELETE FROM pull_requests WHERE LOWER(repo_name) = ?', [repoKey])
    for (const pr of prs) {
      this.upsertPullRequest({ ...pr, accountLogin })
    }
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
      ON CONFLICT(id) DO UPDATE SET
        account_login = excluded.account_login,
        repo_name = excluded.repo_name,
        number = excluded.number,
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
    patch: Partial<Pick<RailPullRequest, 'state' | 'isDraft' | 'mergedAt'>>
  ): void {
    const existing = this.queryOne<{
      state: 'OPEN' | 'CLOSED' | 'MERGED'
      is_draft: number
      merged_at: string | null
    }>('SELECT state, is_draft, merged_at FROM pull_requests WHERE id = ?', [prId])
    if (!existing) return
    const nextState = patch.state ?? existing.state
    const nextDraft = patch.isDraft !== undefined ? (patch.isDraft ? 1 : 0) : existing.is_draft
    const nextMergedAt = patch.mergedAt !== undefined ? patch.mergedAt : existing.merged_at
    this.db.run(
      'UPDATE pull_requests SET state = ?, is_draft = ?, merged_at = ?, updated_at = ? WHERE id = ?',
      [nextState, nextDraft, nextMergedAt, new Date().toISOString(), prId]
    )
    this.schedulePersist()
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

  // ---- Outbox ----
  enqueueOutbox(
    accountLogin: string,
    opType: OutboxRecord['opType'],
    payload: Record<string, unknown>
  ): number {
    this.db.run(
      `INSERT INTO outbox(account_login, op_type, payload_json, created_at, attempts, last_error)
       VALUES(?, ?, ?, ?, 0, NULL)`,
      [accountLogin, opType, JSON.stringify(payload), new Date().toISOString()]
    )
    const row = this.queryOne<{ id: number }>('SELECT last_insert_rowid() AS id')
    this.schedulePersist()
    return Number(row?.id ?? 0)
  }

  listDueOutboxAccounts(now: number, login?: string): string[] {
    return this.queryAll<{ account_login: string }>(`
      SELECT DISTINCT o.account_login FROM outbox o
      JOIN accounts a ON a.login = o.account_login AND a.enabled = 1
      WHERE o.delivery_state = 'queued' AND o.retry_at <= ?
        AND (? IS NULL OR o.account_login = ?)`,
      [now, login ?? null, login ?? null]
    ).map((row) => row.account_login)
  }

  listOutbox(login?: string): OutboxRecord[] {
    const rows = this.queryAll<{
      id: number
      account_login: string
      op_type: OutboxRecord['opType']
      payload_json: string
      created_at: string
      attempts: number
      last_error: string | null
      retry_at: number
      delivery_state: OutboxRecord['deliveryState']
    }>('SELECT * FROM outbox WHERE ? IS NULL OR account_login = ? ORDER BY id ASC', [
      login ?? null, login ?? null
    ])

    return rows.map((r) => ({
      id: Number(r.id),
      accountLogin: r.account_login,
      opType: r.op_type,
      payloadJson: r.payload_json,
      createdAt: r.created_at,
      attempts: Number(r.attempts),
      lastError: r.last_error,
      retryAt: Number(r.retry_at),
      deliveryState: r.delivery_state
    }))
  }

  removeOutbox(id: number): void {
    this.db.run('DELETE FROM outbox WHERE id = ?', [id])
    this.schedulePersist()
  }

  setOutboxDelivery(
    id: number,
    state: OutboxRecord['deliveryState'],
    options: { error?: string; retryAt?: number; countFailure?: boolean } = {}
  ): void {
    this.db.run(`UPDATE outbox SET delivery_state = ?, retry_at = ?,
      attempts = attempts + ?, last_error = ? WHERE id = ?`,
      [state, options.retryAt ?? 0, Number(Boolean(options.countFailure)), options.error ?? null, id])
    this.schedulePersist()
  }

  countOutbox(state?: OutboxRecord['deliveryState']): number {
    const row = this.queryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM outbox WHERE ? IS NULL OR delivery_state = ?',
      [state ?? null, state ?? null]
    )
    return Number(row?.cnt ?? 0)
  }

  private listOutboxAttention(issues: RailIssue[]): OutboxAttentionItem[] {
    const held = this.listOutbox().filter((row) =>
      row.deliveryState === 'needs_review' || row.deliveryState === 'waiting_dependency'
    )
    return held.map((row) => {
      let payload: Record<string, unknown> = {}
      try { payload = parseOutboxPayload(row.payloadJson) } catch { /* Keep the queue ID visible. */ }
      const issueId = row.opType === 'create_issue' ? payload.tempIssueId : payload.issueId
      const itemId = row.opType === 'create_issue' ? payload.tempProjectItemId : payload.projectItemId
      const issue = issues.find((entry) => entry.accountLogin === row.accountLogin &&
        (entry.projectItemId === itemId || entry.issueId === issueId))
      return {
        id: row.id, accountLogin: row.accountLogin, opType: row.opType,
        state: row.deliveryState === 'needs_review' ? 'needs_review' : 'waiting_dependency',
        issueTitle: issue?.title ?? (row.opType === 'create_issue' && typeof payload.title === 'string' ? payload.title : null),
        issueNumber: issue && issue.number > 0 ? issue.number : null
      }
    })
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

    const issues = this.listIssues()
    const outboxAttention = this.listOutboxAttention(issues)
    return {
      accounts,
      projects: this.listProjects(),
      fields: this.listProjectFields(),
      issues,
      repos: this.listRepos(),
      repoLocalPaths: this.listRepoLocalPaths(),
      worktrees: this.listIssueWorktrees(),
      pullRequests: this.listPullRequests(),
      syncStatus: {
        syncing,
        lastSyncAt,
        pendingOutbox: this.countOutbox(),
        outboxNeedsReview: outboxAttention.filter((row) => row.state === 'needs_review').length,
        outboxAttention,
        accountErrors
      },
      settings: this.getAppSettings(resolvedTheme)
    }
  }
}
