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
import type {
  AgentSession,
  DispatchAgentCliId,
  DispatchLaunchMode,
  DispatchTerminalId,
  FontSizePreference,
  GitHubAccount,
  IssueWorktreeRecord,
  OutboxRecord,
  ProjectField,
  ProjectFieldOption,
  RailComment,
  RailIssue,
  RailProject,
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
        last_error TEXT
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
        PRIMARY KEY (repo_name, issue_number)
      );

      CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id);
      CREATE INDEX IF NOT EXISTS idx_issues_issue_id ON issues(issue_id);
      CREATE INDEX IF NOT EXISTS idx_comments_issue_id ON comments(issue_id);
      CREATE INDEX IF NOT EXISTS idx_project_fields_project ON project_fields(project_id);
      CREATE INDEX IF NOT EXISTS idx_repos_account ON repos(account_login);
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

    const rawLaunchMode = this.getSetting('dispatchLaunchMode', 'confirm')
    const dispatchLaunchMode: DispatchLaunchMode =
      rawLaunchMode === 'immediate' ? 'immediate' : 'confirm'

    return {
      syncIntervalSec: Number(this.getSetting('syncIntervalSec', '25')) || 25,
      alwaysOnTop: this.getSetting('alwaysOnTop', 'false') === 'true',
      compactMode: this.getSetting('compactMode', 'false') === 'true',
      theme,
      resolvedTheme,
      fontSize,
      favoriteProjectIds,
      preferredAgentCli,
      preferredTerminal,
      dispatchLaunchMode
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
    }>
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
      if (!incomingIds.has(oldId)) {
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
      this.db.run(
        `INSERT INTO issues(
          project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
          number, title, body, url, state, state_reason,
          status_option_id, status_name, priority_option_id, priority_name,
          parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
          labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
    this.db.run(
      `INSERT INTO issues(
        project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
        number, title, body, url, state, state_reason,
        status_option_id, status_name, priority_option_id, priority_name,
        parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
        labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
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

  finalizeCreatedIssue(tempProjectItemId: string, realIssue: RailIssue): void {
    const sessionsJson =
      realIssue.agentSessionsJson ?? JSON.stringify(extractAgentSessions(realIssue.body ?? ''))
    this.db.run('DELETE FROM issues WHERE project_item_id = ?', [tempProjectItemId])
    this.db.run(
      `INSERT INTO issues(
        project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
        number, title, body, url, state, state_reason,
        status_option_id, status_name, priority_option_id, priority_name,
        parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
        labels_json, assignees_json, agent_sessions_json, updated_at, pending_sync
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(project_item_id) DO UPDATE SET
        issue_id = excluded.issue_id,
        number = excluded.number,
        url = excluded.url,
        agent_sessions_json = excluded.agent_sessions_json,
        pending_sync = 0`,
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
        realIssue.updatedAt
      ]
    )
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
    this.db.run('DELETE FROM comments WHERE issue_id = ?', [issueId])
    for (const c of comments) {
      this.db.run(
        `INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [c.id, issueId, c.authorLogin, c.authorAvatarUrl, c.body, c.url, c.createdAt, c.updatedAt]
      )
    }
    this.db.run('UPDATE issues SET comments_count = ? WHERE issue_id = ?', [comments.length, issueId])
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
    this.db.run(
      `INSERT INTO issue_worktrees(
        repo_name, issue_number, issue_id, local_repo_path, worktree_path,
        branch_name, agent_cli, terminal_app, created_at, last_dispatched_at
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repo_name, issue_number) DO UPDATE SET
        issue_id = excluded.issue_id,
        local_repo_path = excluded.local_repo_path,
        worktree_path = excluded.worktree_path,
        branch_name = excluded.branch_name,
        agent_cli = excluded.agent_cli,
        terminal_app = excluded.terminal_app,
        last_dispatched_at = excluded.last_dispatched_at`,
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
        record.lastDispatchedAt
      ]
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
      lastDispatchedAt: r.last_dispatched_at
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
      lastDispatchedAt: r.last_dispatched_at
    }))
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

  listOutbox(): OutboxRecord[] {
    const rows = this.queryAll<{
      id: number
      account_login: string
      op_type: OutboxRecord['opType']
      payload_json: string
      created_at: string
      attempts: number
      last_error: string | null
    }>('SELECT * FROM outbox ORDER BY id ASC')

    return rows.map((r) => ({
      id: Number(r.id),
      accountLogin: r.account_login,
      opType: r.op_type,
      payloadJson: r.payload_json,
      createdAt: r.created_at,
      attempts: Number(r.attempts),
      lastError: r.last_error
    }))
  }

  removeOutbox(id: number): void {
    this.db.run('DELETE FROM outbox WHERE id = ?', [id])
    this.schedulePersist()
  }

  markOutboxFailed(id: number, error: string): void {
    this.db.run('UPDATE outbox SET attempts = attempts + 1, last_error = ? WHERE id = ?', [
      error,
      id
    ])
    this.schedulePersist()
  }

  countOutbox(): number {
    const row = this.queryOne<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM outbox')
    return Number(row?.cnt ?? 0)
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
      projects: this.listProjects(),
      fields: this.listProjectFields(),
      issues: this.listIssues(),
      repos: this.listRepos(),
      repoLocalPaths: this.listRepoLocalPaths(),
      worktrees: this.listIssueWorktrees(),
      syncStatus: {
        syncing,
        lastSyncAt,
        pendingOutbox: this.countOutbox(),
        accountErrors
      },
      settings: this.getAppSettings(resolvedTheme)
    }
  }
}
