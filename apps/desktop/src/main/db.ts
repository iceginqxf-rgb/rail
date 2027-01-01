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
  ApiUsageSource,
  ApiUsageSourceTotal,
  DispatchAgentCliId,
  DispatchTerminalId,
  FontSizePreference,
  GitHubAccount,
  IssueBlockerRef,
  IssueWorktreeRecord,
  LocalWorkstreamProject,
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
  StuckWrite,
  ThemePreference
} from '../shared/types'

const require = createRequire(import.meta.url)

const API_USAGE_RETENTION_MINUTES = 24 * 60

function resolveSqlWasmPath(): string {
  return require.resolve('sql.js/dist/sql-wasm.wasm')
}

interface StoredCard {
  project_item_id: string
  issue_id: string
  content_updated_at: string | null
  updated_at: string
  title: string
  body: string
  state: RailIssue['state']
  state_reason: RailIssue['stateReason']
  status_option_id: string | null
  status_name: string
  priority_option_id: string | null
  priority_name: string | null
  assignees_json: string
  agent_sessions_json: string | null
  blocked_by_json: string | null
}

/** Parts of a card that are edited, queued and protected separately. */
type CardField = 'status' | 'priority' | 'assignees' | 'content'
const CARD_FIELDS: CardField[] = ['status', 'priority', 'assignees', 'content']

const FIELD_BY_WRITE: Partial<Record<OutboxRecord['opType'], CardField>> = {
  update_status: 'status',
  update_priority: 'priority',
  update_assignees: 'assignees',
  update_issue_content: 'content'
}

/** Status and priority belong to one card; assignees and content to the issue on every board. */
function editTarget(opType: OutboxRecord['opType'], payload: Record<string, unknown>): string | null {
  const field = FIELD_BY_WRITE[opType]
  if (!field) return null
  const id = field === 'status' || field === 'priority' ? payload.projectItemId : payload.issueId
  return typeof id === 'string' ? id : null
}

export function isTemporaryId(id: unknown): boolean {
  return typeof id === 'string' && id.startsWith('temp-')
}

function parseAgentSessions(json: string | null | undefined): AgentSession[] | null {
  try {
    const parsed: unknown = json ? JSON.parse(json) : null
    return Array.isArray(parsed) ? (parsed as AgentSession[]) : null
  } catch {
    return null
  }
}

/** Blockers on the same board take their state from its index; an open one elsewhere cannot. */
function refreshBlockers(
  json: string | null,
  byIssueId: Map<string, RailIssue>
): { blockedByJson: string; waitsOutside: boolean } {
  const original = json ?? '[]'
  let refs: IssueBlockerRef[] | null
  try {
    refs = JSON.parse(original) as IssueBlockerRef[] | null
  } catch {
    refs = null
  }
  // `null` means the blockers are not fully known, which only a content read can change.
  if (!Array.isArray(refs) || refs.length === 0) return { blockedByJson: original, waitsOutside: false }
  const next = refs.map((ref) => {
    const current = byIssueId.get(ref.id)
    return current ? { ...ref, state: current.state, title: current.title } : ref
  })
  return {
    blockedByJson: JSON.stringify(next),
    waitsOutside: next.some((ref) => ref.state === 'OPEN' && !byIssueId.has(ref.id))
  }
}

export class RailDatabase {
  private localRevision = 0
  private lastEditByField = new Map<string, number>()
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
    if (!columns.some((c) => c.name === 'content_updated_at')) {
      this.db.run('ALTER TABLE issues ADD COLUMN content_updated_at TEXT')
    }
    const projectColumns = this.queryAll<{ name: string }>('PRAGMA table_info(projects)')
    if (!projectColumns.some((c) => c.name === 'items_version')) {
      this.db.run("ALTER TABLE projects ADD COLUMN items_version TEXT NOT NULL DEFAULT ''")
      this.db.run('ALTER TABLE projects ADD COLUMN full_synced_at TEXT')
      this.db.run('UPDATE projects SET items_version = updated_at')
    }
    if (!projectColumns.some((c) => c.name === 'items_synced_at')) {
      this.db.run('ALTER TABLE projects ADD COLUMN items_synced_at TEXT')
    }
    const accountColumns = this.queryAll<{ name: string }>('PRAGMA table_info(accounts)')
    if (!accountColumns.some((c) => c.name === 'paused_until')) {
      this.db.run('ALTER TABLE accounts ADD COLUMN paused_until INTEGER')
    }
    const prColumns = this.queryAll<{ name: string }>('PRAGMA table_info(pull_requests)')
    if (!prColumns.some((c) => c.name === 'head_ref_oid')) {
      this.db.run('ALTER TABLE pull_requests ADD COLUMN head_ref_oid TEXT')
    }
    const outboxColumns = this.queryAll<{ name: string }>('PRAGMA table_info(outbox)')
    if (!outboxColumns.some((c) => c.name === 'state')) {
      this.db.run("ALTER TABLE outbox ADD COLUMN state TEXT NOT NULL DEFAULT 'pending'")
    }
    if (!outboxColumns.some((c) => c.name === 'attempted_at')) {
      this.db.run('ALTER TABLE outbox ADD COLUMN attempted_at INTEGER')
    }
    // Setting a field twice gives the same result, so only creations stay unconfirmed.
    this.db.run(
      "UPDATE outbox SET state = 'pending' WHERE state = 'uncertain' AND op_type NOT IN ('create_issue', 'add_comment')"
    )
    // Rail quit before the answer came back.
    this.db.run("UPDATE outbox SET state = 'uncertain' WHERE state = 'sending'")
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
        template_project_id TEXT,
        last_sync_at TEXT,
        sync_error TEXT,
        paused_until INTEGER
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
        updated_at TEXT NOT NULL DEFAULT '',
        items_version TEXT NOT NULL DEFAULT '',
        full_synced_at TEXT,
        items_synced_at TEXT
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
        state TEXT NOT NULL DEFAULT 'pending',
        attempted_at INTEGER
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

      CREATE TABLE IF NOT EXISTS api_usage (
        minute INTEGER NOT NULL,
        account_login TEXT NOT NULL,
        source TEXT NOT NULL,
        operation TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        points INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (minute, account_login, source, operation)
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

  /** Rate-limit pauses outlive a restart, so relaunching Rail never calls GitHub too early. */
  setAccountPausedUntil(login: string, untilMs: number | null): void {
    this.db.run('UPDATE accounts SET paused_until = ? WHERE login = ?', [untilMs, login])
    this.schedulePersist()
  }

  // Host-only projects can have no Rail account. A disabled account is an explicit opt-out.
  boardAccount(login: string) {
    const row = this.queryOne<{ login: string; enabled: number; paused_until: number | null }>(
      'SELECT login, enabled, paused_until FROM accounts WHERE login = ? COLLATE NOCASE', [login]
    )
    if (!row) return
    return { login: row.login, enabled: row.enabled === 1, retryAt: row.paused_until && row.paused_until > Date.now() ? row.paused_until : null }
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
    this.db.run('DELETE FROM projects WHERE account_login = ?', [login])
    this.db.run('DELETE FROM issues WHERE account_login = ?', [login])
    this.db.run('DELETE FROM repos WHERE account_login = ?', [login])
    this.db.run('DELETE FROM api_usage WHERE account_login = ?', [login])
    this.db.run('DELETE FROM outbox WHERE account_login = ?', [login])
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
      avatarUrl: r.avatar_url || `https://github.com/${encodeURIComponent(r.login)}.png?size=48`,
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
    mode: 'replace' | 'upsert' = 'replace'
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
      if (mode === 'replace' && !incomingIds.has(oldId)) {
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
      items_synced_at: string | null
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
      itemCount: Number(r.item_count) || 0,
      syncedAt: r.items_synced_at
    }))
  }

  /** Which version of a board its stored cards reflect, unlike `updatedAt`, which the catalog sets. */
  getProjectSyncState(projectId: string): { itemsVersion: string; fullSyncedAt: string | null } {
    const row = this.queryOne<{ items_version: string; full_synced_at: string | null }>(
      'SELECT items_version, full_synced_at FROM projects WHERE id = ?',
      [projectId]
    )
    return { itemsVersion: row?.items_version ?? '', fullSyncedAt: row?.full_synced_at ?? null }
  }

  /** Call only once every card of that version is stored, so an interrupted read is retried. */
  markProjectItemsSynced(
    projectId: string,
    state: { itemsVersion: string; syncedAt: string; full: boolean }
  ): void {
    this.db.run(
      `UPDATE projects SET items_version = ?, items_synced_at = ?, full_synced_at = COALESCE(?, full_synced_at)
       WHERE id = ?`,
      [state.itemsVersion, state.syncedAt, state.full ? state.syncedAt : null, projectId]
    )
    this.schedulePersist()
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
  /** Agents recognised on the PRs that close an issue, from the pull request lists we already hold. */
  private listAgentsByClosingIssue(): Map<string, AgentSession[]> {
    const byIssueId = new Map<string, AgentSession[]>()
    for (const row of this.queryAll<{ closing_issues_json: string; agent_sessions_json: string }>(
      "SELECT closing_issues_json, agent_sessions_json FROM pull_requests WHERE agent_sessions_json <> '[]'"
    )) {
      try {
        const sessions = JSON.parse(row.agent_sessions_json) as AgentSession[]
        for (const ref of JSON.parse(row.closing_issues_json) as PullRequestClosingIssueRef[]) {
          byIssueId.set(ref.id, mergeAgentSessions(byIssueId.get(ref.id) ?? [], sessions))
        }
      } catch {
        // ignore malformed cache rows
      }
    }
    return byIssueId
  }

  /**
   * Local edits are numbered. A read notes the number before it starts and passes it back as
   * `since`, so data fetched before an edit can never overwrite that edit.
   */
  getLocalRevision(): number {
    return this.localRevision
  }

  private touchField(field: CardField, column: 'project_item_id' | 'issue_id', id: string): void {
    this.localRevision += 1
    for (const row of this.queryAll<{ project_item_id: string }>(
      `SELECT project_item_id FROM issues WHERE ${column} = ?`,
      [id]
    )) {
      this.lastEditByField.set(`${row.project_item_id}:${field}`, this.localRevision)
    }
  }

  /** Unsaved edits, by card id (status, priority) or issue id (assignees, content). */
  private listQueuedFields(): Map<string, Set<CardField>> {
    const queued = new Map<string, Set<CardField>>()
    for (const op of this.listOutbox()) {
      const target = editTarget(op.opType, JSON.parse(op.payloadJson) as Record<string, unknown>)
      if (!target) continue
      queued.set(target, (queued.get(target) ?? new Set()).add(FIELD_BY_WRITE[op.opType]!))
    }
    return queued
  }

  /** The parts of a card a read must leave alone: not saved yet, or edited after it began. */
  private protectedFields(
    card: { project_item_id: string; issue_id: string },
    queued: Map<string, Set<CardField>>,
    since: number | undefined
  ): CardField[] {
    return CARD_FIELDS.filter(
      (field) =>
        queued.get(card.project_item_id)?.has(field) ||
        queued.get(card.issue_id)?.has(field) ||
        (since !== undefined &&
          (this.lastEditByField.get(`${card.project_item_id}:${field}`) ?? 0) > since)
    )
  }

  private keepLocalFields(issue: RailIssue, row: StoredCard, fields: CardField[]): RailIssue {
    const kept = { ...issue }
    for (const field of fields) {
      if (field === 'status') {
        kept.statusOptionId = row.status_option_id
        kept.statusName = row.status_name
        kept.state = row.state
        kept.stateReason = row.state_reason
      } else if (field === 'priority') {
        kept.priorityOptionId = row.priority_option_id
        kept.priorityName = row.priority_name
      } else if (field === 'assignees') {
        kept.assigneesJson = row.assignees_json
      } else {
        kept.title = row.title
        kept.body = row.body
      }
    }
    return kept
  }

  private listStoredCards(projectId: string): Map<string, StoredCard> {
    return new Map(
      this.queryAll<StoredCard>(
        `SELECT project_item_id, issue_id, content_updated_at, updated_at, title, body, state,
                state_reason, status_option_id, status_name, priority_option_id, priority_name,
                assignees_json, agent_sessions_json, blocked_by_json
         FROM issues WHERE project_id = ?`,
        [projectId]
      ).map((row) => [row.project_item_id, row])
    )
  }

  private removeMissingCards(
    stored: Map<string, StoredCard>,
    issues: RailIssue[],
    since: number | undefined
  ): void {
    const present = new Set(issues.map((i) => i.projectItemId))
    const queued = this.listQueuedFields()
    for (const [itemId, row] of stored) {
      if (present.has(itemId) || isTemporaryId(itemId)) continue
      if (this.protectedFields(row, queued, since).length > 0) continue
      this.db.run('DELETE FROM issues WHERE project_item_id = ?', [itemId])
    }
  }

  /** Stores a complete read of a board: every issue with its content, and nothing else. */
  replaceProjectIssues(
    projectId: string,
    issues: RailIssue[],
    opts?: {
      since?: number
      /** Set when `issues` was read without its linked PRs, so agents found earlier must be kept. */
      keepKnownAgents?: boolean
    }
  ): void {
    const stored = this.listStoredCards(projectId)
    this.removeMissingCards(stored, issues, opts?.since)
    this.storeIssueContents(issues, stored, opts)
    this.inferDefaultRepo(projectId, issues)
    this.schedulePersist()
  }

  /**
   * Stores a board index: statuses, titles and which cards exist. Returns the cards whose content
   * has to be read again because it is new or changed, or because it waits on an issue outside this
   * board, whose closing would not show up here.
   */
  applyProjectIndex(
    projectId: string,
    index: RailIssue[],
    opts: { since: number; complete: boolean }
  ): RailIssue[] {
    this.dropSatisfiedWrites(index)
    const stored = this.listStoredCards(projectId)
    const queued = this.listQueuedFields()
    if (opts.complete) this.removeMissingCards(stored, index, opts.since)
    const byIssueId = new Map(index.map((i) => [i.issueId, i]))
    const needContent: RailIssue[] = []

    for (const read of index) {
      const row = stored.get(read.projectItemId)
      if (!row) {
        this.upsertIssue(read, { sessionsJson: '[]', contentUpdatedAt: null })
        needContent.push(read)
        continue
      }
      const issue = this.keepLocalFields(read, row, this.protectedFields(row, queued, opts.since))
      const { blockedByJson, waitsOutside } = refreshBlockers(row.blocked_by_json, byIssueId)
      this.db.run(
        `UPDATE issues SET
           title = ?, url = ?, state = ?, state_reason = ?,
           status_option_id = ?, status_name = ?, priority_option_id = ?, priority_name = ?,
           parent_issue_id = ?, sub_issues_total = ?, sub_issues_completed = ?,
           repo_id = ?, repo_name = ?, number = ?, blocked_by_json = ?, updated_at = ?
         WHERE project_item_id = ?`,
        [
          issue.title,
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
          issue.repoId,
          issue.repoNameWithOwner,
          issue.number,
          blockedByJson,
          issue.updatedAt,
          issue.projectItemId
        ]
      )
      if (row.content_updated_at !== issue.updatedAt || waitsOutside) needContent.push(issue)
    }

    this.inferDefaultRepo(projectId, index)
    this.schedulePersist()
    return needContent
  }

  /** Stores the content of some cards after an index, leaving the rest of the board alone. */
  applyIssueContents(projectId: string, issues: RailIssue[], opts: { since: number }): void {
    this.storeIssueContents(issues, this.listStoredCards(projectId), {
      since: opts.since,
      keepKnownAgents: true
    })
    this.schedulePersist()
  }

  private storeIssueContents(
    issues: RailIssue[],
    stored: Map<string, StoredCard>,
    opts?: { since?: number; keepKnownAgents?: boolean }
  ): void {
    const agentsByClosingIssue = opts?.keepKnownAgents ? this.listAgentsByClosingIssue() : null
    const queued = this.listQueuedFields()
    for (const read of issues) {
      const row = stored.get(read.projectItemId)
      const issue = row
        ? this.keepLocalFields(read, row, this.protectedFields(row, queued, opts?.since))
        : read

      let sessions = parseAgentSessions(issue.agentSessionsJson) ?? extractAgentSessions(issue.body ?? '')
      if (agentsByClosingIssue) {
        sessions = mergeAgentSessions(sessions, agentsByClosingIssue.get(issue.issueId) ?? [])
      }
      const unchanged = (row?.content_updated_at ?? row?.updated_at) === issue.updatedAt
      if (row && (unchanged || agentsByClosingIssue)) {
        // Once the issue moved on, who worked on it still holds but "running" may not.
        const known = (parseAgentSessions(row.agent_sessions_json) ?? []).map((s) =>
          !unchanged && s.status === 'running' ? { ...s, status: null } : s
        )
        sessions = mergeAgentSessions(sessions, known)
      }
      this.upsertIssue(issue, {
        sessionsJson: JSON.stringify(sessions),
        contentUpdatedAt: issue.updatedAt
      })
    }
  }

  private upsertIssue(
    issue: RailIssue,
    stored: { sessionsJson: string; contentUpdatedAt: string | null }
  ): void {
    this.db.run(
      `INSERT INTO issues(
        project_item_id, issue_id, project_id, account_login, repo_id, repo_name,
        number, title, body, url, state, state_reason,
        status_option_id, status_name, priority_option_id, priority_name,
        parent_issue_id, sub_issues_total, sub_issues_completed, comments_count,
        labels_json, assignees_json, agent_sessions_json, blocked_by_json, updated_at,
        content_updated_at, pending_sync
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(project_item_id) DO UPDATE SET
        issue_id = excluded.issue_id,
        project_id = excluded.project_id,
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
        content_updated_at = excluded.content_updated_at`,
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
        stored.sessionsJson,
        issue.blockedByJson ?? '[]',
        issue.updatedAt,
        stored.contentUpdatedAt
      ]
    )
  }

  /** Uses the repo of the board's first issue when the project has none set. */
  private inferDefaultRepo(projectId: string, issues: RailIssue[]): void {
    const firstRepo = issues.find((i) => i.repoId && i.repoNameWithOwner)
    if (!firstRepo) return
    this.db.run(
      `UPDATE projects SET default_repo_id = ?, default_repo_name = ?
       WHERE id = ? AND (default_repo_id IS NULL OR default_repo_id = '')`,
      [firstRepo.repoId, firstRepo.repoNameWithOwner, projectId]
    )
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

    const stuckIds = new Map<unknown, 'uncertain' | 'failed'>()
    for (const op of this.listOutbox()) {
      if (op.state === 'pending' || op.state === 'sending') continue
      const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
      const target =
        op.opType === 'create_issue' ? payload.tempProjectItemId : (payload.projectItemId ?? payload.issueId)
      if (target) stuckIds.set(target, op.state)
    }

    return rows.map((r) => {
      const stuck = stuckIds.get(r.project_item_id) ?? stuckIds.get(r.issue_id)
      return {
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
        pendingSync: r.pending_sync === 1,
        syncOutcome: stuck ?? (r.pending_sync === 1 ? 'pending' : 'synced')
      }
    })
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
    this.touchField('status', 'project_item_id', projectItemId)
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
    this.touchField('priority', 'project_item_id', projectItemId)
    this.schedulePersist()
  }

  optimisticUpdateIssueAssignees(issueId: string, assigneesJson: string): void {
    this.db.run(
      `UPDATE issues
       SET assignees_json = ?, updated_at = ?, pending_sync = 1
       WHERE issue_id = ?`,
      [assigneesJson, new Date().toISOString(), issueId]
    )
    this.touchField('assignees', 'issue_id', issueId)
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
    this.touchField('content', 'issue_id', issueId)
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

  /**
   * Gives a card created offline its real ids. Edits made to it meanwhile stay, and queued ones
   * are pointed at the real issue so they can be sent.
   */
  adoptCreatedIssue(
    temp: { projectItemId: string; issueId: string },
    created: { projectItemId: string; issueId: string; number: number; url: string }
  ): void {
    // A board read may have picked the new issue up already.
    this.db.run('DELETE FROM issues WHERE project_item_id = ?', [created.projectItemId])
    this.db.run(
      `UPDATE issues SET project_item_id = ?, issue_id = ?, number = ?, url = ?, content_updated_at = NULL
       WHERE project_item_id = ?`,
      [created.projectItemId, created.issueId, created.number, created.url, temp.projectItemId]
    )
    this.db.run('UPDATE issues SET parent_issue_id = ? WHERE parent_issue_id = ?', [
      created.issueId,
      temp.issueId
    ])
    this.db.run('UPDATE comments SET issue_id = ? WHERE issue_id = ?', [created.issueId, temp.issueId])

    const realId = new Map([
      [temp.projectItemId, created.projectItemId],
      [temp.issueId, created.issueId]
    ])
    for (const op of this.listOutbox()) {
      const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
      let changed = false
      for (const [key, value] of Object.entries(payload)) {
        const real = typeof value === 'string' ? realId.get(value) : undefined
        if (!real || key === 'tempProjectItemId' || key === 'tempIssueId') continue
        payload[key] = real
        changed = true
      }
      // GitHub creates every issue open, whatever status it was given here.
      if (changed && op.opType === 'update_status') payload.prevState = 'OPEN'
      if (changed) this.updateOutboxPayload(op.id, payload)
    }
    // A read that began before the issue existed must not remove its card.
    for (const field of CARD_FIELDS) {
      this.touchField(field, 'project_item_id', created.projectItemId)
    }
    this.refreshPendingMarks()
    this.schedulePersist()
  }

  /** Marks a sent edit as saved. The card stays marked as unsaved while other edits of it wait. */
  completeWrite(op: OutboxRecord): void {
    const target = editTarget(op.opType, JSON.parse(op.payloadJson) as Record<string, unknown>)
    this.db.run('DELETE FROM outbox WHERE id = ?', [op.id])
    const field = FIELD_BY_WRITE[op.opType]
    if (field && target) {
      // GitHub has the edit now, but a read that began earlier still carries the old value.
      const column = field === 'status' || field === 'priority' ? 'project_item_id' : 'issue_id'
      this.touchField(field, column, target)
    }
    this.refreshPendingMarks()
    this.schedulePersist()
  }

  private refreshPendingMarks(): void {
    const queued = this.listQueuedFields()
    const creating = new Set(
      this.listOutbox()
        .filter((op) => op.opType === 'create_issue')
        .map((op) => (JSON.parse(op.payloadJson) as { tempProjectItemId?: string }).tempProjectItemId)
    )
    for (const row of this.queryAll<{
      project_item_id: string
      issue_id: string
      pending_sync: number
    }>('SELECT project_item_id, issue_id, pending_sync FROM issues')) {
      const pending =
        creating.has(row.project_item_id) ||
        this.protectedFields(row, queued, undefined).length > 0
          ? 1
          : 0
      if (pending === row.pending_sync) continue
      this.db.run('UPDATE issues SET pending_sync = ? WHERE project_item_id = ?', [
        pending,
        row.project_item_id
      ])
    }
  }

  /** Edits Rail gave up on are done after all when the board already shows what they asked for. */
  private dropSatisfiedWrites(index: RailIssue[]): void {
    const byItemId = new Map(index.map((i) => [i.projectItemId, i]))
    for (const op of this.listOutbox()) {
      if (op.state !== 'failed') continue
      const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
      const issue = byItemId.get(String(payload.projectItemId))
      if (!issue) continue
      const satisfied =
        op.opType === 'update_status'
          ? issue.statusOptionId === payload.statusOptionId && issue.state === payload.nextState
          : op.opType === 'update_priority' && issue.priorityOptionId === payload.priorityOptionId
      if (satisfied) this.completeWrite(op)
    }
  }

  /**
   * Drops an edit that was never saved. Cards go back to GitHub's version with the next read; an
   * issue or comment that only exists here disappears, along with everything queued for it.
   */
  discardWrite(op: OutboxRecord): void {
    const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
    if (op.opType === 'create_issue') {
      const tempIds = [payload.tempProjectItemId, payload.tempIssueId]
      for (const other of this.listOutbox()) {
        const values = Object.values(JSON.parse(other.payloadJson) as Record<string, unknown>)
        if (other.id !== op.id && values.some((v) => tempIds.includes(v))) this.discardWrite(other)
      }
      this.db.run('DELETE FROM issues WHERE project_item_id = ?', [payload.tempProjectItemId as string])
      this.db.run('DELETE FROM comments WHERE issue_id = ?', [payload.tempIssueId as string])
      if (payload.parentIssueId) {
        this.db.run(
          'UPDATE issues SET sub_issues_total = MAX(0, sub_issues_total - 1) WHERE issue_id = ?',
          [payload.parentIssueId as string]
        )
      }
    } else if (op.opType === 'add_comment') {
      this.db.run('DELETE FROM comments WHERE id = ?', [payload.tempId as string])
      this.db.run(
        'UPDATE issues SET comments_count = MAX(0, comments_count - 1) WHERE issue_id = ?',
        [payload.issueId as string]
      )
    } else {
      this.db.run(
        'UPDATE issues SET content_updated_at = NULL WHERE project_item_id = ? OR issue_id = ?',
        [(payload.projectItemId as string) ?? '', (payload.issueId as string) ?? '']
      )
    }
    this.completeWrite(op)
  }

  // ---- Comments ----
  replaceIssueComments(
    issueId: string,
    comments: RailComment[],
    extraSessions?: AgentSession[],
    totalCount = comments.length
  ): void {
    // Comments still waiting to be sent are not on GitHub yet, so they stay.
    this.db.run("DELETE FROM comments WHERE issue_id = ? AND id NOT LIKE 'temp-comment-%'", [issueId])
    for (const c of comments) {
      this.db.run(
        `INSERT INTO comments(id, issue_id, author_login, author_avatar_url, body, url, created_at, updated_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
        [c.id, issueId, c.authorLogin, c.authorAvatarUrl, c.body, c.url, c.createdAt, c.updatedAt]
      )
    }
    this.db.run('UPDATE issues SET comments_count = ? WHERE issue_id = ?', [
      totalCount +
        Number(
          this.queryOne<{ n: number }>('SELECT COUNT(*) AS n FROM comments WHERE issue_id = ? AND id LIKE ?', [
            issueId,
            'temp-comment-%'
          ])?.n ?? 0
        ),
      issueId
    ])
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
      if (!pr.agentSessions?.length) continue
      for (const ref of pr.closingIssues) this.addIssueAgents(ref.id, pr.agentSessions)
    }
    this.schedulePersist()
  }

  /** Board refreshes skip unchanged issues, so agents found on a new PR are added here. */
  private addIssueAgents(issueId: string, sessions: AgentSession[]): void {
    for (const row of this.queryAll<{ project_item_id: string; agent_sessions_json: string }>(
      'SELECT project_item_id, agent_sessions_json FROM issues WHERE issue_id = ?',
      [issueId]
    )) {
      const known = parseAgentSessions(row.agent_sessions_json) ?? []
      const merged = mergeAgentSessions(known, sessions)
      if (merged.length === known.length) continue
      this.db.run('UPDATE issues SET agent_sessions_json = ? WHERE project_item_id = ?', [
        JSON.stringify(merged),
        row.project_item_id
      ])
    }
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

  /** Rail's own requests since `sinceMs`, most expensive trigger first. */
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

  // ---- Outbox ----
  /**
   * Queues a write. A newer edit of the same field takes the place of one still waiting, so only
   * the last value is sent; the one being sent right now is left alone and followed by this one.
   */
  enqueueOutbox(
    accountLogin: string,
    opType: OutboxRecord['opType'],
    payload: Record<string, unknown>,
    opts?: { sendingId?: number | null }
  ): number {
    const now = new Date().toISOString()
    const target = editTarget(opType, payload)
    const waiting =
      target === null
        ? undefined
        : this.listOutbox().find(
            (op) =>
              op.opType === opType &&
              op.id !== opts?.sendingId &&
              editTarget(op.opType, JSON.parse(op.payloadJson) as Record<string, unknown>) === target
          )
    if (waiting) {
      const previous = JSON.parse(waiting.payloadJson) as Record<string, unknown>
      const merged = { ...previous, ...payload }
      // GitHub still has the state from before the first of these edits, unless one of them was
      // tried: then it may be either, so the next request has to set it.
      if (opType === 'update_status') merged.prevState = waiting.lastError ? null : previous.prevState
      this.db.run(
        `UPDATE outbox SET payload_json = ?, created_at = ?, attempts = 0, last_error = NULL, state = 'pending'
         WHERE id = ?`,
        [JSON.stringify(merged), now, waiting.id]
      )
      this.schedulePersist()
      return waiting.id
    }
    this.db.run(
      `INSERT INTO outbox(account_login, op_type, payload_json, created_at, attempts, last_error, state)
       VALUES(?, ?, ?, ?, 0, NULL, 'pending')`,
      [accountLogin, opType, JSON.stringify(payload), now]
    )
    const row = this.queryOne<{ id: number }>('SELECT last_insert_rowid() AS id')
    this.schedulePersist()
    return Number(row?.id ?? 0)
  }

  /**
   * Folds an edit that did not go through into a newer edit of the same field, so an older value
   * is never sent after a newer one. Returns false when there is no newer edit.
   */
  mergeIntoNewerEdit(op: OutboxRecord): boolean {
    const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
    const target = editTarget(op.opType, payload)
    if (target === null) return false
    for (const other of this.listOutbox()) {
      if (other.id <= op.id || other.opType !== op.opType) continue
      const newer = JSON.parse(other.payloadJson) as Record<string, unknown>
      if (editTarget(other.opType, newer) !== target) continue
      const merged = { ...payload, ...newer }
      if (op.opType === 'update_status') merged.prevState = null
      this.db.run('DELETE FROM outbox WHERE id = ?', [op.id])
      this.updateOutboxPayload(other.id, merged)
      return true
    }
    return false
  }

  updateOutboxPayload(id: number, payload: Record<string, unknown>): void {
    this.db.run('UPDATE outbox SET payload_json = ? WHERE id = ?', [JSON.stringify(payload), id])
    this.schedulePersist()
  }

  getOutboxRecord(id: number): OutboxRecord | null {
    return this.listOutbox().find((op) => op.id === id) ?? null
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
      state: string
      attempted_at: number | null
    }>('SELECT * FROM outbox ORDER BY id ASC')

    return rows.map((r) => ({
      id: Number(r.id),
      accountLogin: r.account_login,
      opType: r.op_type,
      payloadJson: r.payload_json,
      createdAt: r.created_at,
      attempts: Number(r.attempts),
      lastError: r.last_error,
      attemptedAt: r.attempted_at === null ? null : Number(r.attempted_at),
      state: r.state === 'uncertain' || r.state === 'failed' || r.state === 'sending' ? r.state : 'pending'
    }))
  }

  listPendingOutbox(): OutboxRecord[] {
    return this.listOutbox().filter((op) => op.state === 'pending')
  }

  /** Writes that will not go through by themselves, for the person to retry or discard. */
  listStuckWrites(): StuckWrite[] {
    return this.listOutbox().flatMap((op): StuckWrite[] => {
      if (op.state === 'pending' || op.state === 'sending') return []
      const payload = JSON.parse(op.payloadJson) as Record<string, unknown>
      const issue = this.queryOne<{ number: number; title: string }>(
        'SELECT number, title FROM issues WHERE project_item_id = ? OR issue_id = ? LIMIT 1',
        [
          (payload.projectItemId ?? payload.tempProjectItemId ?? '') as string,
          (payload.issueId ?? payload.tempIssueId ?? '') as string
        ]
      )
      return [
        {
          id: op.id,
          kind: op.opType,
          state: op.state,
          issueNumber: Number(issue?.number) || null,
          issueTitle: issue?.title ?? '',
          error: op.lastError
        }
      ]
    })
  }

  setOutboxState(
    id: number,
    state: OutboxRecord['state'],
    opts?: { error?: string | null; attempts?: number }
  ): void {
    this.db.run(
      `UPDATE outbox SET state = ?, last_error = COALESCE(?, last_error),
         attempts = COALESCE(?, attempts), attempted_at = ? WHERE id = ?`,
      [state, opts?.error ?? null, opts?.attempts ?? null, Date.now(), id]
    )
    this.schedulePersist()
  }

  /**
   * Notes on disk that a creation is about to go out, so that quitting before the answer arrives
   * leads to a look on GitHub instead of a second issue or comment.
   */
  markSending(id: number): void {
    this.db.run("UPDATE outbox SET state = 'sending', attempted_at = ? WHERE id = ?", [Date.now(), id])
    this.flush()
  }

  hasSendableWrites(): boolean {
    return this.listOutbox().some((op) => op.state !== 'failed')
  }

  countOutbox(): number {
    const row = this.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM outbox WHERE state = 'pending'"
    )
    return Number(row?.cnt ?? 0)
  }

  countUncertainOutbox(): number {
    const row = this.queryOne<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM outbox WHERE state = 'uncertain'"
    )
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
      pullRequests: this.listPullRequests(),
      syncStatus: {
        syncing,
        lastSyncAt,
        pendingOutbox: this.countOutbox(),
        uncertainOutbox: this.countUncertainOutbox(),
        stuckWrites: this.listStuckWrites(),
        accountErrors,
        rateLimits: [],
        budgetTier: 'normal',
        accountSync: []
      },
      settings: this.getAppSettings(resolvedTheme)
    }
  }
}
